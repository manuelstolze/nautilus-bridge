import { readFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { bridgeError, errorExitCode, moduleError, type BridgeError, type ErrorCode } from "../../shared/errors.ts";
import { createLogbook, type Logbook } from "../../shared/logbook.ts";
import { discoverModules, isDirectory, moduleTransport } from "../../shared/modules.ts";
import { pathIsWithin, unsafeUnrecordedPath } from "../../shared/paths.ts";
import {
  axisFile,
  prepareReviewFolder,
  updateReviewRecord,
  type PaneState,
  type ReviewRecord,
  type ReviewStarter,
} from "../../shared/review-report.ts";
import { CHANGE_ID, type Environment, type ModuleDiscovery, type Runner } from "../../shared/types.ts";
import { checkModuleVersion, logbookVersionMessage, MODULE_VERSION_RANGES } from "../../shared/versions.ts";
import { findRepository } from "../../shared/repository.ts";
import {
  createReviewTabs,
  reviewPaneState,
  type AgentStatus,
  type ReviewTab,
  type ReviewTabs,
  type Runtime,
} from "./agent-pane.ts";
export { reviewPaneState } from "./agent-pane.ts";
import { detectBackend, NOT_IN_HERDR_MESSAGE, otherBackend, type Backend } from "./backend.ts";
import { listGitWorktrees } from "./git-worktree.ts";
import { createHcReviewTabs, ensureRepositorySpace, hcReviewPaneState, hcVersionProblem } from "./hc-agent-pane.ts";
export { hcReviewPaneState } from "./hc-agent-pane.ts";
import {
  HARNESS_TYPE_NAMES,
  HERDR_AGENT_NAME,
  herdrAgentName,
  isHarnessType,
  type HarnessType,
} from "./harness-types.ts";
import { documentReading, fillTemplate, oneLinePrompt, templateSection } from "./helm.ts";
import { harnessCheck } from "./harness-check.ts";
import { invalidBranchName } from "./repository.ts";
import { listWorktrees, openWorkspace, WorktreeError } from "./worktree.ts";

// `bridge review` starts an advisory review of a delegated change: one
// review agent per review axis, each in a fresh session in its own Herdr tab
// or hc terminal in the change's worktree (ADR 0023). It reads the change, finds the
// worktree, prepares the report folder, and sends each agent its axis
// prompt. It never claims, writes the Logbook, or touches a merge request,
// and it checks neither approval nor prerequisites.

export const REVIEW_TEMPLATE_PATH = join(dirname(fileURLToPath(import.meta.url)), "review-prompt.md");

const PROMPT_HEADING = "# Prompt";
const UNCOMMITTED_HEADING = "# Uncommitted changes";
const AXIS_HEADING = "# Axis: ";
const DEFAULT_TIMEOUT_MS = 120_000;

// The review axes, in template order: one `# Axis: <name>` section each. A
// new axis is one more section, and its agent writes one more file.
export function reviewAxes(template: string): string[] {
  return template
    .split(/\r?\n/)
    .filter((line) => line.startsWith(AXIS_HEADING))
    .map((line) => line.slice(AXIS_HEADING.length).trim());
}

export type ReviewPromptValues = {
  change: string;
  worktree_path: string;
  branch: string;
  base: string;
  commit: string;
  merge_base: string;
  document_reading: string;
  axis_file: string;
  uncommitted_changes: boolean;
};

function axisTitle(axis: string): string {
  return `${axis.charAt(0).toUpperCase()}${axis.slice(1)}`;
}

// The prompt of one axis: the shared part with that axis's section.
export function renderReviewPrompt(template: string, axis: string, values: ReviewPromptValues): string {
  if (!reviewAxes(template).includes(axis)) throw new Error(`review prompt template has no section for axis '${axis}'`);
  const shared = templateSection(template, PROMPT_HEADING);
  if (!shared) throw new Error(`review prompt template has no content for '${PROMPT_HEADING}'`);
  const uncommitted = templateSection(template, UNCOMMITTED_HEADING);
  if (!uncommitted) throw new Error(`review prompt template has no content for '${UNCOMMITTED_HEADING}'`);
  const instructions = templateSection(template, `${AXIS_HEADING}${axis}`);
  if (!instructions) throw new Error(`review prompt template has no content for '${AXIS_HEADING}${axis}'`);
  const { uncommitted_changes: hasUncommitted, ...rest } = values;
  return fillTemplate(shared, {
    ...rest,
    axis,
    axis_title: axisTitle(axis),
    uncommitted: hasUncommitted ? uncommitted : "",
    axis_instructions: instructions,
  });
}

export const REVIEW_OPTIONS = [
  "--harness-type",
  "--repo-path",
  "--branch",
  "--base",
  "--json",
  "--unrecorded",
  "--help",
  "-h",
] as const;
const REVIEW_VALUE_OPTIONS = ["--harness-type", "--repo-path", "--branch", "--base"] as const;

export type ReviewOptions = {
  changeId: string;
  unrecorded: boolean;
  branch?: string;
  base?: string;
  repoPath?: string | undefined;
  harnessType?: HarnessType | undefined;
  json: boolean;
  // Who starts the review; the command unless the watcher says so. No
  // command-line option sets it.
  startedBy?: ReviewStarter;
  // The commit the watcher expects at the worktree's head: the merge
  // request's head commit. No command-line option sets it.
  commit?: string;
};

// One axis's tab and whether its prompt was sent.
export type ReviewTabReport = {
  axis: string;
  ok: boolean;
  file: string;
  tab?: string;
  pane?: string;
  harness_type?: string;
  agent_status?: AgentStatus;
  message?: string;
};

export type ReviewReport = {
  ok: boolean;
  message: string;
  error?: BridgeError;
  change?: string;
  repository?: string;
  worktree?: string;
  workspace?: string;
  branch?: string;
  base?: string;
  commit?: string;
  merge_base?: string;
  uncommitted_changes?: boolean;
  report?: string;
  tabs?: ReviewTabReport[];
  warnings?: string[];
};

export type ReviewCommandResult =
  { kind: "help"; code: 0 } | { kind: "report"; code: number; report: ReviewReport; json: boolean };

export type ReviewDependencies = {
  runner: Runner;
  environment: Environment;
  homeDirectory: string;
  templatePath: string;
  template?: string | undefined;
  temporaryDirectory: string;
  logbook: Logbook;
  reviewTabs: ReviewTabs;
  backend?: Backend | undefined;
  modules?: ModuleDiscovery | undefined;
  now?: () => Date;
  timeoutMs?: number;
};

export function reviewUsage(): string {
  return [
    "Usage: bridge review <change-id> [options]",
    "       bridge review <repository-id>/<slug> --unrecorded --branch <branch> [options]",
    "",
    "Starts an advisory review of a delegated change: one review agent per review",
    "axis, each in its own Herdr tab or hc terminal in the change's worktree. The review never",
    "approves, marks ready, or merges a merge request.",
    "",
    "Options:",
    `  --harness-type <${HARNESS_TYPE_NAMES.join("|")}>  Harness for the review agents (default: the recorded one, else the picker;`,
    "                         herdr-core has no picker).",
    "  --repo-path <path>     Use this local repository path if Charts has no usable path.",
    "  --branch <branch>      The change's branch when none is recorded.",
    "  --base <ref>           Compare with this base (default: the repository's default branch).",
    "  --unrecorded           Read an unrecorded change from the temporary folder, not the Logbook.",
    "  --json                 Print the result as JSON.",
    "  -h, --help             Show this help.",
  ].join("\n");
}

export function parseReviewOptions(args: string[]): ReviewOptions | "help" {
  if (args.includes("--help") || args.includes("-h")) return "help";
  const positional: string[] = [];
  const values: Record<string, string> = {};
  let json = false;
  let unrecorded = false;
  const valueOptions = new Set<string>(REVIEW_VALUE_OPTIONS);
  for (let index = 0; index < args.length; index += 1) {
    const argument = args[index];
    if (argument.startsWith("-") && !REVIEW_OPTIONS.includes(argument as (typeof REVIEW_OPTIONS)[number])) {
      throw new Error(`unknown option: ${argument}`);
    }
    if (argument === "--json") {
      json = true;
      continue;
    }
    if (argument === "--unrecorded") {
      unrecorded = true;
      continue;
    }
    if (valueOptions.has(argument)) {
      const value = args[index + 1];
      if (!value || value.startsWith("-")) throw new Error(`${argument} requires a value`);
      values[argument] = value;
      index += 1;
      continue;
    }
    positional.push(argument);
  }
  const idForm = unrecorded ? "<repository-id>/<slug>" : "<KEY>-<NNNN>";
  if (positional.length !== 1) throw new Error(`review requires ${idForm}`);
  const changeId = positional[0];
  if (unrecorded) {
    const match = /^[a-z0-9]+(?:-[a-z0-9]+)*\/([a-z0-9]+(?:-[a-z0-9]+)*)$/.exec(changeId);
    if (!match || /^[0-9]{4}$/.test(match[1])) {
      throw new Error(
        "unrecorded change ID must be <repository-id>/<slug>, both lowercase kebab-case, and the slug must not be four digits only",
      );
    }
  } else if (!CHANGE_ID.test(changeId)) {
    throw new Error("change ID must be <KEY>-<NNNN>, for example NBR-0006");
  }
  const harnessType = values["--harness-type"];
  if (harnessType !== undefined && !isHarnessType(harnessType)) {
    throw new Error(`--harness-type must be one of: ${HARNESS_TYPE_NAMES.join(", ")}`);
  }
  return {
    changeId,
    unrecorded,
    branch: values["--branch"],
    base: values["--base"],
    repoPath: values["--repo-path"] ? resolve(values["--repo-path"]) : undefined,
    harnessType: harnessType as HarnessType | undefined,
    json,
  };
}

function stop(code: ErrorCode, message: string, details: Partial<ReviewReport> = {}): ReviewReport {
  return { ok: false, message, error: bridgeError(code, message, details), ...details };
}

// Stops with a code that another module returned.
function forward(code: string, message: string, details: Partial<ReviewReport> = {}): ReviewReport {
  return { ok: false, message, error: moduleError(code, message, details), ...details };
}

function git(
  runner: Runner,
  worktree: string,
  args: string[],
): { ok: true; output: string } | { ok: false; error: string } {
  const result = runner.run("git", ["-C", worktree, ...args]);
  return result.code === 0
    ? { ok: true, output: result.stdout.trim() }
    : { ok: false, error: (result.stderr || result.stdout).trim() || `git exited with code ${result.code}` };
}

// The base as a commit in the worktree: origin's branch when it is there,
// else the ref as given.
function baseRef(runner: Runner, worktree: string, base: string): string | undefined {
  for (const ref of [`origin/${base}`, base]) {
    if (runner.run("git", ["-C", worktree, "rev-parse", "--verify", "--quiet", `${ref}^{commit}`]).code === 0)
      return ref;
  }
  return undefined;
}

// A Herdr agent name for one axis's agent, used only when an agent must be
// started in a plain shell.
function reviewAgentName(changeId: string, unrecorded: boolean, axis: string): string {
  const suffix = `-review-${axis}`.slice(0, 16).replace(/[^a-z0-9_-]/g, "-");
  const name = `${herdrAgentName(changeId, unrecorded).slice(0, 32 - suffix.length)}${suffix}`;
  return HERDR_AGENT_NAME.test(name) ? name : herdrAgentName(changeId, unrecorded);
}

export async function review(options: ReviewOptions, dependencies: ReviewDependencies): Promise<ReviewReport> {
  const { runner, environment } = dependencies;
  const details: Partial<ReviewReport> = { change: options.changeId };
  const backend = dependencies.backend ?? detectBackend(environment);
  if (!backend) return stop("not-in-herdr", NOT_IN_HERDR_MESSAGE, details);
  const hcProblem = backend === "hc" ? hcVersionProblem(runner) : undefined;
  if (hcProblem) return stop("external", `${hcProblem} Nothing was reviewed.`, details);
  const modules = dependencies.modules ?? discoverModules(environment, dependencies.homeDirectory);

  // The change: its repository, branch, and harness type, and how its
  // review agents read its documents.
  let repositoryId: string;
  let changeKey: string;
  let branch = options.branch;
  let recordedHarnessType: string | null = null;
  let reading: string;
  if (options.unrecorded) {
    const temporaryRoot = resolve(dependencies.temporaryDirectory, "nautilus-bridge");
    const changePath = resolve(temporaryRoot, options.changeId);
    if (!pathIsWithin(temporaryRoot, changePath)) {
      return stop("refused", "The unrecorded change path is outside the temporary folder.", details);
    }
    if (!isDirectory(changePath)) {
      return stop(
        "unrecorded-change-not-found",
        `The unrecorded change was not found at ${changePath}. Unrecorded changes do not survive a restart.`,
        details,
      );
    }
    const unsafe = unsafeUnrecordedPath(temporaryRoot, changePath);
    if (unsafe) return stop("refused", `The unrecorded change folder is not safe to read: ${unsafe}.`, details);
    [repositoryId, changeKey] = options.changeId.split("/");
    reading = documentReading(modules.logbook, options.changeId, {
      spec: join(changePath, "spec.md"),
      plan: join(changePath, "plan.md"),
      tasks: join(changePath, "tasks.md"),
    });
  } else {
    if (!modules.logbook.available) {
      return stop(
        "logbook-unavailable",
        "Logbook is required but was not found. Its command is not available on PATH or through NAUTILUS_LOGBOOK. For an unrecorded change, pass --unrecorded.",
        details,
      );
    }
    const shown = await dependencies.logbook.show(options.changeId);
    if (!shown.ok)
      return forward(shown.failure?.code ?? "external", shown.error, { ...details, ...shown.failure?.details });
    const change = shown.value;
    repositoryId = change.repository.trim();
    changeKey = options.changeId;
    recordedHarnessType = change.harnessType;
    if (change.branch) {
      if (branch !== undefined && branch !== change.branch) {
        return stop(
          "branch-mismatch",
          `The Logbook records branch ${change.branch}, but --branch names ${branch}. Nothing was reviewed.`,
          details,
        );
      }
      branch = change.branch;
    }
    reading = documentReading(modules.logbook, options.changeId);
  }
  if (!branch) {
    return stop("usage", `No branch is recorded for ${options.changeId}. Pass --branch <branch>.`, details);
  }
  details.branch = branch;
  if (invalidBranchName(runner, branch)) {
    return stop("usage", `'${branch}' is not a valid Git branch name. Nothing was reviewed.`, details);
  }

  let harnessType: HarnessType | undefined = options.harnessType;
  if (!harnessType && recordedHarnessType) {
    if (!isHarnessType(recordedHarnessType)) {
      return stop(
        "usage",
        `The recorded harness type '${recordedHarnessType}' is not one of: ${HARNESS_TYPE_NAMES.join(", ")}. Pass --harness-type.`,
        details,
      );
    }
    harnessType = recordedHarnessType;
  }
  // The harness check, whenever the harness is known. herdr-core always needs
  // one; with the Herdr TUI picker the change owner chooses it later, so
  // there is nothing to check.
  let harnessProgram: string | undefined;
  if (harnessType) {
    const checked = harnessCheck(runner, harnessType);
    if (!checked.ok) return stop("external", `${checked.problem} Nothing was reviewed.`, details);
    harnessProgram = checked.program;
  }

  const repository = findRepository(runner, modules, repositoryId, options.repoPath);
  if (!repository.ok)
    return forward(repository.failure?.code ?? "repository-unavailable", repository.error, {
      ...details,
      ...repository.failure?.details,
    });
  details.repository = repositoryId;
  const warnings = repository.warning ? [repository.warning] : [];
  if (warnings.length) details.warnings = warnings;

  // A review stays on the backend that started the change (D3).
  const other = otherBackend(runner, backend, options.changeId, "Nothing was reviewed.");
  if (other) return stop("refused", other, details);

  // On herdr-core, the review terminals live in the change's space; make sure
  // herdr-app has a repository space to nest it under (ADR 0032). A failure
  // is a warning.
  if (backend === "hc") {
    const space = ensureRepositorySpace(runner, repositoryId, repository.path);
    if (!space.ok) {
      warnings.push(`herdr-app may not nest this change under its repository: ${space.error}`);
      details.warnings = warnings;
    }
  }

  // The worktree on this machine: no worktree, no review. herdr-core has no
  // workspaces, so its review terminals need none.
  let worktreePath: string;
  let workspace = "";
  try {
    const found = (
      backend === "hc"
        ? listGitWorktrees(runner, repository.path)
        : listWorktrees(runner, { worktrees: new Map() }, repository.path)
    ).filter((item) => item.branch === branch);
    if (found.length === 0) {
      return stop(
        "worktree-missing",
        `No worktree for branch ${branch} exists on this machine in ${repository.path}. Delegate the change or open its worktree first. Nothing was reviewed.`,
        details,
      );
    }
    if (found.length > 1)
      return stop(
        "external",
        `More than one ${backend === "hc" ? "Git" : "Herdr"} worktree uses branch ${branch}.`,
        details,
      );
    worktreePath = found[0].path;
    details.worktree = worktreePath;
    if (backend === "herdr") {
      workspace = openWorkspace(runner, repository.path, found[0]);
      details.workspace = workspace;
    }
  } catch (error) {
    const failure = error instanceof WorktreeError ? error.failure : undefined;
    return forward(failure?.code ?? "external", error instanceof Error ? error.message : String(error), details);
  }

  // The reviewed commit range: the branch head against its merge base with
  // the base.
  const base = options.base ?? repository.defaultBranch;
  const ref = baseRef(runner, worktreePath, base);
  if (!ref)
    return stop("usage", `Base ${base} does not name a commit in ${worktreePath}. Nothing was reviewed.`, details);
  details.base = ref;
  const head = git(runner, worktreePath, ["rev-parse", "HEAD"]);
  if (!head.ok) return stop("external", `Could not read the worktree's head commit: ${head.error}`, details);
  const mergeBase = git(runner, worktreePath, ["merge-base", ref, head.output]);
  if (!mergeBase.ok)
    return stop("external", `Could not find the merge base of ${head.output} and ${ref}: ${mergeBase.error}`, details);
  const status = git(runner, worktreePath, ["status", "--porcelain", "--untracked-files=all"]);
  if (!status.ok) return stop("external", `Could not read the worktree's status: ${status.error}`, details);
  Object.assign(details, {
    commit: head.output,
    merge_base: mergeBase.output,
    uncommitted_changes: status.output !== "",
  });
  // The watcher reviews the merge request's head commit only, so a worktree
  // with other commits waits until they are pushed.
  if (options.commit !== undefined && options.commit !== head.output) {
    return stop(
      "refused",
      `The worktree's head commit ${head.output} is not the merge request's head commit ${options.commit}. Nothing was reviewed.`,
      details,
    );
  }

  let template: string;
  let axes: string[];
  try {
    template = dependencies.template ?? readFileSync(dependencies.templatePath, "utf8");
    axes = reviewAxes(template);
    if (axes.length === 0) throw new Error("the review prompt template has no axis");
  } catch (error) {
    return stop(
      "external",
      `Could not read the review prompt template: ${error instanceof Error ? error.message : String(error)}`,
      details,
    );
  }

  // The report folder is checked and prepared before any tab opens.
  const record: ReviewRecord = {
    repository: repositoryId,
    change: changeKey,
    commit: head.output,
    merge_base: mergeBase.output,
    base: ref,
    axes,
    started_at: (dependencies.now?.() ?? new Date()).toISOString(),
    uncommitted_changes: status.output !== "",
    started_by: options.startedBy ?? "command",
  };
  const prepared = prepareReviewFolder(dependencies.temporaryDirectory, record);
  if (!prepared.ok) return stop("refused", prepared.error, details);
  details.report = prepared.folder;

  let prompts: string[];
  try {
    prompts = axes.map((axis) =>
      oneLinePrompt(
        renderReviewPrompt(template, axis, {
          change: options.changeId,
          worktree_path: worktreePath,
          branch,
          base: ref,
          commit: head.output,
          merge_base: mergeBase.output,
          document_reading: reading,
          axis_file: axisFile(prepared.folder, axis),
          uncommitted_changes: record.uncommitted_changes,
        }),
      ),
    );
  } catch (error) {
    return stop("external", error instanceof Error ? error.message : String(error), details);
  }

  // One tab per axis. A failed tab keeps the others, and every outcome is
  // reported.
  const timeoutMs = dependencies.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const opened: Array<{ axis: string; tab?: ReviewTab; report: ReviewTabReport }> = [];
  for (const axis of axes) {
    const report: ReviewTabReport = { axis, ok: false, file: axisFile(prepared.folder, axis) };
    const tab = await dependencies.reviewTabs.open({
      workspace,
      worktreePath,
      label: `review ${axis}`,
      harnessType,
      ...(harnessProgram ? { harnessProgram } : {}),
      timeoutMs,
      herdrName: reviewAgentName(options.changeId, options.unrecorded, axis),
      changeId: options.changeId,
      axis,
    });
    if (tab.ok) {
      Object.assign(report, { tab: tab.tab.tab, pane: tab.tab.pane });
      opened.push({ axis, tab: tab.tab, report });
    } else {
      Object.assign(report, { message: tab.message, agent_status: tab.details.agent_status });
      opened.push({ axis, report });
    }
  }
  // The panes, Herdr pane IDs or hc addresses, go into review.json before
  // any prompt is sent, so the watcher can tell when an axis's agent stops
  // working.
  const panes = Object.fromEntries(opened.flatMap((entry) => (entry.tab ? [[entry.axis, entry.tab.pane]] : [])));
  const recorded = updateReviewRecord(dependencies.temporaryDirectory, prepared.folder, { panes });
  if (!recorded.ok) details.warnings = [...(details.warnings ?? []), recorded.error];
  for (const [index, entry] of opened.entries()) {
    if (!entry.tab) continue;
    const sent = await entry.tab.send(prompts[index]);
    if (sent.ok) Object.assign(entry.report, { ok: true, harness_type: sent.harnessType, agent_status: sent.status });
    else
      Object.assign(entry.report, {
        message: sent.message,
        agent_status: sent.details.agent_status,
        harness_type: sent.details.agent,
      });
  }
  const tabs = opened.map((entry) => entry.report);
  details.tabs = tabs;
  const failed = tabs.filter((tab) => !tab.ok);
  if (failed.length > 0) {
    const message =
      `Review started in ${tabs.length - failed.length} of ${tabs.length} tabs. ` +
      failed.map((tab) => `${tab.axis}: ${tab.message ?? "failed"}`).join(" ");
    return stop("external", message, details);
  }
  return { ok: true, message: `Review started in ${tabs.length} tabs.`, ...details };
}

export function readReviewTemplate(): string {
  try {
    return readFileSync(REVIEW_TEMPLATE_PATH, "utf8");
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    throw new Error(`cannot read the prompt template ${REVIEW_TEMPLATE_PATH}: ${reason}`, { cause: error });
  }
}

const realRuntime: Runtime = {
  now: () => Date.now(),
  sleep: (milliseconds) => new Promise((resolveSleep) => setTimeout(resolveSleep, milliseconds)),
};

// The review tabs of the backend: Herdr tabs, or hc terminals.
export function reviewTabsFor(
  backend: Backend | undefined,
  runner: Runner,
  runtime: Runtime = realRuntime,
): ReviewTabs {
  return backend === "hc" ? createHcReviewTabs({ runner, runtime }) : createReviewTabs({ runner, runtime });
}

// The agent status of a review pane on the backend.
export function paneStateFor(backend: Backend | undefined, runner: Runner, pane: string): PaneState {
  return backend === "hc" ? hcReviewPaneState(runner, pane) : reviewPaneState(runner, pane);
}

// What the watcher asks `review` to do for a change it holds.
export type WatcherReviewRequest = { changeId: string; repoPath: string; commit: string };
export type WatcherReviewContext = {
  runner: Runner;
  environment: Environment;
  homeDirectory: string;
  temporaryDirectory: string;
  templatePath?: string;
  template?: string | undefined;
  reviewTabs?: ReviewTabs;
  backend?: Backend;
  modules?: ModuleDiscovery | undefined;
};

// Starts a review of a recorded change for the watcher, as `bridge review`
// would, with the merge request's head commit and the watcher as starter.
export async function reviewForWatcher(
  request: WatcherReviewRequest,
  logbook: Logbook,
  context: WatcherReviewContext,
): Promise<ReviewReport> {
  return review(
    {
      changeId: request.changeId,
      unrecorded: false,
      repoPath: request.repoPath,
      json: false,
      startedBy: "watcher",
      commit: request.commit,
    },
    {
      runner: context.runner,
      environment: context.environment,
      homeDirectory: context.homeDirectory,
      templatePath: context.templatePath ?? REVIEW_TEMPLATE_PATH,
      template: context.template,
      temporaryDirectory: context.temporaryDirectory,
      logbook,
      modules: context.modules,
      backend: context.backend,
      reviewTabs:
        context.reviewTabs ?? reviewTabsFor(context.backend ?? detectBackend(context.environment), context.runner),
    },
  );
}

export async function runReviewCommand(
  args: string[],
  runner: Runner,
  environment: Environment,
  overrides: Partial<Pick<ReviewDependencies, "logbook" | "reviewTabs" | "modules" | "temporaryDirectory">> = {},
): Promise<ReviewCommandResult> {
  let options: ReviewOptions | "help";
  try {
    options = parseReviewOptions(args);
  } catch (error) {
    const report = stop("usage", error instanceof Error ? error.message : String(error));
    return { kind: "report", code: errorExitCode(report.error!), report, json: args.includes("--json") };
  }
  if (options === "help") return { kind: "help", code: 0 };

  const modules = overrides.modules ?? discoverModules(environment, homedir());
  const run = (command: string, commandArgs: string[]) => runner.run(command, commandArgs);
  if (!options.unrecorded && modules.logbook.available) {
    const version = await checkModuleVersion(modules.logbook, "logbook", run);
    if (!version.supported) {
      const report = stop("module-version-unsupported", logbookVersionMessage(version), {
        change: options.changeId,
      });
      report.error!.details = {
        ...report.error!.details,
        module: "logbook",
        version: version.version ?? "unknown",
        supported_range: MODULE_VERSION_RANGES.logbook,
      };
      return { kind: "report", code: errorExitCode(report.error!), report, json: options.json };
    }
  }
  if (modules.charts.available) {
    const version = await checkModuleVersion(modules.charts, "charts", run);
    if (!version.supported) modules.charts = { ...modules.charts, available: false, unavailableReason: version.reason };
  }
  const asyncRunner = (command: string, commandArgs: string[], env?: NodeJS.ProcessEnv) =>
    Promise.resolve(runner.run(command, commandArgs, env ? { env } : undefined));
  const logbook = overrides.logbook ?? createLogbook(modules.logbook, moduleTransport(asyncRunner));
  const report = await review(options, {
    runner,
    environment,
    homeDirectory: homedir(),
    templatePath: REVIEW_TEMPLATE_PATH,
    temporaryDirectory: overrides.temporaryDirectory ?? tmpdir(),
    logbook,
    modules,
    reviewTabs: overrides.reviewTabs ?? reviewTabsFor(detectBackend(environment), runner),
  });
  return { kind: "report", code: report.ok ? 0 : errorExitCode(report.error!), report, json: options.json };
}

export function reviewText(report: ReviewReport): string {
  const lines = [report.message];
  if (report.change) lines.push(`change: ${report.change}`);
  if (report.worktree) lines.push(`worktree: ${report.worktree}`);
  if (report.commit) lines.push(`commit: ${report.commit} (merge base ${report.merge_base} with ${report.base})`);
  if (report.uncommitted_changes) lines.push("uncommitted changes: present, not reviewed");
  if (report.report) lines.push(`report: ${report.report}`);
  for (const tab of report.tabs ?? []) {
    const outcome = tab.ok ? `prompt sent to ${tab.harness_type}` : `failed: ${tab.message ?? "unknown"}`;
    lines.push(`${tab.axis}: ${tab.tab ? `tab ${tab.tab}, ` : ""}${outcome}`);
  }
  for (const warning of report.warnings ?? []) lines.push(`warning: ${warning}`);
  return `${lines.join("\n")}\n`;
}
