import type { DailyLogName } from "./daily-log.ts";
import { logRecord, timestamp, type LogAttributeValue, type LogRecord, type Severity } from "./log-record.ts";

// The watcher's event catalog (ADR 0037). It is the only source of the event
// names, their severity, and their attribute keys. Each event is written to
// the daily log file as one record of the OpenTelemetry logs data model, and
// to standard output as the readable line the watcher has always printed.

// Who an event is about: a change (`change.id`), a host (`host.name`), both
// for a change skipped because its host fails, or the watcher itself.
export type SubjectKind = "change" | "host" | "change and host" | "watcher" | "any";

// One kind of event. `prefix` is the word the readable line puts before the
// body, as `warning: ` or `error: `; the body never holds it. `label` is the
// viewer's pill, and `accent` its tone for an INFO event.
export type EventSpec = {
  severity: Severity;
  subject: SubjectKind;
  attributes: readonly string[];
  label: string;
  prefix?: "warning" | "error";
  accent?: "success" | "info";
};

export const WATCH_EVENTS = {
  "bridge.watch.started": {
    severity: "INFO",
    subject: "watcher",
    label: "started",
    attributes: [
      "mode",
      "interval",
      "machine",
      "max_agents",
      "max_reviews",
      "process.pid",
      "delegation_paused",
      "backend",
      "backend_source",
    ],
  },
  "bridge.watch.stopped": { severity: "INFO", subject: "watcher", label: "stopped", attributes: [] },
  "bridge.watch.stopped.interrupted": { severity: "INFO", subject: "watcher", label: "stopped", attributes: [] },
  "bridge.watch.stopped.error": { severity: "ERROR", subject: "watcher", label: "stopped", attributes: ["reason"] },
  "bridge.watch.stop.requested": { severity: "INFO", subject: "watcher", label: "stop", attributes: ["process.pid"] },
  "bridge.watch.poll.requested": {
    severity: "INFO",
    subject: "watcher",
    label: "poll requested",
    attributes: ["process.pid"],
  },
  "bridge.watch.delegation.paused": {
    severity: "INFO",
    subject: "watcher",
    label: "delegation paused",
    accent: "info",
    attributes: [],
  },
  "bridge.watch.delegation.resumed": {
    severity: "INFO",
    subject: "watcher",
    label: "delegation resumed",
    accent: "info",
    attributes: [],
  },
  "bridge.watch.lock.takeover": {
    severity: "WARN",
    subject: "watcher",
    label: "takeover",
    attributes: ["process.pid"],
  },
  "bridge.watch.error": {
    severity: "ERROR",
    subject: "watcher",
    label: "error",
    prefix: "error",
    attributes: ["reason"],
  },

  "bridge.watch.startup.warning": {
    severity: "WARN",
    subject: "watcher",
    label: "warning",
    prefix: "warning",
    attributes: ["reason"],
  },
  "bridge.watch.tool.unavailable": {
    severity: "WARN",
    subject: "watcher",
    label: "warning",
    prefix: "warning",
    attributes: ["tool", "reason", "hosts"],
  },
  "bridge.watch.state.write_failed": {
    severity: "WARN",
    subject: "watcher",
    label: "warning",
    prefix: "warning",
    attributes: ["path", "reason"],
  },
  "bridge.watch.state.update_failed": {
    severity: "WARN",
    subject: "watcher",
    label: "warning",
    prefix: "warning",
    attributes: ["path", "reason"],
  },
  "bridge.watch.retention.warning": {
    severity: "WARN",
    subject: "watcher",
    label: "warning",
    prefix: "warning",
    attributes: ["reason"],
  },
  "bridge.watch.delegation_pause.warning": {
    severity: "WARN",
    subject: "watcher",
    label: "warning",
    prefix: "warning",
    attributes: ["reason"],
  },
  "bridge.watch.version.changed": {
    severity: "WARN",
    subject: "watcher",
    label: "warning",
    prefix: "warning",
    attributes: ["version.start", "version.current"],
  },
  "bridge.watch.version.unreadable": {
    severity: "WARN",
    subject: "watcher",
    label: "warning",
    prefix: "warning",
    attributes: ["reason"],
  },
  "bridge.watch.claims_seen.invalid": {
    severity: "WARN",
    subject: "watcher",
    label: "warning",
    prefix: "warning",
    attributes: ["path"],
  },
  "bridge.watch.settings.changed": {
    severity: "INFO",
    subject: "watcher",
    label: "settings changed",
    attributes: ["settings"],
  },

  "bridge.watch.change.merged": {
    severity: "INFO",
    subject: "change",
    label: "merged",
    accent: "success",
    attributes: ["merge_request.url"],
  },
  "bridge.watch.change.usage": {
    severity: "INFO",
    subject: "change",
    label: "usage",
    accent: "info",
    attributes: [
      "harness.type",
      "sessions",
      "usage.status",
      "gen_ai.usage.input_tokens",
      "gen_ai.usage.output_tokens",
      "gen_ai.usage.cache_read.input_tokens",
      "gen_ai.usage.cache_creation.input_tokens",
    ],
  },
  "bridge.watch.mr.status": {
    severity: "INFO",
    subject: "change",
    label: "mr",
    accent: "info",
    attributes: ["merge_request.url", "merge_request.status"],
  },
  "bridge.watch.refresh.warning": {
    severity: "WARN",
    subject: "change",
    label: "warning",
    prefix: "warning",
    attributes: ["reason"],
  },

  "bridge.watch.change.delegated": {
    severity: "INFO",
    subject: "change",
    label: "delegated",
    accent: "info",
    attributes: ["branch", "harness.type"],
  },
  "bridge.watch.change.skipped": { severity: "WARN", subject: "change", label: "skipped", attributes: ["reason"] },
  "bridge.watch.change.not_claimed": {
    severity: "WARN",
    subject: "change",
    label: "not claimed",
    attributes: ["reason"],
  },
  "bridge.watch.change.waiting": { severity: "INFO", subject: "change", label: "waiting", attributes: ["reason"] },
  "bridge.watch.change.claim_stale": { severity: "WARN", subject: "change", label: "claimed for 24 h", attributes: [] },
  "bridge.watch.change.delegation_failed": {
    severity: "ERROR",
    subject: "change",
    label: "error",
    prefix: "error",
    attributes: ["reason"],
  },
  "bridge.watch.change.space_warning": {
    severity: "WARN",
    subject: "change",
    label: "warning",
    prefix: "warning",
    attributes: ["reason"],
  },
  "bridge.watch.change.repository_trusted": {
    severity: "INFO",
    subject: "change",
    label: "trusted",
    attributes: ["path"],
  },
  "bridge.watch.change.trust_warning": {
    severity: "WARN",
    subject: "change",
    label: "warning",
    prefix: "warning",
    attributes: ["reason"],
  },
  "bridge.watch.change.branch_warning": {
    severity: "WARN",
    subject: "change",
    label: "kept local",
    attributes: ["reason"],
  },
  "bridge.watch.change.delegation_warning": {
    severity: "WARN",
    subject: "change",
    label: "warning",
    prefix: "warning",
    attributes: ["reason"],
  },
  "bridge.watch.change.error": {
    severity: "ERROR",
    subject: "change",
    label: "error",
    prefix: "error",
    attributes: ["reason"],
  },

  "bridge.watch.logbook.warning": {
    severity: "WARN",
    subject: "any",
    label: "warning",
    prefix: "warning",
    attributes: ["reason"],
  },
  "bridge.watch.retrying": {
    severity: "WARN",
    subject: "any",
    label: "retrying",
    attributes: ["reason", "attempt", "retry_after"],
  },
  "bridge.watch.recovered": {
    severity: "INFO",
    subject: "any",
    label: "recovered",
    accent: "success",
    attributes: ["attempts"],
  },
  "bridge.watch.host.skipped": {
    severity: "WARN",
    subject: "change and host",
    label: "skipped",
    attributes: ["reason"],
  },

  "bridge.watch.review.started": {
    severity: "INFO",
    subject: "change",
    label: "review started",
    accent: "info",
    attributes: ["commit"],
  },
  "bridge.watch.review.clean": {
    severity: "INFO",
    subject: "change",
    label: "review clean",
    accent: "success",
    attributes: ["commit"],
  },
  "bridge.watch.review.findings": {
    severity: "WARN",
    subject: "change",
    label: "review findings",
    attributes: ["commit"],
  },
  "bridge.watch.review.incomplete": {
    severity: "WARN",
    subject: "change",
    label: "review incomplete",
    attributes: ["commit"],
  },
  "bridge.watch.review.start_failed": {
    severity: "ERROR",
    subject: "change",
    label: "error",
    prefix: "error",
    attributes: ["commit", "reason"],
  },
  "bridge.watch.review.end_failed": {
    severity: "ERROR",
    subject: "change",
    label: "error",
    prefix: "error",
    attributes: ["commit", "reason"],
  },
  "bridge.watch.review.error": {
    severity: "ERROR",
    subject: "change",
    label: "error",
    prefix: "error",
    attributes: ["reason"],
  },
  "bridge.watch.review.warning": {
    severity: "WARN",
    subject: "change",
    label: "warning",
    prefix: "warning",
    attributes: ["reason"],
  },

  "bridge.watch.cleanup.done": {
    severity: "INFO",
    subject: "change",
    label: "cleaned up",
    accent: "success",
    attributes: ["path"],
  },
  "bridge.watch.cleanup.kept": { severity: "INFO", subject: "change", label: "kept", attributes: ["path", "reason"] },
  "bridge.watch.cleanup.kept_local": {
    severity: "WARN",
    subject: "change",
    label: "kept local",
    attributes: ["branch", "reason"],
  },
  "bridge.watch.cleanup.skipped": {
    severity: "INFO",
    subject: "watcher",
    label: "cleanup skipped",
    attributes: ["reason"],
  },
  "bridge.watch.cleanup.warning": { severity: "WARN", subject: "change", label: "kept local", attributes: ["reason"] },
} as const satisfies Record<string, EventSpec>;

