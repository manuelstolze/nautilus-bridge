import type { DailyLogName } from "./daily-log.ts";
import { logRecord, type LogAttributeValue, type LogRecord, type Severity } from "./log-record.ts";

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
      "delegate_untargeted",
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

export { watchEvent, formatDuration } from "./watch-event-builders.ts";
export type { StartedDetails, UsageDetails } from "./watch-event-builders.ts";
