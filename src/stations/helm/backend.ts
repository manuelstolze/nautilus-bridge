import type { Environment, Runner } from "../../shared/types.ts";
import { CHANGE_LABEL, hcTerminals } from "./hc-agent-pane.ts";
import { listWorktrees } from "./worktree.ts";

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

// The backend a change was delegated on, from what exists; nothing new is
// stored (D3). hc terminals labelled with the change ID, finished ones too,
// mean herdr-core. With `herdrWorktree`, an open Herdr workspace for the
// change's branch means Herdr TUI. A backend that does not answer counts as
// holding nothing, so the result is undefined when neither holds the change.
export function changeBackend(
  runner: Runner,
  changeId: string,
  herdrWorktree?: { repository: string; branch: string },
): Backend | undefined {
  const terminals = hcTerminals(runner, { [CHANGE_LABEL]: changeId }, true);
  if (terminals.ok && terminals.addresses.length > 0) return "hc";
  if (herdrWorktree) {
    try {
      const worktrees = listWorktrees(runner, { worktrees: new Map() }, herdrWorktree.repository);
      if (worktrees.some((worktree) => worktree.branch === herdrWorktree.branch && worktree.workspace)) return "herdr";
    } catch {
      // Herdr does not answer.
    }
  }
  return undefined;
}

// A change stays on the backend that started it. Inside Herdr TUI only hc is
// asked, since the Herdr side finds its own workspace; inside herdr-core both
// are. Returns the message to stop with, or undefined.
export function otherBackend(runner: Runner, backend: Backend, changeId: string, repository: string, branch: string, nothing: string): string | undefined {
  const owner = changeBackend(runner, changeId, backend === "hc" ? { repository, branch } : undefined);
  if (!owner || owner === backend) return undefined;
  return `${changeId} was delegated on ${BACKEND_NAMES[owner]}. Run this command inside ${BACKEND_NAMES[owner]}; ` +
    `a change stays on the backend that started it. ${nothing}`;
}
