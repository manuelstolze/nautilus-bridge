import type { Environment } from "../../shared/types.ts";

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
