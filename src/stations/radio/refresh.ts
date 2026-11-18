import { parseJson, record, successful } from "../../shared/json.ts";
import type { Change, Logbook } from "../../shared/logbook.ts";
import type { JsonRecord, Runner } from "../../shared/types.ts";

export type MergeRequestStatus = "draft" | "open" | "merged" | "closed";
export type FoundMergeRequest = { url: string; status: MergeRequestStatus; createdAt: number; headSha?: string; targetBranch?: string };
export type RefreshOutcome = "recorded" | "done" | "unchanged" | "none" | "skipped" | "error";
// `data` is unusable recorded input or target-branch data. Command failures
// and other malformed host output are `host` or `logbook` errors.
export type RefreshErrorKind = "host" | "logbook" | "data";

export type RefreshResult = {
  change: string;
  outcome: RefreshOutcome;
  previousUrl: string | null;
  previousStatus: string | null;
  url: string | null;
  status: MergeRequestStatus | null;
  warnings: string[];
  errorKind?: RefreshErrorKind;
  message?: string;
};

// A host that does not answer must not block the refresh of other changes.
export const HOST_TIMEOUT_MS = 60_000;

export class RefreshError extends Error {
  readonly kind: RefreshErrorKind;

  constructor(kind: RefreshErrorKind, message: string) {
    super(message);
    this.kind = kind;
  }
}

// Splits an https://, ssh://, or user@host:path remote into its host and
// repository path, without a trailing `.git`.
export function remoteLocation(remote: string): { host: string; path: string } | undefined {
  const match = /^https:\/\/([^/@]+)\/(.+)$/.exec(remote)
    ?? /^ssh:\/\/(?:[^/@]+@)?([^/]+)\/(.+)$/.exec(remote)
    ?? /^[^/@:\s]+@([^/@:\s]+):(.+)$/.exec(remote);
  if (!match) return undefined;
  return { host: match[1].replace(/:\d+$/, "").toLowerCase(), path: match[2].replace(/^\/+/, "").replace(/\.git$/, "") };
}

export type HostTool = "gh" | "glab";

// The tool that reaches a remote's host: gh for github.com, glab for any other
// host (ADR 0010), and undefined for a remote of unknown form.
export function hostTool(remote: string): HostTool | undefined {
  const location = remoteLocation(remote);
  return location && toolForHost(location.host);
}

function toolForHost(host: string): HostTool {
  return host === "github.com" ? "gh" : "glab";
}

function hostError(error: unknown): RefreshError {
  return error instanceof RefreshError ? error : new RefreshError("host", error instanceof Error ? error.message : String(error));
}

function field<T>(item: JsonRecord, name: string, type: "string" | "boolean" | "number", label: string): T {
  if (typeof item[name] !== type) throw new Error(`${label} returned a merge request without ${name}`);
  return item[name] as T;
}

