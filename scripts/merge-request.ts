import { join, relative, resolve } from "node:path";
import { commitSpec } from "../src/shared/frontmatter.ts";
import { parseJson, record, requireObject, successful } from "../src/shared/json.ts";
import { discoverModules, moduleCommand } from "../src/shared/modules.ts";
import { pathIsWithin, safeRelativePath } from "../src/shared/paths.ts";
import { CHANGE_ID, type Environment, type JsonRecord, type Runner } from "../src/shared/types.ts";
export type MergeRequestDependencies = { runner: Runner; environment: Environment; homeDirectory: string };
type MergeRequestStatus = "draft" | "open" | "merged" | "closed";
type Found = { url: string; status: MergeRequestStatus; createdAt: number };
type Outcome = "recorded" | "done" | "unchanged" | "none" | "skipped" | "error";
// A host that does not answer must not block the refresh of other changes.
const HOST_TIMEOUT_MS = 60_000;

type ChangeResult = {
  change: string;
  outcome: Outcome;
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
    "link and status in spec.md, and marks the change done when it is merged and the",
    "plan and task list are approved. Without a change ID, it refreshes every approved",
    "change that records a branch.",
    "",
    "Options:",
    "  --json      Print one record per change as JSON.",
    "  -h, --help  Show this help.",
  ].join("\n");
}

// Splits an https://, ssh://, or user@host:path remote into its host and
// repository path, without a trailing `.git`.
function remoteLocation(remote: string): { host: string; path: string } | undefined {
  const match = /^https:\/\/([^/@]+)\/(.+)$/.exec(remote)
    ?? /^ssh:\/\/(?:[^/@]+@)?([^/]+)\/(.+)$/.exec(remote)
    ?? /^[^/@:\s]+@([^/@:\s]+):(.+)$/.exec(remote);
  if (!match) return undefined;
  return { host: match[1].replace(/:\d+$/, "").toLowerCase(), path: match[2].replace(/^\/+/, "").replace(/\.git$/, "") };
}

function field<T>(item: JsonRecord, name: string, type: "string" | "boolean" | "number", label: string): T {
  if (typeof item[name] !== type) throw new Error(`${label} returned a merge request without ${name}`);
  return item[name] as T;
}

function createdAt(value: string, label: string): number {
  const time = Date.parse(value);
  if (Number.isNaN(time)) throw new Error(`${label} returned an invalid creation time: ${value}`);
  return time;
}

function hostList(output: string, label: string): JsonRecord[] {
  const list = parseJson(output, label);
  if (!Array.isArray(list)) throw new Error(`${label} returned no list`);
  return list.map((item) => {
    const value = record(item);
    if (!value) throw new Error(`${label} returned an invalid merge request`);
    return value;
  });
}

function githubStatus(state: string, draft: boolean): MergeRequestStatus {
  if (state === "OPEN") return draft ? "draft" : "open";
  if (state === "MERGED") return "merged";
  if (state === "CLOSED") return "closed";
  throw new Error(`gh pr list returned an unknown state: ${state}`);
}

function gitlabStatus(state: string, draft: boolean): MergeRequestStatus {
  if (state === "opened") return draft ? "draft" : "open";
  if (state === "merged") return "merged";
  if (state === "closed" || state === "locked") return "closed";
  throw new Error(`glab mr list returned an unknown state: ${state}`);
}

// GitLab names a draft `draft`; older versions only `work_in_progress`.
function gitlabDraft(item: JsonRecord, label: string): boolean {
  if (typeof item.draft === "boolean") return item.draft;
  return field<boolean>(item, "work_in_progress", "boolean", label);
}

// Lists the merge requests from a branch of the recorded repository itself,
// not from a fork, and returns the newest one.
function findMergeRequest(runner: Runner, remote: string, branch: string): Found | undefined {
  const location = remoteLocation(remote);
  if (!location) throw new Error(`the recorded remote has an unknown form: ${remote}`);
  let found: Found[];
  if (location.host === "github.com") {
    const label = "gh pr list";
    const output = successful(runner.run("gh", [
      "pr", "list", "--repo", `${location.host}/${location.path}`, "--head", branch,
      "--state", "all", "--json", "url,state,isDraft,createdAt,isCrossRepository",
    ], { timeoutMs: HOST_TIMEOUT_MS }), label);
    const own = hostList(output, label).filter((item) => !field<boolean>(item, "isCrossRepository", "boolean", label));
    found = own.map((item) => ({
      url: field<string>(item, "url", "string", label),
      status: githubStatus(field(item, "state", "string", label), field(item, "isDraft", "boolean", label)),
      createdAt: createdAt(field(item, "createdAt", "string", label), label),
    }));
  } else {
    const label = "glab mr list";
    const output = successful(runner.run("glab", [
      "mr", "list", "--repo", `https://${location.host}/${location.path}`, "--source-branch", branch,
      "--all", "--output", "json",
    ], { timeoutMs: HOST_TIMEOUT_MS }), label);
    const own = hostList(output, label).filter((item) =>
      field<number>(item, "source_project_id", "number", label) === field<number>(item, "target_project_id", "number", label));
    found = own.map((item) => ({
      url: field<string>(item, "web_url", "string", label),
      status: gitlabStatus(field(item, "state", "string", label), gitlabDraft(item, label)),
      createdAt: createdAt(field(item, "created_at", "string", label), label),
    }));
  }
  return found.reduce<Found | undefined>((newest, item) => (!newest || item.createdAt > newest.createdAt ? item : newest), undefined);
}

