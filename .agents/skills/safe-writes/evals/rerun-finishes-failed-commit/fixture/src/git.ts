import { spawnSync } from "node:child_process";

export type GitResult = { ok: true; stdout: string } | { ok: false; error: string };

// Runs git in the notes repository.
export function git(dir: string, args: string[]): GitResult {
  const result = spawnSync("git", args, { cwd: dir, encoding: "utf8", timeout: 10_000 });
  if (result.status === 0) return { ok: true, stdout: result.stdout };
  return { ok: false, error: (result.stderr || result.error?.message || `git ${args[0]} failed`).trim() };
}
