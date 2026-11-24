import { resolve } from "node:path";
import { ChartCommandError, showChart } from "../../shared/charts.ts";
import type { BridgeError } from "../../shared/errors.ts";
import { defaultBranchOf, gitError } from "../../shared/default-branch.ts";
import { ticketKeyOf } from "../../shared/scope.ts";
import { isDirectory } from "../../shared/modules.ts";
import type { ModuleDiscovery, Runner } from "../../shared/types.ts";

// The forms `logbook check` accepts for `remote`. Another form, such as a
// local path or an ssh alias, cannot be recorded.
export function recordableRemote(url: string): boolean {
  return !/[?#\s]/.test(url) &&
    (/^https:\/\/[^/@]+/.test(url) || /^ssh:\/\/(?:[^/@:]+@)?[^/@]+/.test(url) || /^[^/@:]+@[^/@:]+:/.test(url));
}

// Credentials in a remote must not reach the Logbook or the output: an
// http(s):// URL loses its user information, and any other URL its password.
export function withoutUserInfo(url: string): string {
  return url
    .replace(/^(https?:\/\/)[^/@]*@/i, "$1")
    .replace(/^([a-z][a-z0-9+.-]*:\/\/[^/@:]*):[^/@]*@/i, "$1@");
}

// True when Git would refuse the branch name. The literal name is checked as
// refs/heads/<branch>: --branch would expand forms such as @{-1} to another
// branch. Needs no repository.
export function invalidBranchName(runner: Runner, branch: string): boolean {
  return branch.startsWith("-") || branch.includes("@{") ||
    runner.run("git", ["check-ref-format", `refs/heads/${branch}`]).code !== 0;
}

// True when the ref names a commit in the repository: a remote-tracking
// branch, a local branch, a tag, or a commit hash.
export function baseCommitExists(runner: Runner, repositoryPath: string, ref: string): boolean {
  return runner.run("git", ["-C", repositoryPath, "rev-parse", "--verify", "--quiet", `${ref}^{commit}`]).code === 0;
}

export type RepositoryLookup =
  | { ok: true; path: string; ticketKey: string | null; defaultBranch: string; warning?: string }
  | { ok: false; error: string; failure?: BridgeError };

// Finds the target repository's Git root: the Charts local path when its
// status is ok, else the owner-given repository path.
export function findRepository(
  runner: Runner,
  modules: ModuleDiscovery,
  repositoryId: string,
  repoPath: string | undefined,
): RepositoryLookup {
  let repositoryPath: string | undefined;
  let ticketKey: string | null = null;
  let chartEntry: Record<string, unknown> | undefined;
  let chartsProblem: string | undefined;
  let chartsFailure: BridgeError | undefined;
  if (modules.charts.available) {
    try {
      const result = showChart(runner, modules.charts, repositoryId);
      if (!result.listed) {
        chartsProblem = `Charts does not list ${repositoryId}.`;
      } else {
        const chart = result.entry;
        chartEntry = chart;
        ticketKey = ticketKeyOf(chart);
        if (chart.local_path_status === "ok" && typeof chart.local_path === "string") {
          repositoryPath = resolve(chart.local_path);
        } else {
          chartsProblem = `Charts has no usable local path (${String(chart.local_path_status ?? "unknown")}).`;
        }
      }
    } catch (error) {
      chartsFailure = error instanceof ChartCommandError ? error.failure : undefined;
      chartsProblem = error instanceof Error ? error.message : String(error);
    }
  } else {
    chartsProblem = modules.charts.unavailableReason
      ? `Charts was skipped because ${modules.charts.unavailableReason}.`
      : "Charts was not found because its command is unavailable.";
  }

  if (!repositoryPath && repoPath) repositoryPath = repoPath;
  if (!repositoryPath) {
    return {
      ok: false,
      error: `${chartsProblem ?? "Charts did not provide a local path."} Pass --repo-path <path> to set it.`,
      ...(chartsFailure ? { failure: chartsFailure } : {}),
    };
  }
  if (!isDirectory(repositoryPath)) return { ok: false, error: `Repository path is not a folder: ${repositoryPath}.` };
  const rootResult = runner.run("git", ["-C", repositoryPath, "rev-parse", "--show-toplevel"]);
  if (rootResult.code !== 0 || !rootResult.stdout.trim()) {
    return { ok: false, error: `Repository path is not a Git worktree: ${repositoryPath}.` };
  }
  return {
    ok: true,
    path: resolve(rootResult.stdout.trim()),
    ticketKey,
    defaultBranch: defaultBranchOf(runner, resolve(rootResult.stdout.trim()), chartEntry),
    ...(modules.charts.unavailableReason && chartsProblem ? { warning: chartsProblem } : {}),
  };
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
// must use. A base that is not a remote branch keeps its given value.
export function resolveBase(
  runner: Runner,
  repositoryPath: string,
  base: string,
  hasOrigin: boolean,
): BaseResolution {
  if (!hasOrigin) return { ok: true, ref: base };

  const timeout = { timeoutMs: 60_000 };
  const remoteBranch = runner.run("git", [
    "-C", repositoryPath, "ls-remote", "--exit-code", "--heads", "origin", `refs/heads/${base}`,
  ], timeout);
  if (remoteBranch.code === 2) return { ok: true, ref: base };
  if (remoteBranch.code !== 0) return baseFetchFailure(base, repositoryPath, remoteBranch);

  const fetched = runner.run("git", [
    "-C", repositoryPath, "fetch", "origin",
    `refs/heads/${base}:refs/remotes/origin/${base}`,
  ], timeout);
  if (fetched.code !== 0) return baseFetchFailure(base, repositoryPath, fetched);
  return { ok: true, ref: `origin/${base}` };
}
