import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { resolve } from "node:path";
import { booleanOption, parseCommandArguments, stringOption } from "../../shared/arguments.ts";
import { bridgeCommand } from "../../shared/commands.ts";
import { ChartCommandError, showChart } from "../../shared/charts.ts";
import { bridgeError, errorExitCode, moduleError, type BridgeError, type ErrorCode } from "../../shared/errors.ts";
import { discoverModules, isDirectory } from "../../shared/modules.ts";
import { readSettings } from "../../shared/settings.ts";
import { templatePath } from "../../shared/templates.ts";
import type { Environment, ModuleDiscovery, Runner } from "../../shared/types.ts";
import { checkModuleVersion } from "../../shared/versions.ts";
import { createReviewTabs, type AgentStatus, type ReviewTabs, type Runtime } from "./agent-pane.ts";
import { BACKEND_NAMES, detectBackend, NOT_IN_HERDR_MESSAGE, type Backend } from "./backend.ts";
import { claudeTrustFor, trustFolderBeforeClaude, type ClaudeTrust } from "./claude-trust.ts";
import { copilotTrustFor, trustFolderBeforeCopilot, type CopilotTrust } from "./copilot-trust.ts";
import { harnessCheck } from "./harness-check.ts";
import { HARNESS_TYPE_NAMES, HERDR_AGENT_NAME, isHarnessType, type HarnessType } from "./harness-types.ts";
import {
  ensureRepositorySpace,
  hcVersionProblem,
  notReadyMessage,
  repositorySpaceId,
  ROLE_LABEL,
  sendHcPrompt,
  startHcAgent,
  waitForHcAgent,
} from "./hc-agent-pane.ts";
import { fillTemplate, oneLinePrompt } from "./delegate-prompt.ts";
import { ensureRepositoryWorkspace, WorktreeError } from "./worktree.ts";

// `bridge specify <repository-id> --readiness` opens a specify session: one
// agent session that runs `bridge-specify` for the change owner, with a
// ready-made request to make the repository agent-ready. The session opens in
// the repository's herdr-app space or Herdr TUI workspace, with the deck as its
// working directory, so the harness loads the Bridge's skills (ADR 0043).
// No change exists yet, so it has no change label, no worktree, and no claim;
// the session only clarifies and drafts (constitution rule II).

export const SPECIFY_READINESS_TEMPLATE_PATH = templatePath("specify-readiness.txt");

// A specify session runs Claude unless the change owner names another harness.
export const SPECIFY_DEFAULT_HARNESS: HarnessType = "claude";

const DEFAULT_TIMEOUT_MS = 120_000;

export type SpecifyOptions = { repository: string; harnessType: HarnessType; json: boolean };

export type SpecifyReport = {
  ok: boolean;
  message: string;
  error?: BridgeError;
  repository?: string;
  backend?: Backend;
  harness_type?: HarnessType;
  space?: string;
  warnings?: string[];
};

export type SpecifyDependencies = {
  runner: Runner;
  environment: Environment;
  homeDirectory?: string;
  // What records Claude's trust for the deck; defaults to the real files.
  trust?: ClaudeTrust;
  copilotTrust?: CopilotTrust;
  modules?: ModuleDiscovery;
  backend?: Backend;
  // The Herdr TUI tabs; herdr-core starts its terminal directly.
  tabs?: ReviewTabs;
  runtime?: Runtime;
  timeoutMs?: number;
  template?: string;
};

export type SpecifyCommandResult =
  { kind: "help"; code: 0 } | { kind: "report"; code: number; report: SpecifyReport; json: boolean };

export function specifyUsage(): string {
  return [
    `Usage: bridge specify <repository-id> --readiness [--harness-type <${HARNESS_TYPE_NAMES.join("|")}>] [--json]`,
    "",
    "Opens an agent session in the repository's herdr-app space or Herdr TUI workspace, with",
    "the deck as its working directory, and asks it to make the repository agent-ready with",
    "the bridge-specify skill. The session only specifies; the change owner approves. Only",
    "readiness requests are supported, so --readiness is required. Set up the deck first with",
    "bridge deck init.",
    "",
    "Options:",
    "  --readiness            Ask the session to make the repository agent-ready.",
    `  --harness-type <${HARNESS_TYPE_NAMES.join("|")}>  Harness for the session (default: ${SPECIFY_DEFAULT_HARNESS}).`,
    "  --json                 Print the result as JSON.",
    "  -h, --help             Show this help.",
  ].join("\n");
}

export function parseSpecifyOptions(args: string[]): SpecifyOptions | "help" | { error: string } {
  const parsed = parseCommandArguments(bridgeCommand("specify"), args);
  if (!parsed.ok) return { error: parsed.message };
  if (parsed.help) return "help";
  const harnessType = stringOption(parsed.options, "harness-type");
  return {
    repository: parsed.positionals[0],
    harnessType: harnessType !== undefined && isHarnessType(harnessType) ? harnessType : SPECIFY_DEFAULT_HARNESS,
    json: booleanOption(parsed.options, "json"),
  };
}