function targetBranchField(item: JsonRecord, name: string, label: string): string {
  try {
    return field<string>(item, name, "string", label);
  } catch (error) {
    throw new RefreshError("data", error instanceof Error ? error.message : String(error));
  }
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
// not from a fork, and returns the newest one. With `headSha`, it also returns
// the merge request's head commit and target branch: `headRefOid` and
// `baseRefName` from gh, `sha` and `target_branch` from glab.
// Throws a RefreshError: `data` for an unknown remote or invalid target branch,
// `host` for command failures and other malformed host output.
export function findMergeRequest(
  runner: Runner,
  remote: string,
  branch: string,
  options: { headSha?: boolean } = {},
): FoundMergeRequest | undefined {
  const location = remoteLocation(remote);
  if (!location) throw new RefreshError("data", `the recorded remote has an unknown form: ${remote}`);
  let found: FoundMergeRequest[];
  try {
    if (toolForHost(location.host) === "gh") {
      const label = "gh pr list";
      const fields = `url,state,isDraft,createdAt,isCrossRepository${options.headSha ? ",headRefOid,baseRefName" : ""}`;
      const output = successful(runner.run("gh", [
        "pr", "list", "--repo", `${location.host}/${location.path}`, "--head", branch,
        "--state", "all", "--json", fields,
      ], { timeoutMs: HOST_TIMEOUT_MS }), label);
      const own = hostList(output, label).filter((item) => !field<boolean>(item, "isCrossRepository", "boolean", label));
      found = own.map((item) => ({
        url: field<string>(item, "url", "string", label),
        status: githubStatus(field(item, "state", "string", label), field(item, "isDraft", "boolean", label)),
        createdAt: createdAt(field(item, "createdAt", "string", label), label),
        ...(options.headSha ? {
          headSha: field<string>(item, "headRefOid", "string", label),
          targetBranch: targetBranchField(item, "baseRefName", label),
        } : {}),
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
        ...(options.headSha ? {
          headSha: field<string>(item, "sha", "string", label),
          targetBranch: targetBranchField(item, "target_branch", label),
        } : {}),
      }));
    }
  } catch (error) {
    throw hostError(error);
  }
  return found.reduce<FoundMergeRequest | undefined>(
    (newest, item) => (!newest || item.createdAt > newest.createdAt ? item : newest),
    undefined,
  );
}

const APPROVED_DOCUMENTS = ["spec", "plan", "tasks"] as const;

// Finds the change's merge request, records its link and status when they
// differ, and marks the change done when it is merged and every document is
// approved. A change that is already done, for example because another
// machine marked it, counts as unchanged.
export async function refreshChange(runner: Runner, logbook: Logbook, change: Change): Promise<RefreshResult> {
  const id = change.id;
  const warnings: string[] = [];
  const result = (
    outcome: RefreshOutcome,
    found?: FoundMergeRequest,
    problem?: { kind: RefreshErrorKind; message: string },
  ): RefreshResult => ({
    change: id,
    outcome,
    previousUrl: change.mergeRequest,
    previousStatus: change.mergeRequestStatus,
    url: found?.url ?? null,
    status: found?.status ?? null,
    warnings,
    ...(problem ? { errorKind: problem.kind, message: problem.message } : {}),
  });
  const { remote, branch } = change;
  if (typeof branch !== "string" || typeof remote !== "string") {
    return result("skipped", undefined, {
      kind: "data",
      message: "the Logbook records no branch. Delegate the change again, or record remote and branch by hand.",
    });
  }
  let found: FoundMergeRequest | undefined;
  try {
    found = findMergeRequest(runner, remote, branch);
  } catch (error) {
    const problem = hostError(error);
    return result("skipped", undefined, { kind: problem.kind, message: problem.message });
  }
  if (!found) return result("none");

  const shouldMarkDone = found.status === "merged" &&
    APPROVED_DOCUMENTS.every((name) => change.documents[name] === "approved");
  const fields: { mergeRequest?: string; mergeRequestStatus?: string } = {};
  if (change.mergeRequest !== found.url) fields.mergeRequest = found.url;
  if (change.mergeRequestStatus !== found.status) fields.mergeRequestStatus = found.status;

  let recorded = false;
  if (Object.keys(fields).length) {
    const write = await logbook.record(id, fields);
    if (!write.ok) return result("error", found, { kind: "logbook", message: write.error });
    warnings.push(...write.warnings);
    recorded = true;
  }
  if (shouldMarkDone) {
    // `logbook done` refuses a change that is already done, so read it again.
    const current = await logbook.show(id);
    if (!current.ok) return result("error", found, { kind: "logbook", message: current.error });
    if (current.value.documents.spec === "done") return result(recorded ? "recorded" : "unchanged", found);
    const done = await logbook.done(id);
    if (!done.ok) return result("error", found, { kind: "logbook", message: done.error });
    warnings.push(...done.warnings);
    return result("done", found);
  }
  return result(recorded ? "recorded" : "unchanged", found);
}
