import { realpathSync } from "node:fs";
import { homedir } from "node:os";
import { resolve } from "node:path";
import { parseJson, record } from "../../shared/json.ts";
import { outputExcerpt } from "../../shared/output-excerpt.ts";
import type { JsonRecord, Runner } from "../../shared/types.ts";
import { supportsVersion } from "../../shared/versions.ts";
import type { PaneState } from "../../shared/review-report.ts";
import type {
  AgentPane,
  AgentStatus,
  ExistingWorktreeResult,
  PaneDetails,
  PaneFailure,
  PrepareOptions,
  ReadyPane,
  ReviewTab,
  ReviewTabOptions,
  ReviewTabs,
  Runtime,
} from "./agent-pane.ts";
import { HARNESS_TYPE_NAMES, isHarnessType, type HarnessType } from "./harness-types.ts";
import { createGitWorktree, listGitWorktrees } from "./git-worktree.ts";
import { blockedDetails, harnessProgram, notOnPathProblem } from "./harness-check.ts";

// The herdr-core side of a delegation: the agent pane is a plain hc terminal
// in the change's worktree, labelled with the change ID and its role, that
// runs `pi` or `claude` directly, without a picker (ADR 0029). The checkout
// is a plain Git worktree, and this path never runs `herdr` (ADR 0032). hc's
// JSON may still change, so only `address`, `cwd`, `state`, `status.state`,
// and `labels` are read. This is the only helm module that runs `hc`.

export const CHANGE_LABEL = "nautilus.change";
export const ROLE_LABEL = "nautilus.role";
export const HARNESS_LABEL = "nautilus.harness";
export const HARNESS_MODEL_LABEL = "nautilus.model";
export const AXIS_LABEL = "nautilus.axis";
export const HERDR_SPACE_LABEL = "herdr.space";

// The hc versions whose JSON the Bridge reads. hc is at 0.x, so a new minor
// version may change it.
export const HC_VERSION_RANGE = "^0.1.22";

const POLL_INTERVAL_MS = 1_000;

type Labels = Record<string, string>;

function failure(message: string, details: PaneDetails = {}): PaneFailure {
  return { ok: false, message, details };
}

// hc prints a failure as `{"error":{"kind","message"}}` on standard error.
function hcError(stdout: string, stderr: string): JsonRecord | undefined {
  for (const text of [stderr, stdout]) {
    try {
      const error = record(record(JSON.parse(text))?.error);
      if (error) return error;
    } catch {
      // Not JSON.
    }
  }
  return undefined;
}

function errorText(stdout: string, stderr: string): string {
  const message = hcError(stdout, stderr)?.message;
  return typeof message === "string" ? message : (stderr || stdout).trim();
}

export function herdrSpaceId(changeId: string): string {
  return `nautilus-${changeId}`;
}

// The herdr space ID of the Bridge's own repository space.
export function repositorySpaceId(repositoryId: string): string {
  return `nautilus-repo-${repositoryId}`;
}

function labelArguments(labels: Labels): string[] {
  return Object.entries(labels).flatMap(([key, value]) => ["--label", `${key}=${value}`]);
}

function hcAnswer(output: string, label: string): JsonRecord {
  const parsed = record(parsedOutput(output, label));
  if (!parsed) throw new Error(`${label} returned an invalid response: ${outputExcerpt(output)}`);
  return parsed;
}

function parsedOutput(output: string, label: string): unknown {
  try {
    return parseJson(output, label);
  } catch {
    throw new Error(`${label} returned invalid JSON: ${outputExcerpt(output)}`);
  }
}