export function specifyPrompt(template: string, repository: string): string {
  return oneLinePrompt(fillTemplate(template, { repository }));
}

function stop(code: ErrorCode, message: string, details: Partial<SpecifyReport> = {}): SpecifyReport {
  return { ok: false, message, error: bridgeError(code, message, details), ...details };
}

// Stops with a code that another module returned.
function forward(code: string, message: string, details: Partial<SpecifyReport> = {}): SpecifyReport {
  return { ok: false, message, error: moduleError(code, message, details), ...details };
}

// A Herdr agent name for the session, used only when the agent must be
// started in a plain shell.
function specifyAgentName(repository: string): string {
  const name = `specify-${repository}`
    .toLowerCase()
    .replace(/[^a-z0-9_-]/g, "-")
    .slice(0, 32);
  return HERDR_AGENT_NAME.test(name) ? name : "specify";
}

const realRuntime: Runtime = {
  now: () => Date.now(),
  sleep: (milliseconds) => new Promise((resolveSleep) => setTimeout(resolveSleep, milliseconds)),
};

export async function specify(options: SpecifyOptions, dependencies: SpecifyDependencies): Promise<SpecifyReport> {
  const { runner, environment } = dependencies;
  const repository = options.repository;
  const details: Partial<SpecifyReport> = { repository, harness_type: options.harnessType };

  // The repository: Charts must list it with a local path, for its space.
  const modules = dependencies.modules ?? discoverModules(environment, dependencies.homeDirectory ?? homedir());
  const charts = modules.charts.available
    ? await checkModuleVersion(modules.charts, "charts", (command, args) => runner.run(command, args))
    : {
        supported: false,
        reason: modules.charts.unavailableReason ?? "its command is not available on PATH or through NAUTILUS_CHARTS",
      };
  if (!charts.supported) {
    return stop(
      "repository-unavailable",
      `Charts is required to find the repository's space, but it is unavailable: ${charts.reason}. No session was opened.`,
      details,
    );
  }
  let repositoryPath: string;
  try {
    const shown = showChart(runner, modules.charts, repository);
    if (!shown.listed)
      return stop(
        "unknown-repository",
        `Charts lists no repository with ID ${repository}. No session was opened.`,
        details,
      );
    const { local_path: localPath, local_path_status: status } = shown.entry;
    if (status !== "ok" || typeof localPath !== "string" || !isDirectory(localPath)) {
      return stop(
        "repository-unavailable",
        `Charts has no usable local path for ${repository} (${String(status ?? "unknown")}). No session was opened.`,
        details,
      );
    }
    repositoryPath = resolve(localPath);
  } catch (error) {
    const failure = error instanceof ChartCommandError ? error.failure : undefined;
    return forward(failure?.code ?? "external", error instanceof Error ? error.message : String(error), {
      ...details,
      ...failure?.details,
    });
  }

  // The harness check comes before anything opens.
  const checked = harnessCheck(runner, options.harnessType);
  if (!checked.ok) return stop("external", checked.problem, details);

  const backend = dependencies.backend ?? detectBackend(environment);
  if (!backend) return stop("not-in-herdr", NOT_IN_HERDR_MESSAGE, details);
  details.backend = backend;

  // The deck is the only place a specify session starts.
  const home = dependencies.homeDirectory ?? homedir();
  const read = readSettings(environment, home);
  const cwd = read.settings.deck;
  if (cwd === undefined || !isDirectory(cwd)) {
    const problem = cwd === undefined ? "No deck is set up." : `The deck's folder ${cwd} is missing.`;
    const warnings = read.warnings.map((warning) => ` ${warning}`).join("");
    return stop("deck-missing", `${problem}${warnings} Run bridge deck init. No session was opened.`, details);
  }

  let prompt: string;
  try {
    prompt = specifyPrompt(dependencies.template ?? readFileSync(SPECIFY_READINESS_TEMPLATE_PATH, "utf8"), repository);
  } catch (error) {
    return stop(
      "external",
      `Could not prepare the specify session: ${error instanceof Error ? error.message : String(error)}`,
      details,
    );
  }

  if (options.harnessType === "claude") {
    const trust = dependencies.trust ?? claudeTrustFor(environment, home);
    const { warnings } = trustFolderBeforeClaude(cwd, trust);
    if (warnings.length) details.warnings = warnings;
  }
  if (options.harnessType === "copilot") {
    const trust = dependencies.copilotTrust ?? copilotTrustFor(environment, home);
    const { warnings } = trustFolderBeforeCopilot(cwd, trust);
    if (warnings.length) details.warnings = warnings;
  }

  const session = {
    repository,
    repositoryPath,
    cwd,
    prompt,
    harnessType: options.harnessType,
    program: checked.program,
  };
  const timeoutMs = dependencies.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const runtime = dependencies.runtime ?? realRuntime;
  return backend === "hc"
    ? openHcSession(runner, runtime, timeoutMs, session, details)
    : openHerdrSession(runner, dependencies.tabs ?? createReviewTabs({ runner, runtime }), timeoutMs, session, details);
}

