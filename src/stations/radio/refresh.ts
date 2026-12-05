import { bridgeError, type BridgeError } from "../../shared/errors.ts";
import { toolLoginFailure } from "../../shared/failure-class.ts";
import { parseJson, record, successful } from "../../shared/json.ts";
import { remoteLocation, toolForHost } from "../../shared/remote.ts";
import type { CommandResult, JsonRecord, Runner } from "../../shared/types.ts";

export type MergeRequestStatus = "draft" | "open" | "merged" | "closed";
// `labels` holds the merge request's label names; a missing field gives none.
export type FoundMergeRequest = {
  url: string;
  status: MergeRequestStatus;
  createdAt: number;
  labels: string[];
  headSha?: string;
  targetBranch?: string;
};
// `data` is unusable recorded input or target-branch data. Command failures
// and other malformed host output are `host` errors; the Conn reports failed
// Logbook writes as `logbook` errors.
export type RefreshErrorKind = "host" | "logbook" | "data";

// A host that does not answer must not block the refresh of other changes.
export const HOST_TIMEOUT_MS = 60_000;

// `failure` is set when the error has a typed code, such as
// `unauthenticated` for a host tool whose login is missing or was rejected.
export class RefreshError extends Error {
  readonly kind: RefreshErrorKind;
  readonly failure?: BridgeError;

  constructor(kind: RefreshErrorKind, message: string, failure?: BridgeError) {
    super(message);
    this.kind = kind;
    if (failure) this.failure = failure;
  }
}

export function hostError(error: unknown): RefreshError {
  return error instanceof RefreshError
    ? error
    : new RefreshError("host", error instanceof Error ? error.message : String(error));
}

// The output of a successful host command. A failed command whose tool needs
// a new login throws an `unauthenticated` RefreshError.
function hostOutput(tool: "gh" | "glab", result: CommandResult, label: string): string {
  try {
    return successful(result, label);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (toolLoginFailure(tool, result))
      throw new RefreshError("host", message, bridgeError("unauthenticated", message));
    throw error;
  }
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

// The label names: gh gives objects with `name`, glab gives strings. A missing
// field, or an entry of another form, counts as no label.
function labelNames(item: JsonRecord): string[] {
  if (!Array.isArray(item.labels)) return [];
  return item.labels.flatMap((label) => {
    if (typeof label === "string") return [label];
    const name = record(label)?.name;
    return typeof name === "string" ? [name] : [];
  });
}

// GitLab names a draft `draft`; older versions only `work_in_progress`.
function gitlabDraft(item: JsonRecord, label: string): boolean {
  if (typeof item.draft === "boolean") return item.draft;
  return field<boolean>(item, "work_in_progress", "boolean", label);
}

// Lists the merge requests from a branch of the recorded repository itself,
// not from a fork, and returns the newest one. With `headSha`, it also returns
// the merge request's head commit and target branch: `headRefOid` and
// `baseRefName` from gh, `sha` and `target_branch` from glab. It always
// returns the label names, from `labels` in both hosts' output.
// Throws a RefreshError: `data` for an unknown remote or invalid target branch,
// `host` for command failures and other malformed host output, with an
// `unauthenticated` failure when the host tool needs a new login.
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
      const fields = `url,state,isDraft,createdAt,isCrossRepository,labels${options.headSha ? ",headRefOid,baseRefName" : ""}`;
      const output = hostOutput(
        "gh",
        runner.run(
          "gh",
          [
            "pr",
            "list",
            "--repo",
            `${location.host}/${location.path}`,
            "--head",
            branch,
            "--state",
            "all",
            "--json",
            fields,
          ],
          { timeoutMs: HOST_TIMEOUT_MS },
        ),
        label,
      );
      const own = hostList(output, label).filter(
        (item) => !field<boolean>(item, "isCrossRepository", "boolean", label),
      );
      found = own.map((item) => ({
        url: field<string>(item, "url", "string", label),
        status: githubStatus(field(item, "state", "string", label), field(item, "isDraft", "boolean", label)),
        createdAt: createdAt(field(item, "createdAt", "string", label), label),
        labels: labelNames(item),
        ...(options.headSha
          ? {
              headSha: field<string>(item, "headRefOid", "string", label),
              targetBranch: targetBranchField(item, "baseRefName", label),
            }
          : {}),
      }));
    } else {
      const label = "glab mr list";
      const output = hostOutput(
        "glab",
        runner.run(
          "glab",
          [
            "mr",
            "list",
            "--repo",
            `https://${location.host}/${location.path}`,
            "--source-branch",
            branch,
            "--all",
            "--output",
            "json",
          ],
          { timeoutMs: HOST_TIMEOUT_MS },
        ),
        label,
      );
      const own = hostList(output, label).filter(
        (item) =>
          field<number>(item, "source_project_id", "number", label) ===
          field<number>(item, "target_project_id", "number", label),
      );
      found = own.map((item) => ({
        url: field<string>(item, "web_url", "string", label),
        status: gitlabStatus(field(item, "state", "string", label), gitlabDraft(item, label)),
        createdAt: createdAt(field(item, "created_at", "string", label), label),
        labels: labelNames(item),
        ...(options.headSha
          ? {
              headSha: field<string>(item, "sha", "string", label),
              targetBranch: targetBranchField(item, "target_branch", label),
            }
          : {}),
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
