import type { BridgeError } from "../../shared/errors.ts";
import type { Change, Logbook } from "../../shared/logbook.ts";
import {
  reviewEnd,
  reviewFolderExists,
  runningReviews,
  updateReviewRecord,
  type PaneState,
  type Review,
} from "../../shared/review-report.ts";
import { findMergeRequest } from "../radio/refresh.ts";
import { findChangeWorktree, newPollCache, type CleanupContext } from "./cleanup.ts";
import { watchEvent, type WatchEvent } from "../../shared/watch-events.ts";

// The watcher's review step (ADR 0022, ADR 0027): it ends the watcher reviews whose
// agents have finished, then starts a review of each new head commit of a
// held change whose merge request carries the review label. The review is
// advisory; the change owner still checks every merge request.

export const REVIEW_LABEL = "nautilus-review";

// What the watcher asks `review` to do for a held change. The helm's
// reviewForWatcher does it unless the watcher is given another function.
export type WatchReviewRequest = { changeId: string; repoPath: string; commit: string };
export type WatchReviewResult = {
  ok: boolean;
  message: string;
  error?: BridgeError;
  // The report folder, once review.json is written.
  report?: string;
  warnings?: string[];
};
export type WatchReview = (request: WatchReviewRequest, logbook: Logbook) => Promise<WatchReviewResult>;

export type ReviewContext = Omit<CleanupContext, "cache"> & {
  logbook: Logbook;
  machine: string;
  maxReviews: number;
  refreshSettings?(): void;
  updateReviewCount?(count: number): void;
  saveState?(): void;
  temporaryDirectory: string;
  review?: WatchReview;
  // The agent status of a review pane, read from Herdr.
  paneState(pane: string): PaneState;
  now(): Date;
  note(event: WatchEvent, key?: string): void;
  stopping(): boolean;
  // Whether the change is waiting for its backoff after a failure.
  due(changeId: string): boolean;
  // Whether the change's host tool passed the start check.
  reachable(change: Change): boolean;
};

const OPEN_MERGE_REQUEST = new Set(["draft", "open"]);

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function yieldToEvents(): Promise<void> {
  return new Promise((done) => setImmediate(done));
}

// Ends each running watcher review whose end condition holds: writes its end
// to review.json and logs it once. Returns the reviews that still run.
export function endReviews(context: ReviewContext): Review[] {
  const running: Review[] = [];
  for (const review of runningReviews(context.temporaryDirectory)) {
    const { change, commit } = review.record;
    const verdict = reviewEnd(review, (pane) => context.paneState(pane));
    if (verdict === undefined) {
      running.push(review);
      continue;
    }
    const written = updateReviewRecord(context.temporaryDirectory, review.folder, {
      ended: { verdict, at: context.now().toISOString() },
    });
    if (!written.ok) {
      // Without its end in review.json the review still counts as running,
      // and the end is tried again on the next poll.
      context.note(watchEvent.reviewEndFailed(change, commit, written.error), `${change} review end`);
      running.push(review);
      continue;
    }
    context.log(watchEvent.reviewEnded(change, verdict, commit));
  }
  return running;
}

// A change the watcher may review: claimed by this machine, open, with a
// recorded remote and branch on a reachable host, and an open or draft merge
// request in the Logbook. The host decides the rest.
function reviewCandidate(context: ReviewContext, change: Change): boolean {
  return (
    change.claimedBy === context.machine &&
    change.documents.spec === "approved" &&
    typeof change.remote === "string" &&
    typeof change.branch === "string" &&
    OPEN_MERGE_REQUEST.has(change.mergeRequestStatus ?? "") &&
    context.reachable(change)
  );
}

// Starts reviews in Logbook order while fewer than the saved watcher review
// limit is reached. A change is reviewed when its worktree is on this machine, its
// newest merge request is open with the review label, and its head commit has
// no report folder yet, from the watcher or from `bridge review`. A failure
// to start is logged for that change, and the next change is tried.
export async function startReviews(context: ReviewContext, changes: Change[], running: number): Promise<void> {
  if (running >= context.maxReviews) return;
  const cache = newPollCache();
  for (const change of changes) {
    if (running >= context.maxReviews) return;
    if (!reviewCandidate(context, change) || !context.due(change.id)) continue;
    await yieldToEvents();
    if (context.stopping()) return;
    const { id } = change;
    const key = `${id} review`;
    try {
      const found = findChangeWorktree({ ...context, cache }, change);
      if (!found) continue;
      const mergeRequest = findMergeRequest(context.runner, change.remote!, change.branch!, { headSha: true });
      if (!mergeRequest?.headSha || !OPEN_MERGE_REQUEST.has(mergeRequest.status)) continue;
      if (!mergeRequest.labels.includes(REVIEW_LABEL)) continue;
      const commit = mergeRequest.headSha;
      if (reviewFolderExists(context.temporaryDirectory, change.repository, id, commit)) continue;
      context.refreshSettings?.();
      if (running >= context.maxReviews) return;
      if (!context.review) throw new Error("the watcher cannot review: no review function was given");
      let result: WatchReviewResult;
      try {
        result = await context.review({ changeId: id, repoPath: found.repository, commit }, context.logbook);
      } catch (error) {
        result = { ok: false, message: errorMessage(error) };
      }
      for (const text of result.warnings ?? [])
        context.note(watchEvent.reviewWarning(id, text), `${id} review warning ${text}`);
      // A review whose report folder was written has started, even when a
      // tab failed; its end check ends it.
      if (result.report === undefined) {
        context.note(watchEvent.reviewStartFailed(id, commit, result.message), key);
        continue;
      }
      context.log(watchEvent.reviewStarted(id, commit));
      if (!result.ok) context.log(watchEvent.reviewWarning(id, result.message));
      running += 1;
      context.updateReviewCount?.(running);
      context.saveState?.();
    } catch (error) {
      context.note(watchEvent.reviewError(id, errorMessage(error)), key);
    }
  }
}

// The review step of a long-running poll: first the end of running reviews,
// then new ones.
export async function reviewStep(context: ReviewContext, changes: Change[]): Promise<void> {
  const running = endReviews(context);
  await startReviews(context, changes, running.length);
}
