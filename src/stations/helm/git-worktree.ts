import { homedir } from "node:os";
import { basename, join, resolve } from "node:path";
import type { Runner } from "../../shared/types.ts";
import { run, type Worktree } from "./worktree.ts";

// On herdr-core the Bridge creates, lists, and removes the worktrees itself
// with Git, because neither hc nor herdr-app does (ADR 0029). It uses the path
// layout of Herdr TUI, so both backends share one place and the folder trust
// Claude already has there keeps working. Every failure is a WorktreeError.

// ~/.herdr/worktrees/<repository folder>/<branch, lower-cased, "/" replaced by "-">
export function herdrStylePath(repository: string, branch: string, home = homedir()): string {
  return join(home, ".herdr", "worktrees", basename(resolve(repository)), branch.toLowerCase().replaceAll("/", "-"));
}

// The repository's worktrees, from `git worktree list --porcelain`. The first
// one is the source checkout; the others are linked worktrees. A detached
// worktree has no branch and is left out.
export function listGitWorktrees(runner: Runner, repository: string): Worktree[] {
  const text = run(runner, "git worktree list", "git", ["-C", repository, "worktree", "list", "--porcelain"]);
  const worktrees: Worktree[] = [];
  let index = 0;
  for (const block of text.split(/\r?\n\r?\n/)) {
    const lines = block.split(/\r?\n/).filter((line) => line.trim());
    const path = lines.find((line) => line.startsWith("worktree "))?.slice("worktree ".length);
    if (!path) continue;
    const linked = index > 0;
    index += 1;
    const branch = lines
      .find((line) => line.startsWith("branch "))
      ?.slice("branch ".length)
      .replace(/^refs\/heads\//, "");
    if (branch) worktrees.push({ path: resolve(path), branch, linked });
  }
  return worktrees;
}

// Creates a linked worktree for the branch at the Herdr TUI path. A branch
// that exists is checked out as it is; a new one starts at the base.
export function createGitWorktree(
  runner: Runner,
  repository: string,
  branch: string,
  base: string,
  home = homedir(),
): Worktree {
  const path = herdrStylePath(repository, branch, home);
  const exists =
    runner.run("git", ["-C", repository, "rev-parse", "--verify", "--quiet", `refs/heads/${branch}`]).code === 0;
  run(
    runner,
    "git worktree add",
    "git",
    exists
      ? ["-C", repository, "worktree", "add", path, branch]
      : ["-C", repository, "worktree", "add", "-b", branch, path, base],
  );
  return { path, branch, linked: true };
}

// Removes the worktree and its local branch.
export function removeGitWorktree(runner: Runner, repository: string, worktree: Worktree): void {
  run(runner, "git worktree remove", "git", ["-C", repository, "worktree", "remove", worktree.path]);
  run(runner, "git branch -D", "git", ["-C", repository, "branch", "-D", worktree.branch]);
}
