import { timestamp } from "./log-record.ts";
import type { AttributeValue, EventName, Subject, WatchEvent } from "./watch-events.ts";

export type UsageDetails = {
  harnessType: string;
  sessions: number;
  status: "complete" | "partial" | "unavailable";
  inputTokens: number | null;
  outputTokens: number | null;
  cacheReadInputTokens: number | null;
  cacheCreationInputTokens: number | null;
  reason?: string;
};

export type StartedDetails = {
  machine: string;
  processId: number;
  backend: string;
  backendName: string;
  backendFromOption: boolean;
  delegateUntargeted: boolean;
} & (
  | { mode: "once" }
  | { mode: "loop"; interval: number; maxAgents: number; maxReviews: number; delegationPaused: boolean }
);

export const watchEvent = {
  started(details: StartedDetails): WatchEvent {
    const backend =
      (details.delegateUntargeted ? ", delegates untargeted changes" : "") +
      `, backend ${details.backendName}${details.backendFromOption ? " (from --backend)" : ""}`;
    const loop = details.mode === "loop" ? details : undefined;
    const body = loop
      ? `started, interval ${loop.interval} seconds, machine ${details.machine}, ` +
        `max agents ${loop.maxAgents}, max reviews ${loop.maxReviews}, process ID ${details.processId}` +
        (loop.delegationPaused ? ", delegation paused" : "") +
        backend
      : `started once, machine ${details.machine}, process ID ${details.processId}${backend}`;
    return event("bridge.watch.started", body, {
      mode: details.mode,
      interval: loop?.interval ?? null,
      machine: details.machine,
      max_agents: loop?.maxAgents ?? null,
      max_reviews: loop?.maxReviews ?? null,
      "process.pid": details.processId,
      delegation_paused: loop?.delegationPaused ?? false,
      backend: details.backend,
      backend_source: details.backendFromOption ? "option" : "detected",
      delegate_untargeted: details.delegateUntargeted,
    });
  },
  stopped: (): WatchEvent => event("bridge.watch.stopped", "stopped", {}),
  stoppedInterrupted: (): WatchEvent => event("bridge.watch.stopped.interrupted", "stopped before the poll ended", {}),
  stoppedError: (reason: string): WatchEvent => event("bridge.watch.stopped.error", "stopped on an error", { reason }),
  stopRequested: (processId: number): WatchEvent =>
    event("bridge.watch.stop.requested", `stop requested (pid ${processId})`, { "process.pid": processId }),
  pollRequested: (processId: number): WatchEvent =>
    event("bridge.watch.poll.requested", `poll requested (pid ${processId})`, { "process.pid": processId }),
  delegationPaused: (): WatchEvent => event("bridge.watch.delegation.paused", "delegation paused", {}),
  delegationResumed: (): WatchEvent => event("bridge.watch.delegation.resumed", "delegation resumed", {}),
  // `processId` is undefined when the old lock named no process.
  lockTakeover: (processId: number | undefined): WatchEvent =>
    event(
      "bridge.watch.lock.takeover",
      `took over the lock of process ${processId ?? "unknown"}, which no longer runs`,
      { "process.pid": processId ?? null },
    ),
  watcherError: (reason: string): WatchEvent => event("bridge.watch.error", reason, { reason }),

  startupWarning: (reason: string): WatchEvent => event("bridge.watch.startup.warning", reason, { reason }),
  settingsChanged: (
    changes: Array<{ name: string; oldValue: string | number; newValue: string | number }>,
  ): WatchEvent => {
    const text = changes.map(({ name, oldValue, newValue }) => `${name} ${oldValue} → ${newValue}`).join(", ");
    return event("bridge.watch.settings.changed", `settings changed: ${text}`, { settings: text });
  },
  toolUnavailable: (tool: string, reason: string, hosts: string, untilRestart: boolean): WatchEvent =>
    event(
      "bridge.watch.tool.unavailable",
      `${tool} is not available: ${reason}. Changes on ${hosts} are skipped${untilRestart ? " until the watcher restarts" : ""}.`,
      { tool, reason, hosts },
    ),
  stateWriteFailed: (path: string, reason: string): WatchEvent =>
    event("bridge.watch.state.write_failed", `cannot write ${path}: ${reason}`, { path, reason }),
  stateUpdateFailed: (path: string, reason: string): WatchEvent =>
    event("bridge.watch.state.update_failed", `cannot update ${path}: ${reason}`, { path, reason }),
  retentionWarning: (reason: string): WatchEvent => event("bridge.watch.retention.warning", reason, { reason }),
  delegationPauseWarning: (reason: string): WatchEvent =>
    event("bridge.watch.delegation_pause.warning", reason, { reason }),
  versionChanged: (start: string, current: string): WatchEvent =>
    event(
      "bridge.watch.version.changed",
      `the Bridge changed from ${start} to ${current} since this watcher started; restart it to use ${current}`,
      { "version.start": start, "version.current": current },
    ),
  versionUnreadable: (reason: string): WatchEvent =>
    event("bridge.watch.version.unreadable", `cannot read the Bridge version: ${reason}`, { reason }),
  claimsSeenInvalid: (path: string): WatchEvent =>
    event("bridge.watch.claims_seen.invalid", `${path} holds invalid entries; their first-seen times start again`, {
      path,
    }),

  changeMerged: (change: string, url: string): WatchEvent =>
    event("bridge.watch.change.merged", `merged ${url}, marked done`, {
      "change.id": change,
      "merge_request.url": url,
    }),
  usage: (change: string, details: UsageDetails): WatchEvent => {
    const attributes = {
      "change.id": change,
      "harness.type": details.harnessType,
      sessions: details.sessions,
      "usage.status": details.status,
      "gen_ai.usage.input_tokens": details.inputTokens,
      "gen_ai.usage.output_tokens": details.outputTokens,
      "gen_ai.usage.cache_read.input_tokens": details.cacheReadInputTokens,
      "gen_ai.usage.cache_creation.input_tokens": details.cacheCreationInputTokens,
    };
    if (details.status === "unavailable") {
      return event(
        "bridge.watch.change.usage",
        `token usage unavailable: ${details.reason ?? "no implementation sessions could be read"}`,
        attributes,
      );
    }
    const total =
      details.inputTokens! + details.outputTokens! + details.cacheReadInputTokens! + details.cacheCreationInputTokens!;
    const partial = details.status === "partial" ? ", partial" : "";
    return event(
      "bridge.watch.change.usage",
      `used ${total} tokens in ${details.sessions} sessions (${details.harnessType})${partial}`,
      attributes,
    );
  },
  mergeRequestStatus: (change: string, url: string, status: string): WatchEvent =>
    event("bridge.watch.mr.status", `${status} ${url}`, {
      "change.id": change,
      "merge_request.url": url,
      "merge_request.status": status,
    }),
  refreshWarning: (change: string, reason: string): WatchEvent =>
    event("bridge.watch.refresh.warning", reason, { "change.id": change, reason }),

  delegated: (change: string, branch: string, harnessType: string): WatchEvent =>
    event("bridge.watch.change.delegated", `delegated ${branch} with harness type ${harnessType}`, {
      "change.id": change,
      branch,
      "harness.type": harnessType,
    }),
  changeSkipped: (change: string, reason: string): WatchEvent =>
    event("bridge.watch.change.skipped", `skipped: ${reason}`, { "change.id": change, reason }),
  notClaimed: (change: string, reason: string): WatchEvent =>
    event("bridge.watch.change.not_claimed", `not claimed: ${reason}`, { "change.id": change, reason }),
  // `reason` reads `blocked by …`.
  waiting: (change: string, reason: string): WatchEvent =>
    event("bridge.watch.change.waiting", `waiting: ${reason}`, { "change.id": change, reason }),
  claimStale: (change: string): WatchEvent =>
    event("bridge.watch.change.claim_stale", "claimed for 24 h without a merge request", { "change.id": change }),
  delegationFailed: (change: string, reason: string): WatchEvent =>
    event("bridge.watch.change.delegation_failed", `delegation failed after the claim, which is kept: ${reason}`, {
      "change.id": change,
      reason,
    }),
  spaceWarning: (change: string, reason: string): WatchEvent =>
    event("bridge.watch.change.space_warning", `herdr-app may not nest this change under its repository: ${reason}`, {
      "change.id": change,
      reason,
    }),
  // The main checkout whose Claude trust a delegation recorded.
  repositoryTrusted: (change: string, path: string): WatchEvent =>
    event("bridge.watch.change.repository_trusted", `recorded Claude's trust for ${path}`, {
      "change.id": change,
      path,
    }),
  // `reason` reads `could not record Claude's trust for <path>: …`.
  trustWarning: (change: string, reason: string): WatchEvent =>
    event("bridge.watch.change.trust_warning", reason, { "change.id": change, reason }),
  // The default branch warning of a delegation, which reads `kept local …`.
  branchWarning: (change: string, text: string): WatchEvent =>
    event("bridge.watch.change.branch_warning", text, { "change.id": change, reason: text }),
  // A warning in the report of a delegation, other than the default branch one.
  delegationWarning: (change: string, reason: string): WatchEvent =>
    event("bridge.watch.change.delegation_warning", reason, { "change.id": change, reason }),
  changeError: (change: string, reason: string): WatchEvent =>
    event("bridge.watch.change.error", reason, { "change.id": change, reason }),

  // A warning of a Logbook read, about a change or, for the poll, the watcher.
  logbookWarning: (subject: Subject, reason: string): WatchEvent =>
    event("bridge.watch.logbook.warning", reason, { ...about(subject), reason }),
  retrying: (subject: Subject, reason: string, attempt: number, waitMs: number, nextTry: Date): WatchEvent =>
    event("bridge.watch.retrying", `retrying: ${reason} (attempt ${attempt}, next in ${formatDuration(waitMs)})`, {
      ...about(subject),
      reason,
      attempt,
      retry_after: timestamp(nextTry),
    }),
  recovered: (subject: Subject, attempts: number): WatchEvent =>
    event("bridge.watch.recovered", `recovered after ${attempts} attempt${attempts === 1 ? "" : "s"}`, {
      ...about(subject),
      attempts,
    }),
  hostSkipped: (change: string, host: string, reason: string): WatchEvent =>
    event("bridge.watch.host.skipped", `skipped: ${host} is failing: ${reason}`, {
      "change.id": change,
      "host.name": host,
      reason,
    }),

  reviewStarted: (change: string, commit: string): WatchEvent =>
    event("bridge.watch.review.started", `review started ${shortCommit(commit)}`, { "change.id": change, commit }),
  reviewEnded: (change: string, verdict: "clean" | "findings" | "incomplete", commit: string): WatchEvent =>
    event(`bridge.watch.review.${verdict}`, `review ${verdict} ${shortCommit(commit)}`, {
      "change.id": change,
      commit,
    }),
  reviewStartFailed: (change: string, commit: string, reason: string): WatchEvent =>
    event("bridge.watch.review.start_failed", `review of ${shortCommit(commit)} not started: ${reason}`, {
      "change.id": change,
      commit,
      reason,
    }),
  reviewEndFailed: (change: string, commit: string, reason: string): WatchEvent =>
    event("bridge.watch.review.end_failed", `cannot end the review of ${shortCommit(commit)}: ${reason}`, {
      "change.id": change,
      commit,
      reason,
    }),
  reviewError: (change: string, reason: string): WatchEvent =>
    event("bridge.watch.review.error", `review not started: ${reason}`, { "change.id": change, reason }),
  reviewWarning: (change: string, reason: string): WatchEvent =>
    event("bridge.watch.review.warning", reason, { "change.id": change, reason }),

  cleanupDone: (change: string, path: string): WatchEvent =>
    event("bridge.watch.cleanup.done", `cleaned up ${path}`, { "change.id": change, path }),
  cleanupKept: (change: string, path: string, reason: string): WatchEvent =>
    event("bridge.watch.cleanup.kept", `kept ${path}: ${reason}`, { "change.id": change, path, reason }),
  cleanupKeptLocal: (change: string, branch: string, reason: string): WatchEvent =>
    event("bridge.watch.cleanup.kept_local", `kept local ${branch}: ${reason}`, {
      "change.id": change,
      branch,
      reason,
    }),
  cleanupSkipped: (reason: string): WatchEvent =>
    event("bridge.watch.cleanup.skipped", `cleanup skipped: ${reason}`, { reason }),
  // The fast-forward warning of a cleanup, which reads `kept local …`.
  cleanupWarning: (change: string, text: string): WatchEvent =>
    event("bridge.watch.cleanup.warning", text, { "change.id": change, reason: text }),
};

function event(name: EventName, body: string, attributes: Record<string, AttributeValue>): WatchEvent {
  return { name, body, attributes };
}

function about(subject: Subject): Record<string, string> {
  if (subject === "watcher") return {};
  return "change" in subject ? { "change.id": subject.change } : { "host.name": subject.host };
}

function shortCommit(commit: string): string {
  return commit.slice(0, 7);
}

// A duration as hours, minutes, and seconds, such as `5m`, `1m30s`, or `15m`.
export function formatDuration(milliseconds: number): string {
  const total = Math.max(0, Math.round(milliseconds / 1000));
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const seconds = total % 60;
  const parts = [hours ? `${hours}h` : "", minutes ? `${minutes}m` : "", seconds ? `${seconds}s` : ""].join("");
  return parts || "0s";
}
