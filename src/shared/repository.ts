import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { ChartCommandError, showChart } from "./charts.ts";
import type { BridgeError } from "./errors.ts";
import { defaultBranchOf } from "./default-branch.ts";
import { ticketKeyOf } from "./scope.ts";
import { isDirectory } from "./modules.ts";
import type { ModuleDiscovery, Runner } from "./types.ts";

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

export function hasConstitution(runner: Runner, repositoryPath: string, base: string): boolean {
  if (existsSync(join(repositoryPath, "CONSTITUTION.md"))) return true;
  return runner.run("git", ["-C", repositoryPath, "cat-file", "-e", `${base}:CONSTITUTION.md`]).code === 0;
}
