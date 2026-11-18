import { discoverModules } from "../../shared/modules.ts";
import { createLogbook, npmTransport, type Change, type Logbook } from "../../shared/logbook.ts";
import { CHANGE_ID, type Environment, type Runner } from "../../shared/types.ts";
import { refreshChange, type MergeRequestStatus, type RefreshOutcome, type RefreshResult } from "./refresh.ts";
export type MergeRequestDependencies = {
  runner: Runner;
  environment: Environment;
  homeDirectory: string;
  logbook?: Logbook;
};
type ChangeResult = {
  change: string;
  outcome: RefreshOutcome;
  status: MergeRequestStatus | null;
  merge_request: string | null;
  message?: string;
};

function usage(): string {
  return [
    "Usage: bridge merge-request [<change-id>] [--json]",
    "",
    "Finds the merge request of a recorded change on its host by the branch recorded",
    "at delegation, with gh for github.com and glab for every other host. Records its",
    "link and status in the Logbook, and marks the change done when it is merged and the",
    "plan and task list are approved. Without a change ID, it refreshes every approved",
    "change that records a branch.",
    "",
    "This is the one-shot fallback for when no watcher runs; bridge watch does the same on",
    "every poll. It cleans up no worktree and takes no lock.",
    "",
    "Options:",
    "  --json      Print one record per change as JSON.",
    "  -h, --help  Show this help.",
  ].join("\n");
}

// Keeps the output records of `bridge merge-request` as they were before the
// refresh moved to refresh.ts.
function changeResult(item: RefreshResult): ChangeResult {
  return {
    change: item.change,
    outcome: item.outcome,
    status: item.status,
    merge_request: item.url,
    ...(item.message ? { message: item.message } : {}),
  };
}

function resultLine(item: ChangeResult): string {
  switch (item.outcome) {
    case "recorded":
      return `${item.change}: ${item.status} ${item.merge_request}`;
    case "done":
      return `${item.change}: ${item.status} ${item.merge_request}, marked done`;
    case "unchanged":
      return `${item.change}: ${item.status} ${item.merge_request} (unchanged)`;
    case "none":
      return `${item.change}: no merge request`;
    default:
      return `${item.change}: ${item.outcome}: ${item.message}`;
  }
}

// Runs `bridge merge-request` and returns its exit code: 0 when every change
// was refreshed, 1 when a change was skipped or failed, 2 for a usage error.
export async function runMergeRequest(args: string[], dependencies: MergeRequestDependencies): Promise<number> {
  const { runner, environment, homeDirectory } = dependencies;
  if (args.includes("--help") || args.includes("-h")) {
    process.stdout.write(`${usage()}\n`);
    return 0;
  }
  const json = args.includes("--json");
  const fail = (message: string, code: number): number => {
    if (json) process.stdout.write(`${JSON.stringify({ ok: false, message })}\n`);
    else process.stderr.write(`${message}\n${code === 2 ? `${usage()}\n` : ""}`);
    return code;
  };
  const positional = args.filter((argument) => argument !== "--json");
  const unknown = positional.find((argument) => argument.startsWith("-"));
  if (unknown) return fail(`unknown option: ${unknown}`, 2);
  if (positional.length > 1) return fail("merge-request takes at most one change ID", 2);
  const changeId = positional[0];
  if (changeId !== undefined && !CHANGE_ID.test(changeId)) {
    return fail("change ID must be <KEY>-<NNNN>, for example NBR-0006", 2);
  }

  const location = discoverModules(environment, homeDirectory).logbook;
  if (!location.available) return fail(`Logbook is required but was not found at ${location.path}.`, 1);
  const asyncRunner = (command: string, commandArgs: string[]) => Promise.resolve(runner.run(command, commandArgs));
  const logbook = dependencies.logbook ?? createLogbook(location.path, npmTransport(asyncRunner));

  let changes: Change[];
  if (changeId) {
    const result = await logbook.show(changeId);
    if (!result.ok) return fail(result.error, 1);
    changes = [result.value];
  } else {
    const result = await logbook.list();
    if (!result.ok) return fail(result.error, 1);
    changes = result.value.filter((change) => change.documents.spec === "approved" && typeof change.branch === "string");
  }

  const results: ChangeResult[] = [];
  for (const change of changes) results.push(changeResult(await refreshChange(runner, logbook, change)));
  if (json) process.stdout.write(`${JSON.stringify(results)}\n`);
  else if (results.length) process.stdout.write(`${results.map(resultLine).join("\n")}\n`);
  else process.stdout.write("No approved change records a branch.\n");
  return results.some((item) => item.outcome === "skipped" || item.outcome === "error") ? 1 : 0;
}