export type EventName = keyof typeof WATCH_EVENTS;

export type AttributeValue = LogAttributeValue;

// One event as the watcher logs it: its name, its readable body without a
// `warning:` or `error:` prefix, and its attributes, which hold the subject.
export type WatchEvent = {
  name: EventName;
  body: string;
  attributes: Record<string, AttributeValue>;
};

// Who the event is about, as the watcher names it on standard output.
export type Subject = { change: string } | { host: string } | "watcher";

export const WATCHER_SUBJECT = "watch";

// The watcher log as a daily log; `.log` days are the plain-text files of
// Bridge 3.5 and earlier.
export const WATCHER_LOG: DailyLogName = { prefix: "watch", retiredExtensions: ["log"] };

// The record of an event at a time, with the time to the second in UTC.
export function toRecord(event: WatchEvent, time: Date): LogRecord {
  return logRecord(event.name, WATCH_EVENTS[event.name].severity, event.body, event.attributes, time);
}

// The readable line of a record, as the watcher prints it on standard output:
// `<time> <subject> <text>`, with `warning: ` or `error: ` before the body of
// an event that has the prefix. It ends with a newline.
export function toLine(record: LogRecord): string {
  const attributes = record.Attributes;
  const subject = textValue(attributes["change.id"]) ?? textValue(attributes["host.name"]) ?? WATCHER_SUBJECT;
  const spec = knownEvent(attributes["event.name"]);
  const prefix = spec && "prefix" in spec ? `${spec.prefix}: ` : "";
  return `${record.Timestamp} ${subject} ${prefix}${record.Body}\n`;
}

