import { realpathSync } from "node:fs";
import { resolve } from "node:path";
import { parseJson, record } from "../../shared/json.ts";
import { outputExcerpt } from "../../shared/output-excerpt.ts";
import type { JsonRecord, Runner } from "../../shared/types.ts";
import { supportsVersion } from "../../shared/versions.ts";
import type { AgentStatus, PaneDetails, PaneFailure, Runtime } from "./agent-pane.ts";
import { blockedDetails, harnessProgram, notOnPathProblem } from "./harness-check.ts";
import type { HarnessType } from "./harness-types.ts";

// The hc terminal calls that a delegation and a review share: labels, reading
// terminals, the repository space, starting an agent, and sending a prompt.

export const CHANGE_LABEL = "nautilus.change";
export const ROLE_LABEL = "nautilus.role";
export const HARNESS_LABEL = "nautilus.harness";
export const HARNESS_MODEL_LABEL = "nautilus.model";
export const AXIS_LABEL = "nautilus.axis";
export const HERDR_SPACE_LABEL = "herdr.space";

// The hc versions whose JSON the Bridge reads. hc is at 0.x, so a new minor
// version may change it.
export const HC_VERSION_RANGE = "^0.1.22";

export const POLL_INTERVAL_MS = 1_000;

export type Labels = Record<string, string>;

export function failure(message: string, details: PaneDetails = {}): PaneFailure {
  return { ok: false, message, details };
}

// hc prints a failure as `{"error":{"kind","message"}}` on standard error.
export function hcError(stdout: string, stderr: string): JsonRecord | undefined {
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

export function errorText(stdout: string, stderr: string): string {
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

export function labelArguments(labels: Labels): string[] {
  return Object.entries(labels).flatMap(([key, value]) => ["--label", `${key}=${value}`]);
}

export function hcAnswer(output: string, label: string): JsonRecord {
  const parsed = record(parsedOutput(output, label));
  if (!parsed) throw new Error(`${label} returned an invalid response: ${outputExcerpt(output)}`);
  return parsed;
}

export function parsedOutput(output: string, label: string): unknown {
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
export function realPath(path: string): string {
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
    // Implementation and specify sessions run Copilot without tool approvals;
    // review agents never do (constitution rule II, ADR 0050).
    allowAllTools?: boolean | undefined;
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
    ...(options.agent === "copilot" && options.allowAllTools ? ["--allow-all-tools"] : []),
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
export function ready(status: AgentStatus): boolean {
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
