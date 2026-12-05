#!/usr/bin/env node

import { readFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { bridgeError, errorExitCode, moduleError } from "../../shared/errors.ts";
import { harnessModels, isKnownModel } from "../../shared/harness-models.ts";
import type { BridgeError, ErrorCode } from "../../shared/errors.ts";
import { readFrontmatter } from "../../shared/frontmatter.ts";
import { discoverModules, isDirectory, moduleTransport } from "../../shared/modules.ts";
import { checkModuleVersion, logbookVersionMessage, MODULE_VERSION_RANGES } from "../../shared/versions.ts";
import {
  createLogbook,
  logbookShellCommand,
  type Change,
  type Logbook,
  type LogbookDocumentName,
} from "../../shared/logbook.ts";
import { blockedMessage, blockingPrerequisites, type BlockingPrerequisite } from "../../shared/prerequisites.ts";
import { machineName } from "../../shared/machine.ts";
import { scopeOf, ticketMismatch } from "../../shared/scope.ts";
import { pathIsWithin, unsafeUnrecordedPath } from "../../shared/paths.ts";
import { documentLink, hostTool, type HostTool } from "../../shared/remote.ts";
import { latestReview } from "../../shared/review-report.ts";
import { fastForwardDefaultBranch } from "../../shared/default-branch.ts";
import { findRepository, hasConstitution } from "../../shared/repository.ts";
import {
  baseCommitExists,
  emptyRepositoryHint,
  invalidBranchName,
  originRemote,
  recordableRemote,
  repositoryHasCommits,
  resolveBase,
} from "./repository.ts";
export { recordableRemote, withoutUserInfo } from "./repository.ts";
import {
  DEFAULT_HARNESS_TYPE,
  HARNESS_TYPE_NAMES,
  herdrAgentName,
  isHarnessType,
  type HarnessType,
} from "./harness-types.ts";
export { HARNESS_TYPES, type HarnessType } from "./harness-types.ts";
import { createAgentPane, type AgentPane, type AgentStatus, type PrepareOptions, type Runtime } from "./agent-pane.ts";
export type { AgentPane, Runtime } from "./agent-pane.ts";
import { detectBackend, NOT_IN_HERDR_MESSAGE, otherBackend, type Backend } from "./backend.ts";
import { createHcAgentPane, ensureRepositorySpace, hcVersionProblem } from "./hc-agent-pane.ts";
import { harnessCheck } from "./harness-check.ts";
import {
  CHANGE_ID,
  type Environment,
  type ModuleDiscovery,
  type ModuleLocation,
  type Runner,
} from "../../shared/types.ts";

export type DelegateOptions = {
  changeId: string;
  branch: string;
  base: string;
  repoPath?: string | undefined;
  harnessType: HarnessType;
  harnessTypeGiven: boolean;
  model?: string | undefined;
  resume: boolean;
  timeoutMs: number;
  json: boolean;
  unrecorded?: boolean | undefined;
  // The implementation agent gives the merge request the review label.
  review?: boolean | undefined;
  // The resumed agent gets the change's latest review report.
  withReview?: boolean | undefined;
  // The watcher made sure of the repository space before its claim.
  repositorySpaceChecked?: boolean | undefined;
  // The watcher ran the harness check before its claim.
  harnessChecked?: boolean | undefined;
  // The absolute path that the watcher's harness check found.
  harnessProgram?: string | undefined;
};
type Report = {
  ok: boolean;
  outcome?: "delegated" | "resumed";
  message: string;
  error?: BridgeError;
  code?: string | undefined;
  claimed?: boolean;
  change?: string;
  workspace?: string | undefined;
  worktree?: string;
  branch?: string;
  base?: string;
  agent?: string;
  agent_status?: AgentStatus;
  warnings?: string[];
  default_branch_warning?: string;
  blocked_by?: BlockingPrerequisite[];
};

export type DelegateReport = Report;
export type DelegateCommandResult =
  { kind: "help"; code: 0 } | { kind: "report"; code: number; report: DelegateReport; json: boolean };
export type Dependencies = {
  runner: Runner;
  environment: Environment;
  homeDirectory: string;
  templatePath: string;
  template?: string | undefined;
  runtime: Runtime;
  logbook: Logbook;
  agentPane: AgentPane;
  temporaryDirectory?: string | undefined;
  backend?: Backend | undefined;
  modules?: ModuleDiscovery | undefined;
  // The host name for the machine name; the system's by default.
  hostname?: (() => string) | undefined;
};

const TEMPLATE_PATH = join(dirname(fileURLToPath(import.meta.url)), "delegate-prompt.md");
const DEFAULT_TIMEOUT_MS = 120_000;

export const DELEGATE_OPTIONS = [
  "--branch",
  "--base",
  "--repo-path",
  "--harness-type",
  "--timeout",
  "--resume",
  "--model",
  "--review",
  "--with-review",
  "--json",
  "--unrecorded",
  "--help",
  "-h",
] as const;
const DELEGATE_VALUE_OPTIONS = ["--branch", "--base", "--repo-path", "--harness-type", "--timeout", "--model"] as const;

const realRuntime: Runtime = {
  now: () => Date.now(),
  sleep: (milliseconds) => new Promise((resolveSleep) => setTimeout(resolveSleep, milliseconds)),
};

function parseDelegateOptions(args: string[]): DelegateOptions | "help" {
  if (args.includes("--help") || args.includes("-h")) return "help";
  const positional: string[] = [];
  const values: Record<string, string> = {};
  let resume = false;
  let json = false;
  let unrecorded = false;
  let review = false;
  let withReview = false;
  const flags = new Set<string>(DELEGATE_VALUE_OPTIONS);

  for (let index = 0; index < args.length; index += 1) {
    const argument = args[index];
    if (argument.startsWith("-") && !DELEGATE_OPTIONS.includes(argument as (typeof DELEGATE_OPTIONS)[number])) {
      throw new Error(`unknown option: ${argument}`);
    }
    if (argument === "--resume") {
      resume = true;
      continue;
    }
    if (argument === "--json") {
      json = true;
      continue;
    }
    if (argument === "--unrecorded") {
      unrecorded = true;
      continue;
    }
    if (argument === "--review") {
      review = true;
      continue;
    }
    if (argument === "--with-review") {
      withReview = true;
      continue;
    }
    if (flags.has(argument)) {
      const value = args[index + 1];
      if (!value || value.startsWith("--")) throw new Error(`${argument} requires a value`);
      values[argument] = value;
      index += 1;
      continue;
    }
    if (argument.startsWith("-")) throw new Error(`unknown option: ${argument}`);
    positional.push(argument);
  }

  const idForm = unrecorded ? "<repository-id>/<slug>" : "<KEY>-<NNNN>";
  if (positional.length !== 1) throw new Error(`delegate requires ${idForm}`);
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
  const branch = values["--branch"];
  const base = values["--base"];
  if (!branch) throw new Error("delegate requires --branch <branch>");
  if (!base) throw new Error("delegate requires --base <ref>");
  if (branch.startsWith("-") || base.startsWith("-")) throw new Error("branch and base must not start with '-'");
  if (withReview && !resume) throw new Error("--with-review is valid only with --resume");
  const harnessType = values["--harness-type"] ?? DEFAULT_HARNESS_TYPE;
  if (!isHarnessType(harnessType)) throw new Error(`--harness-type must be one of: ${HARNESS_TYPE_NAMES.join(", ")}`);

  const timeoutSeconds = values["--timeout"] === undefined ? DEFAULT_TIMEOUT_MS / 1000 : Number(values["--timeout"]);
  if (!Number.isSafeInteger(timeoutSeconds) || timeoutSeconds < 1) {
    throw new Error("--timeout must be a positive whole number of seconds");
  }
  return {
    changeId,
    branch,
    base,
    repoPath: values["--repo-path"] ? resolve(values["--repo-path"]) : undefined,
    harnessType,
    harnessTypeGiven: values["--harness-type"] !== undefined,
    model: values["--model"],
    resume,
    timeoutMs: timeoutSeconds * 1000,
    json,
    unrecorded,
    review,
    withReview,
  };
}

function renderPrompt(template: string, mode: "delegate" | "resume", values: Record<string, string>): string {
  const content = templateSection(template, PROMPT_HEADING);
  if (!content) throw new Error(`prompt template has no content for '${PROMPT_HEADING}'`);
  const heading = `${OPENING_HEADING}${mode}`;
  const opening = templateSection(template, heading);
  if (!opening) throw new Error(`prompt template has no content for '${heading}'`);
  const review = fillTemplate(reviewWarning(template, values.review_label !== ""), values);
  return fillTemplate(content, {
    ...values,
    opening: fillTemplate(opening, values),
    remaining: mode === "delegate" ? "the tasks" : "the remaining tasks",
    review,
  });
}

// The delegation and resume prompts share one body; only the opening and the
// tasks to implement differ.
const PROMPT_HEADING = "# Prompt";
const OPENING_HEADING = "# Opening: ";

const REVIEW_HEADING = "# Review";
const REVIEW_LABEL_HEADING = "# Review: label";
const REVIEW_LABEL_MR_HEADING = "# Merge request: review label";
const REVIEW_LABEL_HOST_HEADING = "# Merge request: review label: ";
const REVIEW_NO_REMOTE_HEADING = "# Merge request: review without remote";
const RESUME_REVIEW_HEADING = "# Resume: review";
const COMMITS_HEADING = "# Commits";
const UNRECORDED_COMMITS_HEADING = "# Commits: unrecorded";
const MERGE_REQUEST_HEADING = "# Merge request";
const MERGE_REQUEST_HOST_HEADING = "# Merge request: ";
const UNKNOWN_HOST_HEADING = "# Merge request: unknown host";
const CONSTITUTION_HEADING = "# Constitution";
const NO_REMOTE_HEADING = "# Merge request: no remote";
const DOCUMENT_LINKS_HEADING = "# Merge request: document links";
const NOTHING_TO_MARK_DONE = "Nothing to mark done: the change is unrecorded.";

const WATCHER_STEP =
  "After the merge, a running watcher marks the change done; without one, run `bridge watch --once`.";
const LOGBOOK_STATUS_STEP = "After the merge, mark the change done with the `logbook-status` skill.";

// How the agent reads the change documents: Logbook commands for a recorded
// change, absolute paths for an unrecorded one. The review prompt reuses it.
export function documentReading(
  logbook: ModuleLocation,
  changeId: string,
  unrecordedPaths?: { spec: string; plan: string; tasks: string },
): string {
  return unrecordedPaths
    ? `Read the specification \`${unrecordedPaths.spec}\`, plan \`${unrecordedPaths.plan}\`, and task list \`${unrecordedPaths.tasks}\` once.`
    : recordedDocumentInstructions(logbook, changeId);
}

function recordedDocumentInstructions(logbook: ModuleLocation, changeId: string): string {
  return [
    "Read the specification, plan, and task list once with these Logbook commands.",
    "",
    "```sh",
    ...(["spec", "plan", "tasks"] as const).map((document) =>
      logbookShellCommand(logbook, ["show", changeId, "--document", document]),
    ),
    "```",
  ].join("\n");
}

// The review section follows the prompt and is never sent as a prompt itself.
// It is the same for every harness type (ADR 0022). With --review it names
// the review label. Both sections must exist, whichever one is used.
function reviewWarning(template: string, labelled: boolean): string {
  const sections = [REVIEW_HEADING, REVIEW_LABEL_HEADING].map((heading) => {
    const content = templateSection(template, heading);
    if (!content) throw new Error(`prompt template has no content for '${heading}'`);
    return content;
  });
  return labelled ? sections[1] : sections[0];
}

// With --review, the merge request step adds the review label, which the
// watcher follows only for a recorded change with an `origin` remote; any
// other change gets a pointer to `bridge review`. Every section must exist.
function reviewLabelSection(template: string, review: boolean, origin: string | undefined, watched: boolean): string {
  const sections = [REVIEW_LABEL_MR_HEADING, REVIEW_NO_REMOTE_HEADING].map((heading) => {
    const content = templateSection(template, heading);
    if (!content) throw new Error(`prompt template has no content for '${heading}'`);
    return content;
  });
  const steps = hostSteps(template, REVIEW_LABEL_HOST_HEADING, origin);
  if (!review) return "";
  return watched ? sections[0].replace("{{host_steps}}", () => steps) : sections[1];
}

// The host-specific steps under a heading prefix: the `gh` section for a
// github.com origin, the `glab` section for any other host, and both in the
// unknown-host section for a remote of unknown form (ADR 0010). Every section
// must exist, whichever one is used. The steps keep their placeholders.
function hostSteps(template: string, prefix: string, origin: string | undefined): string {
  const tools: HostTool[] = ["gh", "glab"];
  const [gh, glab] = tools.map((tool) => {
    const heading = `${prefix}${tool}`;
    const content = templateSection(template, heading);
    if (!content) throw new Error(`prompt template has no content for '${heading}'`);
    return content;
  });
  const unknown = templateSection(template, UNKNOWN_HOST_HEADING);
  if (!unknown) throw new Error(`prompt template has no content for '${UNKNOWN_HOST_HEADING}'`);
  const tool = origin === undefined ? undefined : hostTool(origin);
  if (tool === "gh") return gh;
  if (tool === "glab") return glab;
  return unknown.replace("{{gh}}", () => gh).replace("{{glab}}", () => glab);
}

function commitSection(template: string, recorded: boolean): string {
  const sections = [COMMITS_HEADING, UNRECORDED_COMMITS_HEADING].map((heading) => {
    const content = templateSection(template, heading);
    if (!content) throw new Error(`prompt template has no content for '${heading}'`);
    return content;
  });
  return recorded ? sections[0] : sections[1];
}

// The merge request step depends on whether the target repository has an
// `origin` remote, and its commands on that remote's host. Every section must
// exist, whichever one is used.
function mergeRequestSection(template: string, origin: string | undefined): string {
  const sections = [MERGE_REQUEST_HEADING, NO_REMOTE_HEADING].map((heading) => {
    const content = templateSection(template, heading);
    if (!content) throw new Error(`prompt template has no content for '${heading}'`);
    return content;
  });
  const steps = hostSteps(template, MERGE_REQUEST_HOST_HEADING, origin);
  return origin === undefined ? sections[1] : sections[0].replace("{{host_steps}}", () => steps);
}

// The `## Nautilus` section that links the approved documents at the end of
// the merge request body. The section must exist whether or not it is used.
function documentLinksSection(template: string, changeId: string, links: Record<LogbookDocumentName, string>): string {
  const content = templateSection(template, DOCUMENT_LINKS_HEADING);
  if (!content) throw new Error(`prompt template has no content for '${DOCUMENT_LINKS_HEADING}'`);
  return fillTemplate(content, {
    change_id: changeId,
    spec_link: links.spec,
    plan_link: links.plan,
    tasks_link: links.tasks,
  });
}

const NO_DOCUMENT_LINKS = "so the merge request has no document links";

// Reads the change again after its claim, so the links pin the volume commit
// that holds the claim (ADR 0009). An unrecorded change, a volume without a
// remote, and a Logbook without `remote_location` give no section and no
// warning; a remote of unknown form or a failed read gives a warning.
async function documentLinks(
  logbook: Logbook,
  changeId: string,
  template: string,
): Promise<{ section: string; warning?: string; readWarnings: string[] }> {
  const shown = await logbook.show(changeId);
  const readWarnings = shown.warnings;
  if (!shown.ok)
    return { section: "", warning: `${shown.error.replace(/\.$/, "")}, ${NO_DOCUMENT_LINKS}.`, readWarnings };
  const location = shown.value.remoteLocation;
  if (!location) return { section: "", readWarnings };
  const link = (name: LogbookDocumentName) => documentLink(location.remote, location.commit, location.paths[name]);
  const spec = link("spec");
  const plan = link("plan");
  const tasks = link("tasks");
  if (!spec || !plan || !tasks) {
    return {
      section: "",
      warning: `The Logbook volume remote ${location.remote} has a form the Bridge cannot read, ${NO_DOCUMENT_LINKS}.`,
      readWarnings,
    };
  }
  return { section: documentLinksSection(template, changeId, { spec, plan, tasks }), readWarnings };
}

// The constitution instruction applies only when the target repository has a
// CONSTITUTION.md, in its checkout or at the base. The section must exist
// either way.
function constitutionSection(template: string, hasConstitution: boolean): string {
  const content = templateSection(template, CONSTITUTION_HEADING);
  if (!content) throw new Error(`prompt template has no content for '${CONSTITUTION_HEADING}'`);
  return hasConstitution ? content : "";
}

// A section runs from its heading line to the next `# ` heading.
export function templateSection(template: string, heading: string): string {
  const lines = template.split(/\r?\n/);
  const start = lines.findIndex((line) => line.trimEnd() === heading);
  if (start < 0) throw new Error(`prompt template is missing '${heading}'`);
  const next = lines.findIndex((line, index) => index > start && line.startsWith("# "));
  return lines
    .slice(start + 1, next < 0 ? lines.length : next)
    .join("\n")
    .trim();
}

// The merge request title is the specification's title. A document without a
// heading falls back to the given name.
function specificationTitle(text: string, fallback: string): string {
  const lines = text.split(/\r?\n/);
  let start = 0;
  if (lines[0]?.trim() === "---") start = lines.findIndex((line, index) => index > 0 && line.trim() === "---") + 1;
  let fenced = false;
  const headings: string[] = [];
  for (const line of lines.slice(start)) {
    if (/^\s*(```|~~~)/.test(line)) fenced = !fenced;
    else if (!fenced && line.startsWith("# ")) headings.push(line.slice(2).trim());
  }
  const title =
    headings.find((heading) => heading.startsWith("Specification:"))?.replace(/^Specification: */, "") ?? headings[0];
  return title?.trim() || fallback;
}

export function fillTemplate(content: string, values: Record<string, string>): string {
  return content.replace(/\{\{([a-z_]+)\}\}/g, (match, key: string) => {
    const value = values[key];
    if (value === undefined) throw new Error(`prompt template uses unknown value ${match}`);
    return value;
  });
}

export function oneLinePrompt(prompt: string): string {
  return prompt.replace(/\s+/g, " ").trim();
}

function stop(code: ErrorCode, message: string, details: object = {}): Report {
  return failed(bridgeError(code, message, details), details);
}

// Stops with a code that another module returned.
function forward(code: string, message: string, details: object = {}): Report {
  return failed(moduleError(code, message, details), details);
}

function failed(error: BridgeError, details: object): Report {
  return { ok: false, message: error.message, error, ...details } as Report;
}

function reportStatus(outcome: "delegated" | "resumed", message: string, details: Partial<Report>): Report {
  return { ok: true, outcome, message, ...details };
}

export async function delegate(options: DelegateOptions, dependencies: Dependencies): Promise<Report> {
  const { runner, environment, homeDirectory, templatePath } = dependencies;
  // agent becomes the worktree's agent once a resume finds it.
  const baseDetails: Partial<Report> = {
    claimed: false,
    change: options.changeId,
    branch: options.branch,
    base: options.base,
    agent: options.harnessType,
  };

  const backend = dependencies.backend ?? detectBackend(environment);
  if (!backend) return stop("not-in-herdr", NOT_IN_HERDR_MESSAGE, baseDetails);
  const hcProblem = backend === "hc" ? hcVersionProblem(runner) : undefined;
  if (hcProblem) return stop("external", `${hcProblem} Nothing was delegated.`, baseDetails);
  // Before any Logbook call, fetch, or Herdr call: a branch Git refuses would
  // otherwise fail only at the worktree, after the claim recorded it.
  if (invalidBranchName(runner, options.branch)) {
    return stop("usage", `'${options.branch}' is not a valid Git branch name. Nothing was delegated.`, baseDetails);
  }

  const modules = dependencies.modules ?? discoverModules(environment, homeDirectory);
  let repositoryId: string;
  let recordedChange: Change | undefined;
  let machine = "";
  let recordedSpecBody: string | undefined;
  let unrecordedPaths: { spec: string; plan: string; tasks: string } | undefined;
  if (options.unrecorded) {
    const temporaryRoot = resolve(dependencies.temporaryDirectory ?? tmpdir(), "nautilus-bridge");
    repositoryId = options.changeId.split("/")[0];
    const changePath = resolve(temporaryRoot, options.changeId);
    if (!pathIsWithin(temporaryRoot, changePath)) {
      return stop("refused", "The unrecorded change path is outside the temporary folder.", baseDetails);
    }
    if (!isDirectory(changePath)) {
      return stop(
        "unrecorded-change-not-found",
        `The unrecorded change was not found at ${changePath}. Unrecorded changes do not survive a restart.`,
        baseDetails,
      );
    }
    const unsafe = unsafeUnrecordedPath(temporaryRoot, changePath);
    if (unsafe) {
      return stop("refused", `The unrecorded change folder is not safe to read: ${unsafe}.`, baseDetails);
    }
    unrecordedPaths = {
      spec: join(changePath, "spec.md"),
      plan: join(changePath, "plan.md"),
      tasks: join(changePath, "tasks.md"),
    };
    for (const name of ["spec", "plan", "tasks"] as const) {
      if (readFrontmatter(unrecordedPaths[name])?.status !== "approved") {
        return stop("not-approved", `${name}.md must be approved before delegation.`, {
          ...baseDetails,
          documents: [name],
        });
      }
    }
  } else {
    if (!modules.logbook.available) {
      return stop(
        "logbook-unavailable",
        "Logbook is required but was not found. Its command is not available on PATH or through NAUTILUS_LOGBOOK. For an unrecorded change, pass --unrecorded.",
        baseDetails,
      );
    }

    // A failed read stops here, so a resume never falls back to Pi in place
    // of the recorded harness type.
    const showResult = await dependencies.logbook.show(options.changeId);
    addWarnings(baseDetails, showResult.warnings);
    if (!showResult.ok)
      return forward(
        showResult.failure?.code ?? "external",
        `${showResult.error.replace(/\.$/, "")}. Nothing was delegated.`,
        { ...baseDetails, ...showResult.failure?.details },
      );
    const change = showResult.value;
    if (!options.harnessTypeGiven && change.harnessType !== null) {
      if (!isHarnessType(change.harnessType)) {
        return stop(
          "usage",
          `The recorded harness type '${change.harnessType}' is not one of: ${HARNESS_TYPE_NAMES.join(", ")}. Pass --harness-type. Nothing was delegated.`,
          baseDetails,
        );
      }
      options.harnessType = change.harnessType;
      baseDetails.agent = change.harnessType;
    }
    repositoryId = change.repository.trim();
    for (const name of ["spec", "plan", "tasks"] as const) {
      if (change.documents[name] !== "approved") {
        return stop("not-approved", `${name}.md must be approved before delegation.`, {
          ...baseDetails,
          documents: [name],
        });
      }
    }
    const blockedBy = blockingPrerequisites(change.prerequisites);
    if (blockedBy.length > 0) {
      return stop("prerequisites-open", blockedMessage(options.changeId, blockedBy), {
        ...baseDetails,
        blocked_by: blockedBy,
      });
    }
    const name = machineName(environment, dependencies.hostname);
    if (!name.ok) return stop("usage", name.error, baseDetails);
    machine = name.name;
    const specification = await dependencies.logbook.document(options.changeId, "spec");
    addWarnings(baseDetails, specification.warnings);
    if (!specification.ok)
      return forward(specification.failure?.code ?? "external", specification.error, {
        ...baseDetails,
        ...specification.failure?.details,
      });
    if (specification.value.status !== "approved") {
      return stop("not-approved", "spec.md must be approved before delegation.", {
        ...baseDetails,
        documents: ["spec"],
      });
    }
    recordedSpecBody = specification.value.body;
    recordedChange = change;
  }

  const harnessModel =
    options.model ??
    (recordedChange?.harnessModel && recordedChange.harnessModel !== "none" ? recordedChange.harnessModel : "default");
  const modelList = harnessModels(environment, homeDirectory);
  addWarnings(baseDetails, modelList.warnings);
  if (!isKnownModel(options.harnessType, harnessModel, modelList.models)) {
    return stop(
      "usage",
      `unknown harness model ${harnessModel} for ${options.harnessType}. Valid models: ${modelList.models[options.harnessType].join(", ")}. Nothing was delegated.`,
      baseDetails,
    );
  }
  if (backend === "herdr" && harnessModel !== "default") {
    return stop("refused", "Harness models need herdr-core. Nothing was delegated.", baseDetails);
  }

  const repository = findRepository(runner, modules, repositoryId, options.repoPath);
  if (!repository.ok)
    return forward(repository.failure?.code ?? "repository-unavailable", repository.error, {
      ...baseDetails,
      ...repository.failure?.details,
    });
  const repositoryPath = repository.path;
  if (repository.warning) addWarnings(baseDetails, [repository.warning]);
  if (recordedChange) {
    const mismatch = ticketMismatch({ ticket: recordedChange.ticket, ticketKey: repository.ticketKey });
    if (mismatch) return stop("ticket-mismatch", mismatch, baseDetails);
  }
  const scope = recordedChange
    ? scopeOf({ changeId: options.changeId, ticket: recordedChange.ticket, ticketKey: repository.ticketKey })
    : options.changeId;
  const changeTrailer =
    recordedChange && scope !== options.changeId
      ? `Every commit must include a \`Change: ${options.changeId}\` trailer after the \`Task:\` trailers, including when the target repository has its own commit rules.`
      : "";
  const origin = originRemote(runner, repositoryPath);
  const resolvedBase = resolveBase(runner, repositoryPath, options.base, origin !== undefined);
  if (!resolvedBase.ok) return stop("external", resolvedBase.error, baseDetails);
  // Before the claim and the fast-forward: resolveBase keeps a base origin
  // does not have as given, so a misspelled base must stop here.
  if (!baseCommitExists(runner, repositoryPath, resolvedBase.ref)) {
    return stop("usage", missingBaseMessage(runner, repositoryPath, options.base, origin !== undefined), baseDetails);
  }
  const trackable = !options.unrecorded && origin !== undefined && recordableRemote(origin);
  // With --with-review, the latest review report of the change, read before
  // the claim: no report, or an incomplete one, stops here.
  let resumeReview: Record<string, string> | undefined;
  if (options.withReview) {
    const changeKey = options.unrecorded ? options.changeId.split("/")[1] : options.changeId;
    const latest = latestReview(dependencies.temporaryDirectory ?? tmpdir(), repositoryId, changeKey);
    if (!latest) {
      return stop(
        "review-missing",
        `${options.changeId} has no review report on this machine. Start one with bridge review, or resume without --with-review. Nothing was delegated.`,
        baseDetails,
      );
    }
    if (latest.verdict === "incomplete") {
      return stop(
        "review-missing",
        `The latest review of ${options.changeId}, of commit ${latest.record.commit}, is incomplete: ${latest.folder}. Nothing was delegated.`,
        { ...baseDetails, report: latest.folder },
      );
    }
    resumeReview = {
      review_commit: latest.record.commit,
      review_verdict: latest.verdict,
      review_files: latest.axes.map((axis) => `\`${axis.path}\``).join(", "),
    };
  }
  const warning =
    !options.unrecorded && origin !== undefined && !trackable
      ? ` The origin remote ${origin} has a form the Logbook cannot record, so no branch was recorded and the watcher cannot find the merge request.`
      : "";

  let template: string;
  try {
    template = dependencies.template ?? readFileSync(templatePath, "utf8");
  } catch (error) {
    return stop("external", `Could not read the delegation prompt template: ${String(error)}`, baseDetails);
  }
  let promptValues: Record<string, string>;
  try {
    // Without a recorded branch, the watcher cannot find the merge request,
    // so the change owner marks the change done by hand.
    const nextStep = options.unrecorded ? NOTHING_TO_MARK_DONE : trackable ? WATCHER_STEP : LOGBOOK_STATUS_STEP;
    const slug = options.changeId.split("/").at(-1)!;
    const specText = options.unrecorded ? readFileSync(unrecordedPaths!.spec, "utf8") : recordedSpecBody!;
    const title = specificationTitle(specText, options.unrecorded ? slug : options.changeId);
    promptValues = {
      branch: options.branch,
      base: options.base,
      change_id: options.unrecorded ? "" : options.changeId,
      scope,
      change_trailer: changeTrailer,
      document_reading: documentReading(
        modules.logbook,
        options.changeId,
        options.unrecorded ? unrecordedPaths : undefined,
      ),
      spec_reference: options.unrecorded
        ? `at \`${unrecordedPaths!.spec}\``
        : `with \`${logbookShellCommand(modules.logbook, ["show", options.changeId, "--document", "spec"])}\``,
      finish: `. ${nextStep}`,
      title: options.unrecorded || title === options.changeId ? title : `${options.changeId}: ${title}`,
      review_command: options.unrecorded
        ? `bridge review ${options.changeId} --unrecorded --branch ${options.branch}`
        : `bridge review ${options.changeId}`,
    };
    const resumeReviewSection = templateSection(template, RESUME_REVIEW_HEADING);
    if (!resumeReviewSection) throw new Error(`prompt template has no content for '${RESUME_REVIEW_HEADING}'`);
    promptValues.resume_review = resumeReview ? fillTemplate(resumeReviewSection, resumeReview) : "";
    promptValues.review_label = fillTemplate(
      reviewLabelSection(template, options.review === true, origin, !options.unrecorded && origin !== undefined),
      promptValues,
    );
    promptValues.commits = fillTemplate(commitSection(template, !options.unrecorded), promptValues);
    // The links need the volume commit after the claim, so the check uses
    // placeholders and the links are filled after the claim.
    const placeholder = documentLinksSection(template, options.changeId, {
      spec: "<link>",
      plan: "<link>",
      tasks: "<link>",
    });
    promptValues.document_links = options.unrecorded ? "" : placeholder;
    promptValues.merge_request = fillTemplate(mergeRequestSection(template, origin), promptValues);
    promptValues.constitution = constitutionSection(
      template,
      hasConstitution(runner, repositoryPath, resolvedBase.ref),
    );
    // Check both prompts before Herdr is asked about the worktree: the mode is
    // only known after that.
    for (const promptMode of ["delegate", "resume"] as const) {
      renderPrompt(template, promptMode, { ...promptValues, worktree_path: "<worktree>" });
    }
  } catch (error) {
    return stop("external", error instanceof Error ? error.message : String(error), baseDetails);
  }

  const warnings = [...(baseDetails.warnings ?? [])];
  if (warning) warnings.push(warning.trim());

  // A resume stays on the backend that started the change, and stops before
  // the claim when that is the other one (D3).
  if (options.resume) {
    const other = otherBackend(runner, backend, options.changeId, "No prompt was sent.");
    if (other) return stop("refused", other, keeping(baseDetails, warnings));
  }

  if (!options.resume) {
    const existing = await dependencies.agentPane.existingWorktree(repositoryPath, options.branch);
    if (!existing.ok)
      return stop("external", existing.message, { ...keeping(baseDetails, warnings), ...existing.details });
    if (existing.path) {
      const recorded = recordedChange?.harnessType;
      const known = options.harnessTypeGiven
        ? options.harnessType
        : recorded && isHarnessType(recorded)
          ? recorded
          : undefined;
      const resumeCommand = resumeCommandFor(options.changeId, options.branch, options.base, known);
      return stop(
        "worktree-exists",
        `A worktree for ${options.branch} exists at ${existing.path}. Resume with ${resumeCommand}.`,
        { ...keeping(baseDetails, warnings), worktree: existing.path, resume_command: resumeCommand },
      );
    }
  }

  // On herdr-core, make sure herdr-app has a repository space to nest the
  // change's space under (ADR 0032). It only affects the display, so a
  // failure is a warning.
  if (backend === "hc" && !options.repositorySpaceChecked) {
    const space = ensureRepositorySpace(runner, repositoryId, repositoryPath);
    if (!space.ok) warnings.push(`herdr-app may not nest this change under its repository: ${space.error}`);
  }

  // A resume uses a live agent's harness when no type was given, else the
  // recorded harness type, else Pi (NBR-0099).
  let harness = options.harnessType;
  if (options.resume) {
    const resumed = await resumeHarness(dependencies.agentPane, repositoryPath, options, recordedChange);
    if (!resumed.ok) return stop("usage", resumed.error, keeping(baseDetails, warnings));
    const liveResumeAgent = resumed.live;
    if (!options.harnessTypeGiven) harness = resumed.harness;
    if (liveResumeAgent && harnessModel !== "default") {
      warnings.push("the harness model applies only when a new agent starts");
    }
  }

  // The harness check, before the claim: a harness that is not on PATH or
  // cannot run a turn on this machine stops here with nothing claimed.
  let harnessProgram =
    options.harnessChecked && options.harnessProgram ? { harness, path: options.harnessProgram } : undefined;
  if (!options.harnessChecked) {
    const checked = harnessCheck(runner, harness);
    if (!checked.ok)
      return stop("external", `${checked.problem} Nothing was delegated.`, {
        ...keeping(baseDetails, warnings),
        agent: harness,
      });
    harnessProgram = { harness, path: checked.program };
  }

  // Claim the change for this machine, with where the merge request will come
  // from, before any Herdr call (ADR 0009). Another machine's claim, a
  // mismatch, or a failed claim stops before a worktree exists. A later stop
  // keeps the claim; a resume on this machine claims again, which changes
  // nothing.
  if (recordedChange) {
    const recordedRemote = recordedChange.remote ?? undefined;
    const recordedBranch = recordedChange.branch ?? undefined;
    if (
      trackable &&
      ((recordedRemote !== undefined && recordedRemote !== origin) ||
        (recordedBranch !== undefined && recordedBranch !== options.branch))
    ) {
      return stop(
        "branch-mismatch",
        `the Logbook records remote ${recordedRemote ?? "(none)"} and branch ${recordedBranch ?? "(none)"}, ` +
          `but this delegation uses remote ${origin} and branch ${options.branch}. No prompt was sent.`,
        baseDetails,
      );
    }
    // A claim by this machine without a remote, such as the watcher's for a
    // change queued without one, keeps its fields; the remote is recorded
    // after it.
    const claimedHere = recordedChange.claimedBy === machine;
    const addRemote = trackable && claimedHere && recordedRemote === undefined;
    const claimed = await dependencies.logbook.claim(
      options.changeId,
      trackable && !addRemote ? { machine, remote: origin, branch: options.branch } : { machine },
    );
    if (!claimed.ok)
      return forward(
        claimed.failure?.code ?? (claimed.refused ? "refused" : "external"),
        `${claimed.error.replace(/\.$/, "")}. Nothing was delegated.`,
        { ...keeping(baseDetails, warnings), ...claimed.failure?.details },
      );
    baseDetails.claimed = true;
    warnings.push(...claimed.warnings);
    // Read before the record below: a successful claim is pushed, but the
    // record may only sync with a warning, and a link to an unpushed commit
    // would not open. Without an origin remote, the agent opens no merge
    // request to link from.
    if (origin !== undefined) {
      const links = await documentLinks(dependencies.logbook, options.changeId, template);
      warnings.push(...links.readWarnings.filter((text) => !warnings.includes(text)));
      if (links.warning) warnings.push(links.warning);
      promptValues.document_links = links.section;
      promptValues.merge_request = fillTemplate(mergeRequestSection(template, origin), promptValues);
    }
    if (addRemote) {
      const recorded = await dependencies.logbook.record(options.changeId, {
        remote: origin,
        ...(recordedBranch === undefined ? { branch: options.branch } : {}),
      });
      if (!recorded.ok)
        return forward(recorded.failure?.code ?? "external", recorded.error, {
          ...keeping(baseDetails, warnings),
          ...recorded.failure?.details,
        });
      warnings.push(...recorded.warnings);
    }
  }

  if (!options.resume) {
    const defaultBranchWarning = fastForwardDefaultBranch(
      runner,
      repositoryPath,
      repository.defaultBranch,
      resolvedBase.ref === `origin/${repository.defaultBranch}`,
    );
    if (defaultBranchWarning) {
      warnings.push(defaultBranchWarning);
      baseDetails.default_branch_warning = defaultBranchWarning;
    }
  }
  if (warnings.length) baseDetails.warnings = warnings;

  const paneOptions: PrepareOptions & { model?: string } = {
    repositoryPath,
    branch: options.branch,
    base: resolvedBase.ref,
    harnessType: harness,
    harnessTypeGiven: options.harnessTypeGiven,
    resume: options.resume,
    timeoutMs: options.timeoutMs,
    herdrName: herdrAgentName(options.changeId, options.unrecorded ?? false),
    // Only herdr-core labels its terminals with the change ID.
    ...(backend === "hc"
      ? {
          changeId: options.changeId,
          harnessProgram,
          ...(harnessModel !== "default" ? { model: harnessModel } : {}),
        }
      : {}),
  };
  const prepared = await dependencies.agentPane.prepare(paneOptions);
  if (!prepared.ok)
    return stop("external", prepared.message, { ...keeping(baseDetails, warnings), ...prepared.details });
  const { ready } = prepared;
  warnings.push(...(ready.warnings ?? []));
  if (warnings.length) baseDetails.warnings = warnings;
  baseDetails.agent = ready.harnessType;
  const paneDetails = { workspace: ready.workspace, worktree: ready.worktreePath, agent_status: ready.status };

  let rendered: string;
  try {
    rendered = renderPrompt(template, ready.mode === "resumed" ? "resume" : "delegate", {
      ...promptValues,
      worktree_path: ready.worktreePath,
    });
  } catch (error) {
    return stop("external", error instanceof Error ? error.message : String(error), {
      ...keeping(baseDetails, warnings),
      ...paneDetails,
    });
  }

  const sent = await ready.send(oneLinePrompt(rendered));
  if (!sent.ok) return stop("external", sent.message, { ...keeping(baseDetails, warnings), ...sent.details });

  return reportStatus(
    ready.mode,
    `${ready.mode === "delegated" ? "Delegation prompt sent." : "Resume prompt sent."}${warning}`,
    {
      ...baseDetails,
      workspace: sent.workspace,
      worktree: ready.worktreePath,
      agent_status: sent.status,
    },
  );
}

// Adds warnings to the report details, each text once.
function addWarnings(details: Partial<Report>, texts: string[]): void {
  const merged = [...new Set([...(details.warnings ?? []), ...texts])];
  if (merged.length > 0) details.warnings = merged;
}

// The details of a stop after the checks: the warnings gathered so far stay
// in the report, and a stop without warnings has no `warnings` field.
function keeping(details: Partial<Report>, warnings: string[]): Partial<Report> {
  return warnings.length > 0 ? { ...details, warnings: [...warnings] } : details;
}

// Why the base names no commit: an empty repository gets the steps to fix
// it, which the Bridge leaves to the change owner; any other repository a
// misspelled base.
function missingBaseMessage(runner: Runner, repositoryPath: string, base: string, hasOrigin: boolean): string {
  if (repositoryHasCommits(runner, repositoryPath)) {
    return `Base ${base} does not name a commit in ${repositoryPath}. Nothing was delegated.`;
  }
  return `${emptyRepositoryHint(repositoryPath, base, hasOrigin, "delegate")} Nothing was delegated.`;
}

// The command that resumes a change, with --harness-type when the harness
// type is known, so it is explicit and also right on an older Bridge.
export function resumeCommandFor(changeId: string, branch: string, base: string, harnessType?: string): string {
  const command = `bridge delegate ${changeId} --resume --branch ${branch} --base ${base}`;
  return harnessType ? `${command} --harness-type ${harnessType}` : command;
}

// The harness of a resume without --harness-type: the one the live agent of
// the change names, else the recorded change's harness type, else the
// default. A recorded type that is not a harness type stops the resume.
async function resumeHarness(
  agentPane: AgentPane,
  repositoryPath: string,
  options: DelegateOptions,
  recordedChange: Change | undefined,
): Promise<{ ok: true; harness: HarnessType; live: boolean } | { ok: false; error: string }> {
  const live = await agentPane.existingHarness(repositoryPath, options.branch, options.changeId);
  if (live) return { ok: true, harness: options.harnessTypeGiven ? options.harnessType : live, live: true };
  const recorded = recordedChange?.harnessType;
  if (!recorded) return { ok: true, harness: options.harnessType, live: false };
  if (!isHarnessType(recorded)) {
    return {
      ok: false,
      error: `The recorded harness type '${recorded}' is not one of: ${HARNESS_TYPE_NAMES.join(", ")}. Pass --harness-type. Nothing was delegated.`,
    };
  }
  return { ok: true, harness: options.harnessTypeGiven ? options.harnessType : recorded, live: false };
}

export function readDelegateTemplate(): string {
  try {
    return readFileSync(TEMPLATE_PATH, "utf8");
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    throw new Error(`cannot read the prompt template ${TEMPLATE_PATH}: ${reason}`, { cause: error });
  }
}

// The agent pane of the backend: a Herdr pane, or an hc terminal.
export function agentPaneFor(backend: Backend | undefined, runner: Runner, runtime: Runtime = realRuntime): AgentPane {
  return backend === "hc" ? createHcAgentPane({ runner, runtime }) : createAgentPane({ runner, runtime });
}

export type QueuedRequest = {
  changeId: string;
  branch: string;
  base: string;
  harnessType: string;
  repoPath: string;
  model?: string;
  review?: boolean;
  repositorySpaceChecked?: boolean;
  harnessChecked?: boolean;
  harnessProgram?: string;
};
export type QueuedContext = {
  runner: Runner;
  environment: Environment;
  homeDirectory: string;
  runtime?: Runtime;
  templatePath?: string;
  template?: string | undefined;
  agentPane?: AgentPane;
  backend?: Backend;
  hostname?: () => string;
};

// Delegates a change the watcher has claimed, as `bridge delegate` would with
// the recorded branch and harness type. It never resumes.
export async function delegateQueued(
  request: QueuedRequest,
  logbook: Logbook,
  context: QueuedContext,
): Promise<Report & { code?: string | undefined; claimed: boolean }> {
  if (!isHarnessType(request.harnessType)) {
    const report = stop(
      "usage",
      `the recorded harness type '${request.harnessType}' is not one of: ${HARNESS_TYPE_NAMES.join(", ")}.`,
      {
        change: request.changeId,
        claimed: false,
      },
    );
    return { ...report, code: report.error?.code, claimed: false };
  }
  const runtime = context.runtime ?? realRuntime;
  const report = await delegate(
    {
      changeId: request.changeId,
      branch: request.branch,
      base: request.base,
      repoPath: request.repoPath,
      repositorySpaceChecked: request.repositorySpaceChecked,
      harnessChecked: request.harnessChecked,
      harnessProgram: request.harnessProgram,
      harnessType: request.harnessType,
      harnessTypeGiven: true,
      model: request.model,
      review: request.review,
      resume: false,
      timeoutMs: DEFAULT_TIMEOUT_MS,
      json: false,
    },
    {
      runner: context.runner,
      environment: context.environment,
      homeDirectory: context.homeDirectory,
      templatePath: context.templatePath ?? TEMPLATE_PATH,
      template: context.template,
      runtime,
      temporaryDirectory: tmpdir(),
      logbook,
      backend: context.backend,
      agentPane:
        context.agentPane ??
        agentPaneFor(context.backend ?? detectBackend(context.environment), context.runner, runtime),
      hostname: context.hostname,
    },
  );
  return {
    ...report,
    ...(report.error ? { code: report.error.code } : {}),
    claimed: report.claimed === true,
  };
}

export async function runDelegateCommand(
  args: string[],
  runner: Runner,
  environment: Environment,
  logbookOverride?: Logbook,
  agentPaneOverride?: AgentPane,
): Promise<DelegateCommandResult> {
  let options: DelegateOptions | "help";
  try {
    options = parseDelegateOptions(args);
  } catch (error) {
    const report: Report = stop("usage", error instanceof Error ? error.message : String(error), { claimed: false });
    return { kind: "report", code: errorExitCode(report.error!), report, json: args.includes("--json") };
  }
  if (options === "help") return { kind: "help", code: 0 };

  const modules = discoverModules(environment, homedir());
  const run = (command: string, commandArgs: string[]) => runner.run(command, commandArgs);
  if (!options.unrecorded && modules.logbook.available) {
    const version = await checkModuleVersion(modules.logbook, "logbook", run);
    if (!version.supported) {
      const details = {
        change: options.changeId,
        branch: options.branch,
        base: options.base,
        agent: options.harnessType,
        claimed: false,
      };
      const report = stop("module-version-unsupported", logbookVersionMessage(version), {
        ...details,
        module: "logbook",
        version: version.version ?? "unknown",
        supported_range: MODULE_VERSION_RANGES.logbook,
      });
      return { kind: "report", code: errorExitCode(report.error!), report, json: options.json };
    }
  }
  if (modules.charts.available) {
    const version = await checkModuleVersion(modules.charts, "charts", run);
    if (!version.supported) {
      modules.charts = { ...modules.charts, available: false, unavailableReason: version.reason };
    }
  }
  const asyncRunner = (command: string, commandArgs: string[], env?: NodeJS.ProcessEnv) =>
    Promise.resolve(runner.run(command, commandArgs, env ? { env } : undefined));
  const logbook = logbookOverride ?? createLogbook(modules.logbook, moduleTransport(asyncRunner));
  const report = await delegate(options, {
    runner,
    environment,
    homeDirectory: homedir(),
    templatePath: TEMPLATE_PATH,
    runtime: realRuntime,
    temporaryDirectory: tmpdir(),
    logbook,
    modules,
    agentPane: agentPaneOverride ?? agentPaneFor(detectBackend(environment), runner),
  });
  return { kind: "report", code: report.ok ? 0 : errorExitCode(report.error!), report, json: options.json };
}
