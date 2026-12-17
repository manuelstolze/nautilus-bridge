import { parseJson, record } from "../../shared/json.ts";
import type { CommandResult, Runner } from "../../shared/types.ts";
import type { HarnessType } from "./harness-types.ts";

// The harness check: before a claim or a review, the Bridge asks the harness
// on this machine whether it can run a turn, through the harness's own status
// command, which costs no tokens (NBR-0095). The hints here are shared by the
// check and by the `blocked` failures of both backends.

const SETUP_GUIDE = "guide/herdr-setup.md";
const CHECK_TIMEOUT_MS = 30_000;
const PI_NO_MODELS = "No models available";

// Where the change owner answers a blocked agent: the Herdr pane, or an hc
// terminal.
export type BlockedPlace = { kind: "herdr" } | { kind: "hc"; address: string };

type HarnessHint = {
  name: string;
  // The status command the check runs.
  command: [string, ...string[]];
  // The cause and the fix, for a failed check.
  cause: string;
  fix: string;
  // The hint for an agent that reports `blocked` before the prompt.
  blocked(place: BlockedPlace): string;
};

export const HARNESS_HINTS: Record<HarnessType, HarnessHint> = {
  claude: {
    name: "Claude",
    command: ["claude", "auth", "status"],
    cause: "Claude is not logged in on this machine",
    fix: "Run claude auth login, then try again.",
    blocked: (place) => {
      const where = place.kind === "hc" ? `with hc attach ${place.address}` : "in the pane";
      return `The agent may be asking whether to trust the folder; answer it ${where} and resume with --resume. See ${SETUP_GUIDE}.`;
    },
  },
  copilot: {
    name: "Copilot",
    // Copilot has no status command that checks the login without contacting
    // GitHub, so the check only runs the program (NBR-0150).
    command: ["copilot", "--version"],
    cause: "Copilot does not run on this machine",
    fix: "Install GitHub Copilot CLI (brew install copilot-cli), start copilot once and log in with /login, then try again.",
    blocked: (place) => {
      const where = place.kind === "hc" ? `with hc attach ${place.address}` : "in the pane";
      return `Copilot may be asking whether to trust the folder or to log in; answer it ${where} and resume with --resume. See ${SETUP_GUIDE}.`;
    },
  },
  pi: {
    name: "Pi",
    command: ["pi", "--list-models"],
    cause: "Pi has no model on this machine",
    fix: "Start pi and use /login, or configure a model, then try again.",
    blocked: (place) => {
      const where = place.kind === "hc" ? `attach with hc attach ${place.address}, then` : "in the pane,";
      return `Pi may have no model: ${where} log in to a provider with /login or configure a model, and resume with --resume. See ${SETUP_GUIDE}.`;
    },
  },
};

export type ScreenRead = { ok: true; text: string } | { ok: false; error: string };

const SCREEN_LINES = 5;