function documentStatus(change: JsonRecord, name: string): unknown {
  return record(record(change.documents)?.[name])?.status;
}

function refreshChange(runner: Runner, logbookPath: string, change: JsonRecord): ChangeResult {
  const id = String(change.id);
  const result = (outcome: Outcome, message?: string, found?: Found): ChangeResult => ({
    change: id,
    outcome,
    status: found?.status ?? null,
    merge_request: found?.url ?? null,
    ...(message ? { message } : {}),
  });
  const { remote, branch } = change;
  if (typeof branch !== "string" || typeof remote !== "string") {
    return result("skipped", "spec.md records no branch. Delegate the change again, or record remote and branch by hand.");
  }
  const specPath = record(record(change.documents)?.spec)?.path;
  const changesRoot = join(logbookPath, "changes");
  if (!safeRelativePath(specPath) || !pathIsWithin(changesRoot, resolve(logbookPath, specPath))) {
    return result("error", "Logbook returned an unsafe spec.md path.");
  }
  const absoluteSpec = resolve(logbookPath, specPath);
  const status = runner.run("git", ["-C", changesRoot, "status", "--porcelain", "--", relative(changesRoot, absoluteSpec)]);
  if (status.code !== 0) return result("skipped", `could not check spec.md: ${(status.stderr || status.stdout).trim()}`);
  if (status.stdout.trim()) return result("skipped", "spec.md has uncommitted edits");

  let found: Found | undefined;
  try {
    found = findMergeRequest(runner, remote, branch);
  } catch (error) {
    return result("skipped", error instanceof Error ? error.message : String(error));
  }
  if (!found) return result("none");

  const done = found.status === "merged" &&
    ["spec", "plan", "tasks"].every((name) => documentStatus(change, name) === "approved");
  const values: Record<string, string> = {};
  if (change.merge_request !== found.url) values["merge-request"] = found.url;
  if (change.merge_request_status !== found.status) values["merge-request-status"] = found.status;
  if (done) values.status = "done";
  if (Object.keys(values).length === 0) return result("unchanged", undefined, found);

  const problem = commitSpec(
    runner,
    logbookPath,
    absoluteSpec,
    values,
    done ? `✅ chore(logbook): mark ${id} done` : `🔗 chore(logbook): record ${id} merge request`,
  );
  if (problem) return result("error", problem, found);
  return result(done ? "done" : "recorded", undefined, found);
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
export function runMergeRequest(args: string[], dependencies: MergeRequestDependencies): number {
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

  const logbook = discoverModules(environment, homeDirectory).logbook;
  if (!logbook.available) return fail(`Logbook is required but was not found at ${logbook.path}.`, 1);

  let changes: JsonRecord[];
  try {
    if (changeId) {
      const output = successful(moduleCommand(runner, logbook.path, "logbook", ["show", changeId, "--json"]), "Logbook show");
      changes = [requireObject(parseJson(output, "Logbook show"), "Logbook show returned an invalid record")];
    } else {
      const output = successful(moduleCommand(runner, logbook.path, "logbook", ["list", "--json"]), "Logbook list");
      const list = parseJson(output, "Logbook list");
      if (!Array.isArray(list)) throw new Error("Logbook list returned no change list");
      changes = list
        .map(record)
        .filter((change): change is JsonRecord => Boolean(change))
        .filter((change) => documentStatus(change, "spec") === "approved" && typeof change.branch === "string");
    }
  } catch (error) {
    return fail(error instanceof Error ? error.message : String(error), 1);
  }

  const results = changes.map((change) => refreshChange(runner, logbook.path, change));
  if (json) process.stdout.write(`${JSON.stringify(results)}\n`);
  else if (results.length) process.stdout.write(`${results.map(resultLine).join("\n")}\n`);
  else process.stdout.write("No approved change records a branch.\n");
  return results.some((item) => item.outcome === "skipped" || item.outcome === "error") ? 1 : 0;
}
