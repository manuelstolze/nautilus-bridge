import { blockingSleep, fetchBranch, parseLsRemoteCommit, type Sleeper } from "../../shared/branch-fetch.ts";
import { gitError } from "../../shared/default-branch.ts";
import type { Runner } from "../../shared/types.ts";

// The forms `logbook check` accepts for `remote`. Another form, such as a
// local path or an ssh alias, cannot be recorded.
export function recordableRemote(url: string): boolean {
  return (
    !/[?#\s]/.test(url) &&
    (/^https:\/\/[^/@]+/.test(url) || /^ssh:\/\/(?:[^/@:]+@)?[^/@]+/.test(url) || /^[^/@:]+@[^/@:]+:/.test(url))
  );
}

// Credentials in a remote must not reach the Logbook or the output: an
// http(s):// URL loses its user information, and any other URL its password.
export function withoutUserInfo(url: string): string {
  return url.replace(/^(https?:\/\/)[^/@]*@/i, "$1").replace(/^([a-z][a-z0-9+.-]*:\/\/[^/@:]*):[^/@]*@/i, "$1@");
}

// True when Git would refuse the branch name. The literal name is checked as
// refs/heads/<branch>: --branch would expand forms such as @{-1} to another
// branch. Needs no repository.
export function invalidBranchName(runner: Runner, branch: string): boolean {
  return (
    branch.startsWith("-") ||
    branch.includes("@{") ||
    runner.run("git", ["check-ref-format", `refs/heads/${branch}`]).code !== 0
  );
}

// True when the ref names a commit in the repository: a remote-tracking
// branch, a local branch, a tag, or a commit hash.
export function baseCommitExists(runner: Runner, repositoryPath: string, ref: string): boolean {
  return runner.run("git", ["-C", repositoryPath, "rev-parse", "--verify", "--quiet", `${ref}^{commit}`]).code === 0;
}

// False only when Git lists no commit on any ref, as in a repository made by
// `git init` that has no commits yet. A failed check counts as having commits.
export function repositoryHasCommits(runner: Runner, repositoryPath: string): boolean {
  const result = runner.run("git", ["-C", repositoryPath, "rev-list", "-n", "1", "--all"]);
  return result.code !== 0 || result.stdout.trim() !== "";
}

// The steps that fix a repository without commits, which the Bridge leaves
// to the change owner, ending with the command to run again. The caller adds
// its own "Nothing was ..." sentence.
export function emptyRepositoryHint(
  repositoryPath: string,
  base: string,
  hasOrigin: boolean,
  command: "delegate" | "queue",
): string {
  const push = hasOrigin ? ", push it to origin," : "";
  return `${repositoryPath} has no commits yet, so base ${base} names no commit. Make a first commit on ${base}${push} and ${command} again.`;
}

// The repository's `origin` remote without credentials, or undefined when it
// has none.
export function originRemote(runner: Runner, repositoryPath: string): string | undefined {
  const originResult = runner.run("git", ["-C", repositoryPath, "remote", "get-url", "origin"]);
  return originResult.code === 0 && originResult.stdout.trim()
    ? withoutUserInfo(originResult.stdout.trim())
    : undefined;
}

export type BaseResolution = { ok: true; ref: string } | { ok: false; error: string };

function baseFetchFailure(base: string, repositoryPath: string, result: ReturnType<Runner["run"]>): BaseResolution {
  return {
    ok: false,
    error: `Could not fetch ${base} from origin in ${repositoryPath}: ${gitError(result)}. Nothing was delegated.`,
  };
}

// Fetches only the requested remote branch and returns the ref the delegation
// must use. A base that is not a remote branch keeps its given value. A fetch
// that loses a race with another fetch of the same ref still succeeds when the
// ref names the remote's commit, and gets one retry otherwise.
export function resolveBase(
  runner: Runner,
  repositoryPath: string,
  base: string,
  hasOrigin: boolean,
  sleep: Sleeper = blockingSleep,
): BaseResolution {
  if (!hasOrigin) return { ok: true, ref: base };

  const timeout = { timeoutMs: 60_000 };
  const remoteBranch = runner.run(
    "git",
    ["-C", repositoryPath, "ls-remote", "--exit-code", "--heads", "origin", `refs/heads/${base}`],
    timeout,
  );
  if (remoteBranch.code === 2) return { ok: true, ref: base };
  if (remoteBranch.code !== 0) return baseFetchFailure(base, repositoryPath, remoteBranch);

  const fetched = fetchBranch(runner, repositoryPath, base, {
    ...timeout,
    expectedCommit: parseLsRemoteCommit(remoteBranch.stdout),
    sleep,
  });
  if (fetched.code !== 0) return baseFetchFailure(base, repositoryPath, fetched);
  return { ok: true, ref: `origin/${base}` };
}