// What follows "No prompt was sent." in the failure of an agent that reports
// `blocked`: the last non-blank lines of its screen as an indented block,
// then the hint for its harness. The screen shows the real cause for any
// harness; when it cannot be read, the failure says so and still gives the
// hint. Empty for any other status, without reading the screen.
export function blockedDetails(
  harness: HarnessType,
  status: string,
  place: BlockedPlace,
  readScreen: () => ScreenRead,
): string {
  if (status !== "blocked") return "";
  const hint = HARNESS_HINTS[harness].blocked(place);
  let screen: ScreenRead;
  try {
    screen = readScreen();
  } catch (error) {
    screen = { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
  if (!screen.ok) return ` The agent's screen could not be read: ${screen.error.replace(/\.$/, "")}. ${hint}`;
  const lines = screen.text
    .split(/\r?\n/)
    .map((line) => line.trimEnd())
    .filter((line) => line.trim())
    .slice(-SCREEN_LINES);
  if (lines.length === 0) return ` The agent's screen is empty. ${hint}`;
  return ` The agent's screen ends with:\n${lines.map((line) => `    ${line}`).join("\n")}\n${hint}`;
}

export type HarnessCheck = { ok: true; program: string } | { ok: false; problem: string };

// Whether the harness can run a turn on this machine. It first finds the
// harness program on the Bridge's PATH, because an hc holder may start with
// another PATH and needs the absolute path (NBR-0099), then runs the status
// command with that path. A program that is not found, a nonzero exit code,
// or an answer the Bridge cannot read fails the check; the problem names the
// harness, the cause, the fix, and the harness's own text. A passing check
// holds the absolute path.
export function harnessCheck(runner: Runner, harness: HarnessType): HarnessCheck {
  const program = harnessProgram(runner, harness);
  if (!program) return { ok: false, problem: notOnPathProblem(harness) };
  const problem = statusProblem(runner, harness, program);
  return problem ? { ok: false, problem } : { ok: true, program };
}

// The absolute path of the harness program on the Bridge's PATH, or
// undefined when `command -v` finds none.
export function harnessProgram(runner: Runner, harness: HarnessType): string | undefined {
  let result: CommandResult;
  try {
    result = runner.run("sh", ["-c", 'command -v "$1"', "sh", harnessName(harness)]);
  } catch {
    // A shell that cannot run finds no harness program either.
    return undefined;
  }
  const path = result.code === 0 ? result.stdout.split(/\r?\n/, 1)[0].trim() : "";
  return path.startsWith("/") ? path : undefined;
}

export function notOnPathProblem(harness: HarnessType): string {
  const name = harnessName(harness);
  return `${HARNESS_HINTS[harness].name} is not on this machine's PATH (command -v ${name} finds nothing). Install it or add it to PATH, then try again.`;
}

function harnessName(harness: HarnessType): string {
  return HARNESS_HINTS[harness].command[0];
}

function statusProblem(runner: Runner, harness: HarnessType, program: string): string | undefined {
  const [, ...args] = HARNESS_HINTS[harness].command;
  const command = HARNESS_HINTS[harness].command.join(" ");
  let result: CommandResult;
  try {
    result = runner.run(program, args, { timeoutMs: CHECK_TIMEOUT_MS });
  } catch (error) {
    return problem(harness, `${command} could not run: ${error instanceof Error ? error.message : String(error)}`);
  }
  if (result.code !== 0) {
    return problem(harness, `${command} failed with exit code ${result.code}: ${outputText(result) || "no output"}`);
  }
  if (harness === "copilot") return undefined;
  return harness === "claude" ? claudeProblem(result, command) : piProblem(result, command);
}

function problem(harness: HarnessType, detail?: string): string {
  const hint = HARNESS_HINTS[harness];
  return `${hint.cause}${detail ? ` (${detail})` : ""}. ${hint.fix}`;
}

function outputText(result: CommandResult): string {
  return (result.stderr || result.stdout).trim().replace(/\s*\r?\n\s*/g, " ");
}

// Claude passes when `claude auth status` reports `loggedIn: true`.
function claudeProblem(result: CommandResult, command: string): string | undefined {
  let status: Record<string, unknown> | undefined;
  try {
    status = record(parseJson(result.stdout, command));
  } catch {
    status = undefined;
  }
  if (status?.loggedIn === true) return undefined;
  if (status?.loggedIn === false) return problem("claude", `${command} reports loggedIn: false`);
  return problem("claude", `${command} gave an answer the Bridge cannot read: ${outputText(result) || "no output"}`);
}

// Pi passes when `pi --list-models` lists at least one model: a row after
// its header row. The parser is lenient: any non-blank row that is not the
// header counts, unless Pi says it has no models.
function piProblem(result: CommandResult, command: string): string | undefined {
  const text = `${result.stdout}\n${result.stderr}`;
  if (text.includes(PI_NO_MODELS)) return problem("pi", `${command} prints "${PI_NO_MODELS}"`);
  const rows = result.stdout
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  const models = rows.filter((row) => !/^provider\s+model\b/i.test(row));
  if (models.length > 0) return undefined;
  return problem("pi", `${command} listed no model: ${outputText(result) || "no output"}`);
}
