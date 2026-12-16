import { join } from "node:path";
import type { Change, Logbook } from "../../shared/logbook.ts";
import { hostTool, remoteLocation, type HostTool } from "../../shared/remote.ts";
import type { ModuleLocation, Runner } from "../../shared/types.ts";
import type { Backend } from "../helm/backend.ts";
import { runningReviews, type PaneState } from "../../shared/review-report.ts";
import { cleanUp, findChangeWorktree, newPollCache, WatchStop } from "./cleanup.ts";
import type { DelegationUsage } from "./usage.ts";
import { checkStaleClaims, delegateReady, heldChanges, type WatchDelegate } from "./queued.ts";
import { refreshChange, type RefreshResult } from "./refresh.ts";
import { reviewStep, type WatchReview } from "./reviews.ts";
import { watchEvent, type WatchEvent } from "../../shared/watch-events.ts";
import { WATCH, errorMessage, yieldToEvents } from "./watch-support.ts";
import type { Failures } from "./watch-failures.ts";

// One poll of the watcher: refresh, cleanup, delegation, and reviews.

export type PollContext = {
  runner: Runner;
  homeDirectory: string;
  readUsage(
    worktreePath: string,
    changeId: string,
    homeDirectory: string,
    harnessType: string,
  ): Promise<DelegationUsage>;
  // The watcher's backend, for cleanup and the end of reviews.
  backend: Backend;
  logbook: Logbook;
  chartsModule?: ModuleLocation | undefined;
  // Why Charts is unavailable, for the cleanup, review, and delegation notes.
  chartsUnavailableReason?: string;
  // The host tools that passed the start check.
  available: ReadonlySet<HostTool>;
  machine: string;
  maxAgents: number;
  maxReviews: number;
  delegateUntargeted: boolean;
  refreshSettings(): void;
  updateAgentCount(count: number): void;
  updateReviewCount(count: number): void;
  saveState(): void;
  delegate?: WatchDelegate;
  temporaryDirectory: string;
  review?: WatchReview;
  paneState(pane: string): PaneState;
  stateDirectory: string;
  now(): Date;
  log(event: WatchEvent): void;
  note(event: WatchEvent, key?: string): void;
  delegationPaused(): boolean;
  stopping(): boolean;
  failures: Failures;
  due(changeId: string): boolean;
  failed(changeId: string, error: unknown): void;
  succeeded(changeId: string): void;
  needsOwner(changeId: string, reason: string): void;
};

// Logs a refresh's outcome. A failed refresh goes to the failures: a host
// failure to its host, a Logbook failure to its change, and a data problem is
// noted once.
function logRefresh(context: PollContext, result: RefreshResult, host: string | undefined): void {
  const { change: id } = result;
  for (const warning of result.warnings) context.log(watchEvent.refreshWarning(id, warning));
  if (result.outcome === "skipped" || result.outcome === "error") {
    if (result.errorKind === "data") {
      context.note(watchEvent.changeSkipped(id, result.message ?? `refresh ${result.outcome}`));
      return;
    }
    const failure = new WatchStop(id, result.message ?? `refresh ${result.outcome}`, result.failure);
    if (result.errorKind === "host" && host !== undefined) {
      context.failures.hostFailed(id, host, failure);
      return;
    }
    if (host !== undefined) context.failures.hostSucceeded(host);
    context.failures.changeFailed(id, failure);
    return;
  }
  if (host !== undefined) context.failures.hostSucceeded(host);
  context.failures.changeSucceeded(id);
  switch (result.outcome) {
    case "done":
      context.log(watchEvent.changeMerged(id, String(result.url)));
      return;
    case "recorded":
      context.log(watchEvent.mergeRequestStatus(id, String(result.url), String(result.status)));
      return;
    case "none":
    case "unchanged":
      return;
  }
}

function hostOf(change: Change): string | undefined {
  return remoteLocation(change.remote ?? "")?.host;
}

// A change is unreachable when its host needs a tool that failed the start
// check. A remote of unknown form stays reachable, so its refresh notes it.
function reachable(context: PollContext, change: Change): boolean {
  const tool = hostTool(change.remote ?? "");
  return tool === undefined || context.available.has(tool);
}

// Takes the lock for a once run's cleanup; `take` returns false when cleanup
// is skipped.
export type CleanupLock = { take(): boolean; release(): void };

// The steps of a poll after the refresh. A once run turns delegation and
// reviews off, and cleanup without Herdr; it holds the lock only while it
// cleans up.
export type PollSteps = {
  delegate: boolean;
  review: boolean;
  cleanup: boolean;
  cleanupLock?: CleanupLock;
  ownClaimsOnly?: boolean;
};

function refreshesHere(change: Change, machine: string): boolean {
  return change.claimedBy === null || change.claimedBy === machine;
}