// The addresses of the terminals that carry all the labels: live ones, or
// with `all` finished ones too.
export function hcTerminals(
  runner: Runner,
  labels: Labels,
  all = false,
): { ok: true; addresses: string[] } | { ok: false; error: string } {
  const listed = runner.run("hc", ["ls", "--json", ...(all ? ["--all"] : []), ...labelArguments(labels)]);
  if (listed.code !== 0)
    return {
      ok: false,
      error: `hc ls failed: ${errorText(listed.stdout, listed.stderr) || `exit code ${listed.code}`}`,
    };
  try {
    const terminals = hcAnswer(listed.stdout, "hc ls").terminals;
    if (!Array.isArray(terminals)) return { ok: false, error: "hc ls returned no terminal list" };
    return {
      ok: true,
      addresses: terminals.flatMap((terminal) => {
        const address = record(terminal)?.address;
        return typeof address === "string" ? [address] : [];
      }),
    };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
}

export type RepositorySpaceResult = { ok: true; space: string; started: boolean } | { ok: false; error: string };

// A folder's real path, or its resolved path when it does not exist yet.
function realPath(path: string): string {
  try {
    return realpathSync(path);
  } catch (error) {
    if (["ENOENT", "ENOTDIR"].includes((error as NodeJS.ErrnoException).code ?? "")) return resolve(path);
    throw error;
  }
}

// Makes sure herdr-app has a space for the repository's main checkout, so it
// nests the spaces of the repository's changes under it. Any live terminal
// with a `herdr.space` label that started in the main checkout counts, the
// owner's too. Otherwise it starts one idle, kept shell there in the
// background. hc's `ls` shows no labels, so terminals in the main checkout are
// read one by one. hc failures are returned, never thrown: the space only
// affects how herdr-app shows things.
export function ensureRepositorySpace(
  runner: Runner,
  repositoryId: string,
  mainCheckout: string,
  shell = process.env.SHELL || "sh",
): RepositorySpaceResult {
  const main = realPath(mainCheckout);
  const listed = runner.run("hc", ["ls", "--json"]);
  if (listed.code !== 0)
    return {
      ok: false,
      error: `hc ls failed: ${errorText(listed.stdout, listed.stderr) || `exit code ${listed.code}`}`,
    };
  let terminals: unknown[];
  try {
    const value = hcAnswer(listed.stdout, "hc ls").terminals;
    if (!Array.isArray(value)) return { ok: false, error: "hc ls returned no terminal list" };
    terminals = value;
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
  for (const item of terminals) {
    const terminal = record(item);
    const address = terminal?.address;
    const cwd = terminal?.cwd;
    if (typeof address !== "string" || typeof cwd !== "string" || terminal?.state !== "live") continue;
    if (realPath(cwd) !== main) continue;
    const details = hcTerminal(runner, address);
    const space = details.labels[HERDR_SPACE_LABEL];
    if (space && details.status !== "missing") return { ok: true, space, started: false };
  }
  const space = repositorySpaceId(repositoryId);
  const started = runner.run("hc", [
    "run",
    "--bg",
    "--keep",
    "--no-parent",
    "--no-notify",
    "--json",
    "--cwd",
    mainCheckout,
    ...labelArguments({ [HERDR_SPACE_LABEL]: space, [ROLE_LABEL]: "repository" }),
    shell,
  ]);
  if (started.code !== 0) {
    return {
      ok: false,
      error: `hc run failed for the repository space: ${errorText(started.stdout, started.stderr) || `exit code ${started.code}`}`,
    };
  }
  return { ok: true, space, started: true };
}

export type HcTerminalState = {
  // `missing` once the program has finished.
  status: AgentStatus;
  labels: Labels;
  notFound?: boolean;
  error?: string;
};

// One terminal's agent status and labels. A terminal whose program reports no
// status is `unknown`.
export function hcTerminal(runner: Runner, address: string): HcTerminalState {
  const got = runner.run("hc", ["get", address, "--json"]);
  if (got.code !== 0) {
    const notFound = hcError(got.stdout, got.stderr)?.kind === "not_found";
    return {
      status: notFound ? "missing" : "unknown",
      labels: {},
      notFound,
      error: `hc get failed: ${errorText(got.stdout, got.stderr)}`,
    };
  }
  try {
    const terminal = hcAnswer(got.stdout, "hc get");
    const labels = Object.fromEntries(
      Object.entries(record(terminal.labels) ?? {}).filter(
        (entry): entry is [string, string] => typeof entry[1] === "string",
      ),
    );
    if (terminal.state === "finished") return { status: "missing", labels };
    const value = record(terminal.status)?.state;
    const status: AgentStatus =
      value === "idle" || value === "working" || value === "blocked" || value === "done" ? value : "unknown";
    return { status, labels };
  } catch (error) {
    const detail =
      error instanceof Error && error.message.includes("returned") ? error.message : outputExcerpt(got.stdout);
    return { status: "unknown", labels: {}, error: `hc returned invalid terminal details: ${detail}` };
  }
}

// Why hc cannot be used, or undefined: it does not answer, or its version is
// outside HC_VERSION_RANGE.
export function hcVersionProblem(runner: Runner): string | undefined {
  const result = runner.run("hc", ["--version"]);
  if (result.code !== 0)
    return `hc does not answer: ${errorText(result.stdout, result.stderr) || `exit code ${result.code}`}`;
  const version = /^hc\s+(\S+)/.exec(result.stdout.trim())?.[1];
  if (supportsVersion(version, HC_VERSION_RANGE)) return undefined;
  return `hc ${version ?? "with an unknown version"} is not supported; the Bridge needs hc ${HC_VERSION_RANGE}. Install a supported hc, for example with hc update --version 0.1.22.`;
}

// The screen lines and harness hint of a blocked agent's failure, from
// `hc read`.
export function hcBlocked(runner: Runner, status: AgentStatus, address: string, harness: HarnessType): string {
  return blockedDetails(harness, status, { kind: "hc", address }, () => {
    const result = runner.run("hc", ["read", address]);
    return result.code === 0
      ? { ok: true, text: result.stdout }
      : {
          ok: false,
          error: `hc read failed: ${errorText(result.stdout, result.stderr) || `exit code ${result.code}`}`,
        };
  });
}

// Starts the agent in a new terminal in the given folder. The terminal has no
// parent, so it outlives the Bridge process, and types no notes into it. hc
// runs the harness by its absolute path, because the hc holder's PATH may
// lack the harness (NBR-0099): the path the harness check found, or else
// the one the Bridge finds now. The harness label keeps the harness type. A
// terminal with a change label goes into the change's space; one without, such
// as a specify session, which has no change yet, goes into the given
// repository space.
export function startHcAgent(
  runner: Runner,
  options: {
    cwd: string;
    agent: HarnessType;
    labels: Labels;
    space?: string | undefined;
    name?: string | undefined;
    program?: string | undefined;
    model?: string | undefined;
  },
): { ok: true; address: string } | { ok: false; error: string } {
  const changeId = options.labels[CHANGE_LABEL];
  const space = changeId ? herdrSpaceId(changeId) : options.space;
  if (!space)
    return { ok: false, error: "The hc agent pane needs the change ID or a repository space to label its terminal." };
  const program = options.program ?? harnessProgram(runner, options.agent);
  if (!program)
    return {
      ok: false,
      error: `Could not start '${options.agent}' in an hc terminal: ${notOnPathProblem(options.agent)} No prompt was sent.`,
    };
  const started = runner.run("hc", [
    "run",
    "--bg",
    "--no-parent",
    "--no-notify",
    "--json",
    "--cwd",
    options.cwd,
    ...(options.name ? ["--name", options.name] : []),
    ...labelArguments({
      ...options.labels,
      [HARNESS_LABEL]: options.agent,
      [HERDR_SPACE_LABEL]: space,
      ...(options.model && options.model !== "default" ? { [HARNESS_MODEL_LABEL]: options.model } : {}),
    }),
    program,
    ...(options.model && options.model !== "default" ? ["--model", options.model] : []),
  ]);
  if (started.code !== 0) {
    return {
      ok: false,
      error: `Could not start '${options.agent}' in an hc terminal: ${errorText(started.stdout, started.stderr)}`,
    };
  }
  try {
    const address = hcAnswer(started.stdout, "hc run").address;
    if (typeof address !== "string") return { ok: false, error: "hc run returned no terminal address" };
    return { ok: true, address };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
}

// Waits until the agent reports a status, or its program ends, or the time
// is up.
export async function waitForHcAgent(
  runner: Runner,
  address: string,
  timeoutMs: number,
  runtime: Runtime,
): Promise<{ status: AgentStatus; timedOut: boolean }> {
  const deadline = runtime.now() + timeoutMs;
  while (true) {
    const { status } = hcTerminal(runner, address);
    if (status !== "unknown") return { status, timedOut: false };
    const remaining = deadline - runtime.now();
    if (remaining <= 0) return { status, timedOut: true };
    await runtime.sleep(Math.min(POLL_INTERVAL_MS, remaining));
  }
}

// An agent that finished a turn is ready for the next prompt.
function ready(status: AgentStatus): boolean {
  return status === "idle" || status === "done";
}

export function notReadyMessage(
  runner: Runner,
  status: AgentStatus,
  address: string,
  role: string,
  harness: HarnessType,
): string {
  return status === "missing"
    ? `The ${role} in hc terminal ${address} exited before the prompt was sent. No prompt was sent.`
    : `The ${role} in hc terminal ${address} became '${status}' before the prompt was sent. No prompt was sent.${hcBlocked(runner, status, address, harness)}`;
}

// Pastes the one-line prompt and reads the status after it.
export function sendHcPrompt(
  runner: Runner,
  address: string,
  prompt: string,
  harness: HarnessType,
): { ok: true; status: AgentStatus } | { ok: false; error: string; status: AgentStatus } {
  const sent = runner.run("hc", ["send", address, prompt, "--json"]);
  if (sent.code !== 0) {
    const { status } = hcTerminal(runner, address);
    return {
      ok: false,
      error: `Could not send the prompt. The failed send was not retried: ${errorText(sent.stdout, sent.stderr)}${hcBlocked(runner, status, address, harness)}`,
      status,
    };
  }
  return { ok: true, status: hcTerminal(runner, address).status };
}

export function createHcAgentPane({
  runner,
  runtime,
  homeDirectory = homedir(),
}: {
  runner: Runner;
  runtime: Runtime;
  homeDirectory?: string;
}): AgentPane {
  return {
    async existingWorktree(repositoryPath, branch): Promise<ExistingWorktreeResult> {
      let worktrees;
      try {
        worktrees = listGitWorktrees(runner, repositoryPath).filter((worktree) => worktree.branch === branch);
      } catch (error) {
        return failure(error instanceof Error ? error.message : String(error));
      }
      if (worktrees.length > 1) return failure(`More than one Git worktree uses branch ${branch}.`);
      return worktrees.length === 0 ? { ok: true } : { ok: true, path: worktrees[0].path };
    },
    async existingHarness(_repositoryPath, _branch, changeId): Promise<HarnessType | undefined> {
      if (!changeId) return undefined;
      const terminals = hcTerminals(runner, { [CHANGE_LABEL]: changeId, [ROLE_LABEL]: "implementation" });
      if (!terminals.ok || terminals.addresses.length !== 1) return undefined;
      const named = hcTerminal(runner, terminals.addresses[0]).labels[HARNESS_LABEL];
      return named && isHarnessType(named) ? named : undefined;
    },
    prepare: (options) => prepare(runner, runtime, homeDirectory, options),
  };
}

async function prepare(
  runner: Runner,
  runtime: Runtime,
  homeDirectory: string,
  options: PrepareOptions,
): Promise<{ ok: true; ready: ReadyPane } | PaneFailure> {
  if (!options.changeId) return failure("The hc agent pane needs the change ID to label its terminal.");
  const labels = { [CHANGE_LABEL]: options.changeId, [ROLE_LABEL]: "implementation" };
  const model = (options as PrepareOptions & { model?: string }).model;
  const warnings: string[] = [];

  let existing;
  try {
    existing = listGitWorktrees(runner, options.repositoryPath).filter(
      (worktree) => worktree.branch === options.branch,
    );
  } catch (error) {
    return failure(error instanceof Error ? error.message : String(error));
  }
  const terminals = hcTerminals(runner, labels);
  if (!terminals.ok) return failure(`${terminals.error}; refusing to assume the agent is missing`);
  if (terminals.addresses.length > 1) {
    return failure(
      `More than one hc terminal is labelled ${CHANGE_LABEL}=${options.changeId} and ${ROLE_LABEL}=implementation (${terminals.addresses.join(", ")}); refusing to choose one.`,
    );
  }

  let worktreePath: string;
  let mode: ReadyPane["mode"];
  let agent: HarnessType = options.harnessType;
  let found: Pick<PaneDetails, "agent"> = {};
  let address = terminals.addresses[0];
  let status: AgentStatus = "missing";
  let existingLabels: Labels | undefined;

  if (existing.length === 1) {
    worktreePath = existing[0].path;
    if (address) {
      const terminal = hcTerminal(runner, address);
      if (terminal.error)
        return failure(`${terminal.error}; refusing to assume the agent is missing`, {
          worktree: worktreePath,
          agent_status: terminal.status,
        });
      status = terminal.status;
      existingLabels = terminal.labels;
      const named = terminal.labels[HARNESS_LABEL];
      if (named) {
        if (options.harnessTypeGiven && named !== options.harnessType) {
          return failure(
            `The worktree's agent is '${named}'. Resume it without --harness-type or with --harness-type ${named}. No prompt was sent.`,
            {
              agent: named,
              worktree: worktreePath,
              agent_status: status,
            },
          );
        }
        if (!isHarnessType(named) && !options.harnessTypeGiven) {
          return failure(
            `The worktree's agent is unknown. Resume it with --harness-type <${HARNESS_TYPE_NAMES.join("|")}>. No prompt was sent.`,
            {
              agent: named,
              worktree: worktreePath,
              agent_status: status,
            },
          );
        }
        if (isHarnessType(named)) agent = named;
        found = { agent: named };
      }
      if (status === "working" || status === "blocked") {
        return failure(`The existing worktree has an agent with status '${status}'. No prompt was sent.`, {
          ...found,
          worktree: worktreePath,
          agent_status: status,
        });
      }
    }
    if (!options.resume) {
      return failure(`The existing worktree has status '${status}'. Ask the owner before using --resume.`, {
        ...found,
        worktree: worktreePath,
        agent_status: status,
      });
    }
    if (address && ready(status) && existingLabels && !(HERDR_SPACE_LABEL in existingLabels)) {
      const labelled = runner.run("hc", ["label", address, `${HERDR_SPACE_LABEL}=${herdrSpaceId(options.changeId)}`]);
      if (labelled.code !== 0) {
        const error = errorText(labelled.stdout, labelled.stderr) || `exit code ${labelled.code}`;
        warnings.push(`could not show hc terminal ${address} in herdr-app: ${error}`);
      }
    }
    mode = "resumed";
  } else if (existing.length > 1) {
    return failure(`More than one Git worktree uses branch ${options.branch}.`);
  } else {
    if (address) {
      return failure(
        `hc terminal ${address} is labelled ${CHANGE_LABEL}=${options.changeId}, but no worktree uses branch ${options.branch}. No prompt was sent.`,
      );
    }
    try {
      worktreePath = createGitWorktree(
        runner,
        options.repositoryPath,
        options.branch,
        options.base,
        homeDirectory,
      ).path;
    } catch (error) {
      return failure(`Could not create the worktree: ${error instanceof Error ? error.message : String(error)}`);
    }
    mode = "delegated";
  }

  // Without a live agent, start one and wait until it is ready.
  if (!address || !ready(status)) {
    const program = options.harnessProgram?.harness === agent ? options.harnessProgram.path : undefined;
    const started = startHcAgent(runner, { cwd: worktreePath, agent, labels, name: options.herdrName, program, model });
    if (!started.ok) return failure(started.error, { ...found, worktree: worktreePath, agent_status: "missing" });
    address = started.address;
    const waited = await waitForHcAgent(runner, address, options.timeoutMs, runtime);
    status = waited.status;
    if (waited.timedOut) {
      return failure(
        `No ready agent appeared within ${options.timeoutMs / 1000} seconds. Check hc terminal ${address} before continuing.`,
        {
          ...found,
          worktree: worktreePath,
          agent_status: status,
        },
      );
    }
    if (!ready(status)) {
      return failure(notReadyMessage(runner, status, address, "agent", agent), {
        ...found,
        worktree: worktreePath,
        agent_status: status,
      });
    }
  }

  const readyAddress = address;
  return {
    ok: true,
    ready: {
      mode,
      harnessType: agent,
      worktreePath,
      status,
      ...(warnings.length ? { warnings } : {}),
      async send(prompt) {
        const sent = sendHcPrompt(runner, readyAddress, prompt, agent);
        if (!sent.ok) return failure(sent.error, { ...found, worktree: worktreePath, agent_status: sent.status });
        return { ok: true, status: sent.status === "missing" ? status : sent.status };
      },
    },
  };
}

// Review terminals: one hc terminal per review axis in the worktree, each with
// a fresh agent session, labelled with the change ID and the axis (ADR 0027).
// herdr-core has no harness picker, so a review there needs a harness type.
export function createHcReviewTabs({ runner, runtime }: { runner: Runner; runtime: Runtime }): ReviewTabs {
  return { open: async (options) => openReviewTerminal(runner, runtime, options) };
}

function openReviewTerminal(
  runner: Runner,
  runtime: Runtime,
  options: ReviewTabOptions,
): { ok: true; tab: ReviewTab } | PaneFailure {
  const details: PaneDetails = { worktree: options.worktreePath };
  const agent = options.harnessType;
  if (!agent) {
    return failure(
      `herdr-core has no harness picker. Pass --harness-type <${HARNESS_TYPE_NAMES.join("|")}>. No prompt was sent.`,
      details,
    );
  }
  if (!options.changeId || !options.axis)
    return failure("An hc review terminal needs the change ID and the axis to label it.", details);
  const started = startHcAgent(runner, {
    cwd: options.worktreePath,
    agent,
    program: options.harnessProgram,
    labels: { [CHANGE_LABEL]: options.changeId, [ROLE_LABEL]: "review", [AXIS_LABEL]: options.axis },
  });
  if (!started.ok) return failure(started.error, { ...details, agent_status: "missing" });
  const address = started.address;
  return {
    ok: true,
    tab: {
      pane: address,
      workspace: options.workspace,
      async send(prompt) {
        const waited = await waitForHcAgent(runner, address, options.timeoutMs, runtime);
        if (waited.timedOut) {
          return failure(
            `No ready agent appeared in hc terminal ${address} within ${options.timeoutMs / 1000} seconds. No prompt was sent.`,
            {
              ...details,
              agent,
              agent_status: waited.status,
            },
          );
        }
        if (!ready(waited.status)) {
          return failure(notReadyMessage(runner, waited.status, address, "review agent", agent), {
            ...details,
            agent,
            agent_status: waited.status,
          });
        }
        const sent = sendHcPrompt(runner, address, prompt, agent);
        if (!sent.ok) return failure(sent.error, { ...details, agent, agent_status: sent.status });
        return { ok: true, harnessType: agent, status: sent.status === "missing" ? waited.status : sent.status };
      },
    },
  };
}

// The agent status of a review agent's hc terminal for the watcher's end
// check: `gone` once the terminal or its program is gone, and `unknown` when
// hc does not answer or the agent reports no status.
export function hcReviewPaneState(runner: Runner, address: string): PaneState {
  const terminal = hcTerminal(runner, address);
  if (terminal.notFound || terminal.status === "missing") return "gone";
  if (terminal.error || terminal.status === "unknown") return "unknown";
  return terminal.status;
}

// Ends the programs of the change's live hc terminals, for the cleanup of a
// merged change. Returns the first failure, or undefined.
export function endHcTerminals(runner: Runner, changeId: string): string | undefined {
  const terminals = hcTerminals(runner, { [CHANGE_LABEL]: changeId });
  if (!terminals.ok) return terminals.error;
  for (const address of terminals.addresses) {
    const killed = runner.run("hc", ["kill", address, "--json"]);
    if (killed.code !== 0)
      return `hc kill ${address} failed: ${errorText(killed.stdout, killed.stderr) || `exit code ${killed.code}`}`;
  }
  return undefined;
}

// Whether hc lists a terminal of the change, finished ones too. A hc that
// does not answer lists none.
export function hcHoldsChange(runner: Runner, changeId: string): boolean {
  const terminals = hcTerminals(runner, { [CHANGE_LABEL]: changeId }, true);
  return terminals.ok && terminals.addresses.length > 0;
}
