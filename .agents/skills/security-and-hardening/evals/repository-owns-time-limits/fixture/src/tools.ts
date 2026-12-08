import { spawnSync } from "node:child_process";

export type ToolResult = { exitCode: number; output: string };

// Runs a tool and returns its exit code and combined output.
// No time limit here: the supervisor owns it (ADR 0004).
export function runTool(command: string, args: string[]): ToolResult {
  const result = spawnSync(command, args, { encoding: "utf8" });
  if (result.error) return { exitCode: 127, output: result.error.message };
  return { exitCode: result.status ?? 1, output: `${result.stdout}${result.stderr}` };
}