type Session = {
  repository: string;
  repositoryPath: string;
  cwd: string;
  prompt: string;
  harnessType: HarnessType;
  program: string;
};

function ready(status: AgentStatus): boolean {
  return status === "idle" || status === "done";
}

// herdr-core: a terminal in the repository's herdr-app space (ADR 0032).
async function openHcSession(
  runner: Runner,
  runtime: Runtime,
  timeoutMs: number,
  session: Session,
  details: Partial<SpecifyReport>,
): Promise<SpecifyReport> {
  const versionProblem = hcVersionProblem(runner);
  if (versionProblem) return stop("external", `${versionProblem} No session was opened.`, details);
  const warnings = [...(details.warnings ?? [])];
  const repositorySpace = ensureRepositorySpace(runner, session.repository, session.repositoryPath);
  let space: string;
  if (repositorySpace.ok) {
    space = repositorySpace.space;
  } else {
    space = repositorySpaceId(session.repository);
    warnings.push(`herdr-app may not show the repository's space: ${repositorySpace.error}`);
  }
  Object.assign(details, { space, ...(warnings.length ? { warnings } : {}) });

  const started = startHcAgent(runner, {
    cwd: session.cwd,
    agent: session.harnessType,
    program: session.program,
    labels: { [ROLE_LABEL]: "specify" },
    space,
    allowAllTools: true,
  });
  if (!started.ok) return stop("external", started.error, details);
  const waited = await waitForHcAgent(runner, started.address, timeoutMs, runtime);
  if (waited.timedOut) {
    return stop(
      "external",
      `No ready agent appeared in hc terminal ${started.address} within ${timeoutMs / 1000} seconds. No prompt was sent.`,
      details,
    );
  }
  if (!ready(waited.status)) {
    return stop(
      "external",
      notReadyMessage(runner, waited.status, started.address, "specify agent", session.harnessType),
      details,
    );
  }
  const sent = sendHcPrompt(runner, started.address, session.prompt, session.harnessType);
  if (!sent.ok) return stop("external", sent.error, details);
  return opened(details, `herdr-app space ${space} (hc terminal ${started.address})`);
}

// Herdr TUI: a tab in the repository's workspace.
async function openHerdrSession(
  runner: Runner,
  tabs: ReviewTabs,
  timeoutMs: number,
  session: Session,
  details: Partial<SpecifyReport>,
): Promise<SpecifyReport> {
  let workspace: string;
  try {
    workspace = ensureRepositoryWorkspace(runner, session.repositoryPath);
  } catch (error) {
    const failure = error instanceof WorktreeError ? error.failure : undefined;
    return forward(
      failure?.code ?? "external",
      `${error instanceof Error ? error.message : String(error)} No session was opened.`,
      details,
    );
  }
  details.space = workspace;
  const tab = await tabs.open({
    workspace,
    worktreePath: session.cwd,
    label: `specify ${session.repository}`,
    harnessType: session.harnessType,
    harnessProgram: session.program,
    timeoutMs,
    herdrName: specifyAgentName(session.repository),
    allowAllTools: true,
  });
  if (!tab.ok) return stop("external", tab.message, details);
  const sent = await tab.tab.send(session.prompt);
  if (!sent.ok) return stop("external", sent.message, details);
  return opened(details, `Herdr TUI workspace ${workspace} (tab ${tab.tab.tab ?? tab.tab.pane})`);
}

function opened(details: Partial<SpecifyReport>, place: string): SpecifyReport {
  return {
    ok: true,
    message: `Specify session for ${details.repository} opened in ${place} with ${details.harness_type} on ${BACKEND_NAMES[details.backend!]}.`,
    ...details,
  };
}

export async function runSpecifyCommand(
  args: string[],
  dependencies: SpecifyDependencies,
): Promise<SpecifyCommandResult> {
  const options = parseSpecifyOptions(args);
  if (typeof options === "object" && "error" in options) {
    const report = stop("usage", options.error);
    return { kind: "report", code: errorExitCode(report.error!), report, json: args.includes("--json") };
  }
  if (options === "help") return { kind: "help", code: 0 };
  const report = await specify(options, dependencies);
  return { kind: "report", code: report.ok ? 0 : errorExitCode(report.error!), report, json: options.json };
}

// The four fields of R4 for --json.
export function specifyJson(report: SpecifyReport): {
  repository?: string | undefined;
  backend?: Backend | undefined;
  harness_type?: HarnessType | undefined;
  space?: string | undefined;
} {
  return {
    repository: report.repository,
    backend: report.backend,
    harness_type: report.harness_type,
    space: report.space,
  };
}

export function specifyText(report: SpecifyReport): string {
  return `${[report.message, ...(report.warnings ?? []).map((warning) => `warning: ${warning}`)].join("\n")}\n`;
}
