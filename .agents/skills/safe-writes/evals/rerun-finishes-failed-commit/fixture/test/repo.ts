import { spawnSync } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// Git in tests ignores the user's settings and any outer repository.
process.env.GIT_CONFIG_GLOBAL = "/dev/null";
process.env.GIT_CONFIG_NOSYSTEM = "1";
process.env.GIT_AUTHOR_NAME = process.env.GIT_COMMITTER_NAME = "Test";
process.env.GIT_AUTHOR_EMAIL = process.env.GIT_COMMITTER_EMAIL = "test@example.com";
delete process.env.GIT_DIR;
delete process.env.GIT_WORK_TREE;

// Creates an empty notes repository with one commit.
export function makeRepo(): string {
  const dir = mkdtempSync(join(tmpdir(), "notes-"));
  run(dir, ["init", "-q", "-b", "main"]);
  run(dir, ["commit", "-q", "--allow-empty", "-m", "start"]);
  return dir;
}

export function run(dir: string, args: string[]): string {
  const result = spawnSync("git", args, { cwd: dir, encoding: "utf8" });
  if (result.status !== 0) throw new Error(`git ${args.join(" ")}: ${result.stderr}`);
  return result.stdout;
}
