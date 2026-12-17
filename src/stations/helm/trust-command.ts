import { homedir } from "node:os";
import { resolve } from "node:path";
import { booleanOption, parseCommandArguments } from "../../shared/arguments.ts";
import { bridgeCommand } from "../../shared/commands.ts";
import { bridgeError, type BridgeError } from "../../shared/errors.ts";
import { isDirectory } from "../../shared/modules.ts";
import type { Runner } from "../../shared/types.ts";
import {
  claudeTrustFiles,
  mainCheckoutPath,
  recordClaudeTrust,
  type ClaudeTrustFiles,
  type ClaudeTrustResult,
} from "./claude-trust.ts";
import { copilotTrustFiles, recordCopilotTrust, type CopilotTrustFiles } from "./copilot-trust.ts";

type Recorded = "written" | "already";
export type TrustReport = {
  ok: true;
  message: string;
  repository: string;
  result: Recorded;
  copilot_result: Recorded;
};

export type TrustCommandResult =
  | { kind: "help" }
  | { kind: "report"; json: boolean; report: TrustReport }
  | { kind: "error"; json: boolean; error: BridgeError };

export function trustUsage(): string {
  return [
    "Usage: bridge trust <local-path> [--json]",
    "",
    "Records Claude's and Copilot's trust for the main checkout of the Git repository at",
    "the path, whatever bridge settings says, so they start there and in its worktrees",
    "without asking.",
    "  --json  Print the result as JSON.",
  ].join("\n");
}

// `bridge trust <local path>`: records Claude's and Copilot's trust for the
// repository's main checkout, even when the path is a linked worktree.
export function runTrustCommand(
  args: string[],
  runner: Runner,
  files: ClaudeTrustFiles = claudeTrustFiles(),
  copilotFiles: CopilotTrustFiles = copilotTrustFiles({}, homedir()),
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
  const claude = recordClaudeTrust(repository, files);
  const copilot = recordCopilotTrust(repository, copilotFiles);
  const failures = [
    ...(claude.result === "failed" ? [`Cannot record Claude's trust for ${repository}: ${claude.reason}`] : []),
    ...(copilot.result === "failed" ? [`Cannot record Copilot's trust for ${repository}: ${copilot.reason}`] : []),
  ];
  if (claude.result === "failed" || copilot.result === "failed") {
    return { kind: "error", json, error: bridgeError("external", failures.join(" "), { repository }) };
  }
  const message = [sentence("Claude", claude, repository), sentence("Copilot", copilot, repository)].join(" ");
  return {
    kind: "report",
    json: booleanOption(parsed.options, "json"),
    report: { ok: true, message, repository, result: claude.result, copilot_result: copilot.result },
  };
}

function sentence(tool: string, trust: Exclude<ClaudeTrustResult, { result: "failed" }>, repository: string): string {
  return trust.result === "written"
    ? `Recorded ${tool}'s trust for ${repository}.`
    : `${tool} already trusts ${repository}.`;
}
