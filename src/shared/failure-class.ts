import type { BridgeError } from "./errors.ts";
import type { CommandResult } from "./types.ts";

// What the watcher does after a failure (ADR 0021): retry it with backoff,
// stop because the change owner must fix it, or skip the change and note it.
export type FailureClass = "retry" | "stop" | "skip";

const STOP_CODES: ReadonlySet<string> = new Set([
  "unauthenticated",
  "usage",
  "module-version-unsupported",
  "logbook-unavailable",
  "unsupported-runtime",
]);

const SKIP_CODES: ReadonlySet<string> = new Set([
  "repository-unavailable",
  "entry-not-found",
]);

// Classifies a failure by its error code. `external`, `remote-unreachable`,
// and every code that is not a stop or skip code are retried. Lock errors and
// a failed daily-log write also stop the watcher; the Conn marks those itself.
export function classifyFailure(failure: Pick<BridgeError, "code">): FailureClass {
  if (STOP_CODES.has(failure.code)) return "stop";
  if (SKIP_CODES.has(failure.code)) return "skip";
  return "retry";
}

export type LoginTool = "gh" | "glab" | "git";

// Known messages of a missing or rejected login. Only these external tools are
// matched by message; anything else counts as `external` and is retried.
const LOGIN_MESSAGES: Readonly<Record<Exclude<LoginTool, "gh">, readonly RegExp[]>> = {
  glab: [/glab auth login/i, /401 Unauthorized/i],
  git: [/Authentication failed/i, /Permission denied \(publickey/i, /could not read Username/i],
};

// Whether a failed command of an external tool means its login is missing or
// was rejected: `gh` exits with code 4, and `glab` and `git` print a known
// message.
export function toolLoginFailure(tool: LoginTool, result: CommandResult): boolean {
  if (result.code === 0) return false;
  if (tool === "gh") return result.code === 4;
  const output = `${result.stderr}\n${result.stdout}`;
  return LOGIN_MESSAGES[tool].some((pattern) => pattern.test(output));
}
