// Fetches one branch into its remote-tracking ref and tolerates another
// process, such as a Git client's background fetch, updating the same ref at
// the same moment.

import type { CommandResult, Runner } from "./types.ts";

// A synchronous pause, because the Runner is synchronous.
export type Sleeper = (milliseconds: number) => void;

export type BranchFetchOptions = {
  timeoutMs: number;
  // The remote's commit for the branch from a preceding `ls-remote`.
  expectedCommit?: string | undefined;
  sleep: Sleeper;
};

export const RETRY_PAUSE_MS = 1_000;

// Git leaves this ref-lock error untranslated in every locale.
const LOCK_FAILURE = "cannot lock ref";

// Runs `git fetch origin refs/heads/<branch>:refs/remotes/origin/<branch>`.
// A failed fetch counts as successful when the remote-tracking ref now names
// the expected commit. After a `cannot lock ref` failure it pauses and fetches
// once more. Returns the last result; a throw from the runner becomes code 1.
export function fetchBranch(
  runner: Runner,
  repositoryPath: string,
  branch: string,
  options: BranchFetchOptions,
): CommandResult {
  const first = fetchOnce(runner, repositoryPath, branch, options.timeoutMs);
  if (first.code === 0 || refNames(runner, repositoryPath, branch, options.expectedCommit)) return succeeded(first);
  if (!isLockFailure(first)) return first;

  options.sleep(RETRY_PAUSE_MS);
  const second = fetchOnce(runner, repositoryPath, branch, options.timeoutMs);
  if (second.code === 0 || refNames(runner, repositoryPath, branch, options.expectedCommit)) return succeeded(second);
  return second;
}

// The commit of the first line of `git ls-remote` output, or undefined.
export function parseLsRemoteCommit(stdout: string): string | undefined {
  const commit = stdout.trim().split(/\s+/, 1)[0];
  return commit && /^[0-9a-f]{7,64}$/i.test(commit) ? commit : undefined;
}

// Blocks the thread for the given time without starting a process.
export function blockingSleep(milliseconds: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, milliseconds);
}

function fetchOnce(runner: Runner, repositoryPath: string, branch: string, timeoutMs: number): CommandResult {
  try {
    return runner.run(
      "git",
      ["-C", repositoryPath, "fetch", "origin", `refs/heads/${branch}:refs/remotes/origin/${branch}`],
      { timeoutMs },
    );
  } catch (error) {
    return { code: 1, stdout: "", stderr: error instanceof Error ? error.message : String(error) };
  }
}

function refNames(runner: Runner, repositoryPath: string, branch: string, commit: string | undefined): boolean {
  if (!commit) return false;
  try {
    const ref = runner.run("git", [
      "-C",
      repositoryPath,
      "rev-parse",
      "--verify",
      "--quiet",
      `refs/remotes/origin/${branch}`,
    ]);
    return ref.code === 0 && ref.stdout.trim() === commit;
  } catch {
    return false;
  }
}

function isLockFailure(result: CommandResult): boolean {
  return `${result.stderr}\n${result.stdout}`.includes(LOCK_FAILURE);
}

function succeeded(result: CommandResult): CommandResult {
  return result.code === 0 ? result : { ...result, code: 0 };
}
