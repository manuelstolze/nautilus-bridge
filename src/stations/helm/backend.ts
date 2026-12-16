import type { Environment, Runner } from "../../shared/types.ts";
import { CHANGE_LABEL, hcTerminals, hcVersionProblem } from "./hc-agent-pane.ts";

// The terminal backend the Bridge runs its agents in: Herdr TUI (`herdr`) or
// herdr-core (`hc`). Both are supported while the change owner moves to
// herdr-core; the Herdr TUI code stays in its own modules so that removing it
// later is a deletion.

export type Backend = "hc" | "herdr";

export const BACKEND_NAMES: Record<Backend, string> = { hc: "herdr-core", herdr: "Herdr TUI" };

export const NOT_IN_HERDR_MESSAGE =
  "Run this command inside Herdr TUI (HERDR_ENV=1) or in a herdr-core terminal (HC_TERMINAL_ID is set).";

// herdr-core sets HC_TERMINAL_ID in its terminals. A terminal started from
// inside Herdr TUI also inherits HERDR_ENV=1, so herdr-core comes first.
export function detectBackend(environment: Environment): Backend | undefined {
  if (environment.HC_TERMINAL_ID) return "hc";
  if (environment.HERDR_ENV === "1") return "herdr";
  return undefined;
}

// Why the backend cannot be used, or undefined when it answers: hc must answer
// `server status` and have a supported version, Herdr must list its
// workspaces. `bridge watch --backend` and `bridge delegate --backend` probe
// the backend they are given with it.
export function backendProblem(runner: Runner, backend: Backend): string | undefined {
  const probe =
    backend === "hc" ? runner.run("hc", ["server", "status", "--json"]) : runner.run("herdr", ["workspace", "list"]);
  if (probe.code !== 0)
    return `${backend} does not answer: ${(probe.stderr || probe.stdout).trim() || `exit code ${probe.code}`}`;
  return backend === "hc" ? hcVersionProblem(runner) : undefined;
}

// Whether herdr-core holds a change, from what exists; nothing new is stored
// (D3). hc terminals labelled with the change ID, finished ones too, mean
// herdr-core. An hc that does not answer holds nothing. Herdr is never asked:
// on herdr-core the Bridge never runs `herdr` (ADR 0032), and inside Herdr
// TUI the Herdr side finds its own workspace.
export function changeBackend(runner: Runner, changeId: string): Backend | undefined {
  const terminals = hcTerminals(runner, { [CHANGE_LABEL]: changeId }, true);
  return terminals.ok && terminals.addresses.length > 0 ? "hc" : undefined;
}

// A change stays on the backend that started it. Only hc is asked, so inside
// herdr-core a change is never named as Herdr TUI's: a worktree without an hc
// terminal for the change is handled as an existing worktree instead. Returns
// the message to stop with, or undefined.
export function otherBackend(runner: Runner, backend: Backend, changeId: string, nothing: string): string | undefined {
  const owner = changeBackend(runner, changeId);
  if (!owner || owner === backend) return undefined;
  return (
    `${changeId} was delegated on ${BACKEND_NAMES[owner]}. Run this command inside ${BACKEND_NAMES[owner]}; ` +
    `a change stays on the backend that started it. ${nothing}`
  );
}