export async function poll(context: PollContext, steps: PollSteps): Promise<void> {
  const listed = await context.logbook.list();
  // Also when the list failed: the warning says why.
  for (const warning of listed.warnings)
    context.note(watchEvent.logbookWarning("watcher", warning), `${WATCH} list warning ${warning}`);
  if (!listed.ok) throw new WatchStop(WATCH, listed.error, listed.failure);
  context.updateAgentCount(heldChanges(listed.value, context.machine).length);
  context.updateReviewCount(runningReviews(context.temporaryDirectory).length);
  // Changes on the host of a missing tool are skipped without a line.
  const tracked = listed.value.filter((change) => typeof change.branch === "string" && reachable(context, change));
  const merged = tracked.filter((change) => change.documents.spec === "done" && change.mergeRequestStatus === "merged");
  // The list as this poll leaves it, for the delegation step.
  const current = new Map(listed.value.map((change) => [change.id, change]));
  const refreshable = tracked.filter(
    (item) => item.documents.spec === "approved" && (!steps.ownClaimsOnly || refreshesHere(item, context.machine)),
  );
  const { failures } = context;
  const cache = newPollCache();
  for (const change of refreshable) {
    await yieldToEvents();
    if (context.stopping()) return;
    // A change waiting for its backoff is skipped without a line.
    if (!failures.changeDue(change.id)) continue;
    const host = hostOf(change);
    if (host !== undefined && failures.hostBlocked(change.id, host)) continue;
    let result: RefreshResult;
    try {
      result = await refreshChange(context.runner, context.logbook, change);
    } catch (error) {
      failures.changeFailed(change.id, error);
      continue;
    }
    logRefresh(context, result, host);
    // A change marked done in this poll is cleaned up in the same poll.
    if (result.outcome === "done") {
      merged.push({ ...change, mergeRequestStatus: "merged" });
      current.set(change.id, {
        ...change,
        mergeRequestStatus: "merged",
        documents: { ...change.documents, spec: "done" },
      });
      if (change.claimedBy === context.machine) await logChangeUsage(context, cache, change);
    } else if (result.outcome === "recorded" && result.status) {
      current.set(change.id, {
        ...change,
        mergeRequest: result.url ?? change.mergeRequest,
        mergeRequestStatus: result.status,
      });
    }
  }
  if (steps.cleanup && merged.length > 0 && (steps.cleanupLock?.take() ?? true)) {
    try {
      for (const change of merged) {
        await yieldToEvents();
        if (context.stopping()) return;
        if (!failures.changeDue(change.id)) continue;
        const host = hostOf(change);
        if (host !== undefined && failures.hostBlocked(change.id, host)) continue;
        try {
          cleanUp({ ...context, cache }, change);
          failures.changeSucceeded(change.id);
        } catch (error) {
          if (error instanceof WatchStop && error.host !== undefined) failures.hostFailed(change.id, error.host, error);
          else failures.changeFailed(change.id, error);
        }
      }
    } finally {
      steps.cleanupLock?.release();
    }
  }
  context.updateAgentCount(heldChanges([...current.values()], context.machine).length);
  if (!steps.delegate) return;
  await yieldToEvents();
  if (context.stopping()) return;
  failures.pruneNeedsOwner([...current.values()], context.machine);
  await delegateReady(context, [...current.values()]);
  checkStaleClaims(context, [...current.values()]);
  if (!steps.review) return;
  await yieldToEvents();
  if (context.stopping()) return;
  await reviewStep(
    {
      ...context,
      get maxReviews() {
        return context.maxReviews;
      },
      refreshSettings: context.refreshSettings,
      reachable: (change) => reachable(context, change),
    },
    [...current.values()],
  );
  context.updateReviewCount(runningReviews(context.temporaryDirectory).length);
}

async function logChangeUsage(
  context: PollContext,
  cache: ReturnType<typeof newPollCache>,
  change: Change,
): Promise<void> {
  let worktreePath: string | undefined;
  try {
    worktreePath = findChangeWorktree({ ...context, cache }, change)?.worktree.path;
  } catch {
    // The fallback path lets usage collection stay independent of cleanup lookup failures.
  }
  worktreePath ??= join(
    context.homeDirectory,
    ".herdr",
    "worktrees",
    change.repository,
    change.branch?.toLowerCase().replace(/\//g, "-") ?? "unknown",
  );
  let usage: DelegationUsage;
  try {
    usage = await context.readUsage(worktreePath, change.id, context.homeDirectory, change.harnessType ?? "unknown");
  } catch (error) {
    usage = {
      harnessType: change.harnessType ?? "unknown",
      sessions: 0,
      status: "unavailable",
      inputTokens: null,
      outputTokens: null,
      cacheReadInputTokens: null,
      cacheCreationInputTokens: null,
      reason: errorMessage(error),
    };
  }
  context.log(
    watchEvent.usage(change.id, {
      harnessType: usage.harnessType,
      sessions: usage.sessions,
      status: usage.status,
      inputTokens: usage.inputTokens,
      outputTokens: usage.outputTokens,
      cacheReadInputTokens: usage.cacheReadInputTokens,
      cacheCreationInputTokens: usage.cacheCreationInputTokens,
      ...(usage.reason ? { reason: usage.reason } : {}),
    }),
  );
}
