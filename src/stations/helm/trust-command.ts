import { resolve } from "node:path";
import { booleanOption, parseCommandArguments } from "../../shared/arguments.ts";
import { bridgeCommand } from "../../shared/commands.ts";
import { bridgeError, type BridgeError } from "../../shared/errors.ts";
import { isDirectory } from "../../shared/modules.ts";
import type { Runner } from "../../shared/types.ts";
import { claudeTrustFiles, mainCheckoutPath, recordClaudeTrust, type ClaudeTrustFiles } from "./claude-trust.ts";

export type TrustReport = { ok: true; message: string; repository: string; result: "written" | "already" };

export type TrustCommandResult =
  | { kind: "help" }
  | { kind: "report"; json: boolean; report: TrustReport }
  | { kind: "error"; json: boolean; error: BridgeError };

export function trustUsage(): string {
  return [
    "Usage: bridge trust <local-path> [--json]",
    "",
    "Records Claude's trust for the main checkout of the Git repository at the path,",
    "whatever bridge settings says, so Claude starts there and in its worktrees",
    "without asking.",
    "  --json  Print the result as JSON.",
  ].join("\n");
}

// `bridge trust <local path>`: writes the trust flag for the repository's main
// checkout, even when the path is a linked worktree.
export function runTrustCommand(
  args: string[],
  runner: Runner,
  files: ClaudeTrustFiles = claudeTrustFiles(),
): TrustCommandResult {
  const parsed = parseCommandArguments(bridgeCommand("trust"), args);
  const json = args.includes("--json");
  if (parsed.ok && parsed.help) return { kind: "help" };
  if (!parsed.ok) return { kind: "error", json, error: bridgeError("usage", parsed.message) };
  const path = resolve(parsed.positionals[0] ?? "");
  const repository = isDirectory(path) ? mainCheckoutPath(runner, path) : undefined;
  if (!repository) {
    return {
      kind: "error",
      json,
      error: bridgeError("not-a-repository", `${path} is not in a Git repository.`, { path }),
    };
  }
  const trust = recordClaudeTrust(repository, files);
  if (trust.result === "failed") {
    return {
      kind: "error",
      json,
      error: bridgeError("external", `Cannot record Claude's trust for ${repository}: ${trust.reason}`, {
        repository,
      }),
    };
  }
  const message =
    trust.result === "written" ? `Recorded Claude's trust for ${repository}.` : `Claude already trusts ${repository}.`;
  return {
    kind: "report",
    json: booleanOption(parsed.options, "json"),
    report: { ok: true, message, repository, result: trust.result },
  };
}
