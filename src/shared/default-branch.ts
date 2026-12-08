import { blockingSleep, fetchBranch, parseLsRemoteCommit, type Sleeper } from "./branch-fetch.ts";
import type { JsonRecord, Runner } from "./types.ts";

// The credentials in a remote URL must not appear in an error message.
export function gitError(result: ReturnType<Runner["run"]>): string {
  const output = result.stderr.trim() || result.stdout.trim();
  return output ? output.replace(/([a-z][a-z0-9+.-]*:\/\/)[^/@\s'"]*@/gi, "$1") : `Git exited with code ${result.code}`;
}

// Charts names the default branch when it provides a non-empty value. Git's
// remote HEAD is the fallback; `main` is used when neither source is set.
export function defaultBranchOf(runner: Runner, repositoryPath: string, chartEntry?: JsonRecord): string {
  for (const value of [chartEntry?.default_branch, chartEntry?.["default-branch"]]) {
    if (typeof value === "string" && value.trim()) return value.trim();
  }
  const head = runner.run("git", ["-C", repositoryPath, "symbolic-ref", "--short", "refs/remotes/origin/HEAD"]);
  const branch = head.code === 0 ? head.stdout.trim().replace(/^origin\//, "") : "";
  return branch || "main";
}

const FETCH_TIMEOUT = { timeoutMs: 60_000 };

type Worktree = { path: string; branch?: string };

function worktreesOf(output: string): Worktree[] {
  const worktrees: Worktree[] = [];
  let current: Worktree | undefined;
  for (const line of output.split("\n")) {
    if (line.startsWith("worktree ")) {
      if (current) worktrees.push(current);
      current = { path: line.slice("worktree ".length) };
    } else if (line.startsWith("branch ") && current) {
      current.branch = line.slice("branch ".length);
    } else if (!line && current) {
      worktrees.push(current);
      current = undefined;
    }
  }
  if (current) worktrees.push(current);
  return worktrees;
}

function kept(branch: string, reason: string): string {
  return `kept local ${branch}: ${reason}`;
}

function errorMessage(error: unknown): string {
  return gitError({ code: 1, stdout: "", stderr: error instanceof Error ? error.message : String(error) });
}

// Move a local default branch only when the remote contains it and Git can
// fast-forward it without overwriting local work. A warning never stops the
// delegation or cleanup that called this function. The fetch tolerates a
// race with another fetch of the same ref (see fetchBranch).
export function fastForwardDefaultBranch(
  runner: Runner,
  repositoryPath: string,
  branch: string,
  fetched: boolean,
  sleep: Sleeper = blockingSleep,
): string | undefined {
  try {
    const origin = runner.run("git", ["-C", repositoryPath, "remote", "get-url", "origin"]);
    if (origin.code !== 0 || !origin.stdout.trim()) {
      return kept(branch, "the repository has no origin remote");
    }

    if (!fetched) {
      const remoteBranch = runner.run(
        "git",
        ["-C", repositoryPath, "ls-remote", "--exit-code", "--heads", "origin", `refs/heads/${branch}`],
        FETCH_TIMEOUT,
      );
      if (remoteBranch.code === 2) return kept(branch, `origin has no branch ${branch}`);
      if (remoteBranch.code !== 0) {
        return kept(branch, `could not fetch ${branch} from origin: ${gitError(remoteBranch)}`);
      }

      const fetchedBranch = fetchBranch(runner, repositoryPath, branch, {
        ...FETCH_TIMEOUT,
        expectedCommit: parseLsRemoteCommit(remoteBranch.stdout),
        sleep,
      });
      if (fetchedBranch.code !== 0) {
        return kept(branch, `could not fetch ${branch} from origin: ${gitError(fetchedBranch)}`);
      }
    }

    const local = runner.run("git", ["-C", repositoryPath, "rev-parse", "--verify", "--quiet", `refs/heads/${branch}`]);
    if (local.code !== 0 || !local.stdout.trim()) {
      return kept(branch, `there is no local ${branch}`);
    }
    const localSha = local.stdout.trim();

    const remote = runner.run("git", [
      "-C",
      repositoryPath,
      "rev-parse",
      "--verify",
      "--quiet",
      `refs/remotes/origin/${branch}`,
    ]);
    if (remote.code !== 0 || !remote.stdout.trim()) {
      return kept(branch, `origin has no branch ${branch}`);
    }
    const remoteSha = remote.stdout.trim();
    if (localSha === remoteSha) return undefined;

    const ancestor = runner.run("git", [
      "-C",
      repositoryPath,
      "merge-base",
      "--is-ancestor",
      `refs/heads/${branch}`,
      `refs/remotes/origin/${branch}`,
    ]);
    if (ancestor.code === 1) {
      return kept(branch, `it has commits that origin/${branch} does not contain`);
    }
    if (ancestor.code !== 0) {
      return kept(branch, `could not check whether it can fast-forward: ${gitError(ancestor)}`);
    }

    const listed = runner.run("git", ["-C", repositoryPath, "worktree", "list", "--porcelain"]);
    if (listed.code !== 0) {
      return kept(branch, `could not list worktrees: ${gitError(listed)}`);
    }
    const worktrees = worktreesOf(listed.stdout);
    const branchRef = `refs/heads/${branch}`;
    const mainCheckout = worktrees[0];
    const checkedOutElsewhere = worktrees.find((worktree, index) => index > 0 && worktree.branch === branchRef);
    if (checkedOutElsewhere) return kept(branch, `it is checked out in ${checkedOutElsewhere.path}`);

    if (mainCheckout?.branch === branchRef) {
      const status = runner.run("git", ["-C", repositoryPath, "status", "--porcelain", "--untracked-files=no"]);
      if (status.code !== 0) return kept(branch, `could not check the main checkout: ${gitError(status)}`);
      if (status.stdout.trim()) return kept(branch, "the main checkout has uncommitted changes");

      const merged = runner.run("git", ["-C", repositoryPath, "merge", "--ff-only", `refs/remotes/origin/${branch}`]);
      if (merged.code !== 0) return kept(branch, `git refused the fast-forward: ${gitError(merged)}`);
      return undefined;
    }

    const updated = runner.run("git", [
      "-C",
      repositoryPath,
      "update-ref",
      `refs/heads/${branch}`,
      remoteSha,
      localSha,
    ]);
    if (updated.code !== 0) return kept(branch, `git refused the fast-forward: ${gitError(updated)}`);
    return undefined;
  } catch (error) {
    return kept(branch, `could not update from origin: ${errorMessage(error)}`);
  }
}