// The catalog entry of an event name, or undefined for an unknown name.
export function knownEvent(name: unknown): EventSpec | undefined {
  return typeof name === "string" && Object.hasOwn(WATCH_EVENTS, name) ? WATCH_EVENTS[name as EventName] : undefined;
}

// The events as `bridge describe --json` lists them. `optional_attributes`
// are subject keys an event carries only when it is about a change or host.
export function describeEvents(): Array<{
  name: string;
  severity: Severity;
  attributes: string[];
  optional_attributes: string[];
}> {
  return (Object.entries(WATCH_EVENTS) as Array<[EventName, EventSpec]>).map(([name, spec]) => ({
    name,
    severity: spec.severity,
    attributes: [...subjectKeys(spec.subject), ...spec.attributes],
    optional_attributes: spec.subject === "any" ? ["change.id", "host.name"] : [],
  }));
}

function textValue(value: AttributeValue | undefined): string | undefined {
  return typeof value === "string" ? value : undefined;
}

function subjectKeys(subject: SubjectKind): string[] {
  if (subject === "change") return ["change.id"];
  if (subject === "host") return ["host.name"];
  if (subject === "change and host") return ["change.id", "host.name"];
  return [];
}

// The constructors of every event kind, one per catalog name, so that a call
// site cannot misspell a name or leave out an attribute.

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
} & (
  | { mode: "once" }
  | { mode: "loop"; interval: number; maxAgents: number; maxReviews: number; delegationPaused: boolean }
);

export const watchEvent = {
  started(details: StartedDetails): WatchEvent {
    const backend = `, backend ${details.backendName}${details.backendFromOption ? " (from --backend)" : ""}`;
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
