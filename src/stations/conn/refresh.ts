import type { BridgeError } from "../../shared/errors.ts";
import type { Change, Logbook } from "../../shared/logbook.ts";
import type { Runner } from "../../shared/types.ts";
import {
  findMergeRequest,
  hostError,
  type FoundMergeRequest,
  type MergeRequestStatus,
  type RefreshErrorKind,
} from "../radio/refresh.ts";

export type RefreshOutcome = "recorded" | "done" | "unchanged" | "none" | "skipped" | "error";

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
  failure?: BridgeError | undefined;
};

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
    problem?: { kind: RefreshErrorKind; message: string; failure?: BridgeError | undefined },
  ): RefreshResult => ({
    change: id,
    outcome,
    previousUrl: change.mergeRequest,
    previousStatus: change.mergeRequestStatus,
    url: found?.url ?? null,
    status: found?.status ?? null,
    warnings,
    ...(problem
      ? {
          errorKind: problem.kind,
          message: problem.message,
          ...(problem.failure ? { failure: problem.failure } : {}),
        }
      : {}),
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
    return result("skipped", undefined, {
      kind: problem.kind,
      message: problem.message,
      ...(problem.failure ? { failure: problem.failure } : {}),
    });
  }
  if (!found) return result("none");

  const shouldMarkDone =
    found.status === "merged" && APPROVED_DOCUMENTS.every((name) => change.documents[name] === "approved");
  const fields: { mergeRequest?: string; mergeRequestStatus?: string } = {};
  if (change.mergeRequest !== found.url) fields.mergeRequest = found.url;
  if (change.mergeRequestStatus !== found.status) fields.mergeRequestStatus = found.status;

  let recorded = false;
  if (Object.keys(fields).length) {
    const write = await logbook.record(id, fields);
    if (!write.ok) return result("error", found, { kind: "logbook", message: write.error, failure: write.failure });
    warnings.push(...write.warnings);
    recorded = true;
  }
  if (shouldMarkDone) {
    // `logbook done` refuses a change that is already done, so read it again.
    const current = await logbook.show(id);
    warnings.push(...current.warnings);
    if (!current.ok)
      return result("error", found, { kind: "logbook", message: current.error, failure: current.failure });
    if (current.value.documents.spec === "done") return result(recorded ? "recorded" : "unchanged", found);
    const done = await logbook.done(id);
    if (!done.ok) return result("error", found, { kind: "logbook", message: done.error, failure: done.failure });
    warnings.push(...done.warnings);
    return result("done", found);
  }
  return result(recorded ? "recorded" : "unchanged", found);
}
