import { readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { record } from "./json.ts";
import type { Environment } from "./types.ts";

// A daily log file; `.log` days are the plain-text files of Bridge 3.5 and
// earlier, kept only until retention deletes them.
const DAILY_LOG_PATTERN = /^watch-(\d{4}-\d{2}-\d{2})\.jsonl$/;
const EXPIRING_LOG_PATTERN = /^watch-(\d{4}-\d{2}-\d{2})\.(?:jsonl|log)$/;

export function stateDirectory(environment: Environment, homeDirectory: string): string {
  const base = environment.XDG_STATE_HOME?.trim() || join(homeDirectory, ".local", "state");
  return join(base, "nautilus-bridge");
}

export function delegationPausePath(directory: string): string {
  return join(directory, "delegation-paused");
}

export type DelegationPause =
  | { paused: false }
  | { paused: true; since: string }
  | { paused: true; warning: string };

function isIsoTime(value: string): boolean {
  const date = new Date(value);
  return Number.isFinite(date.getTime()) && date.toISOString() === value;
}

export function readDelegationPause(directory: string): DelegationPause {
  const path = delegationPausePath(directory);
  let value: string;
  try {
    value = readFileSync(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return { paused: false };
    return {
      paused: true,
      warning: `cannot read delegation pause state ${path}: ${error instanceof Error ? error.message : String(error)}`,
    };
  }
  const since = value.endsWith("\n") ? value.slice(0, -1) : value;
  if (!isIsoTime(since)) {
    return { paused: true, warning: `delegation pause state ${path} does not contain a valid ISO time` };
  }
  return { paused: true, since };
}

export function pauseDelegation(directory: string, now: Date): boolean {
  if (readDelegationPause(directory).paused) return false;
  const path = delegationPausePath(directory);
  const temporary = `${path}.${process.pid}.tmp`;
  try {
    writeFileSync(temporary, `${now.toISOString()}\n`);
    renameSync(temporary, path);
    return true;
  } catch (error) {
    try {
      rmSync(temporary, { force: true });
    } catch {
      // Preserve the write or rename error.
    }
    throw error;
  }
}

export function resumeDelegation(directory: string): boolean {
  try {
    rmSync(delegationPausePath(directory));
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw error;
  }
}

export function watcherLockPath(directory: string): string {
  return join(directory, "watch.lock");
}

// The process ID of the live watcher that holds this machine's lock, or
// undefined when the lock is missing, unreadable, holds no valid process ID,
// or names a process that is gone.
export function watcherLockOwner(directory: string, isAlive: (processId: number) => boolean): number | undefined {
  let owner: number;
  try {
    const text = readFileSync(watcherLockPath(directory), "utf8").trim();
    if (!/^\d+$/.test(text)) return undefined;
    owner = Number(text);
  } catch {
    return undefined;
  }
  return isAlive(owner) ? owner : undefined;
}

export function watcherRunning(directory: string, isAlive: (processId: number) => boolean): boolean {
  return watcherLockOwner(directory, isAlive) !== undefined;
}

// Signal 0 checks the process without touching it; EPERM means it exists but
// belongs to another user.
export function processIsAlive(processId: number): boolean {
  try {
    process.kill(processId, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

export function logFileName(date: Date): string {
  return `watch-${date.toISOString().slice(0, 10)}.jsonl`;
}

function validUtcDate(value: string): boolean {
  const date = new Date(`${value}T00:00:00Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

export function listLogDays(directory: string): string[] {
  let names: string[];
  try {
    names = readdirSync(directory);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
  return names.flatMap((name) => {
    const date = DAILY_LOG_PATTERN.exec(name)?.[1];
    return date && validUtcDate(date) ? [date] : [];
  }).sort();
}

export function expiredLogFiles(names: string[], today: Date, days = 14): string[] {
  if (!Number.isSafeInteger(days) || days < 1) throw new RangeError("days must be a whole number of at least 1");
  const cutoff = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate() - days + 1))
    .toISOString()
    .slice(0, 10);
  return names.flatMap((name) => {
    const date = EXPIRING_LOG_PATTERN.exec(name)?.[1];
    return date && validUtcDate(date) && date < cutoff ? [name] : [];
  });
}

// One line of a daily file: an event in the OpenTelemetry logs data model
// (ADR 0037).
export type LogAttributeValue = string | number | boolean | null;
export type LogRecord = {
  Timestamp: string;
  SeverityText: string;
  SeverityNumber: number;
  Body: string;
  Attributes: Record<string, LogAttributeValue> & { "event.name": string };
};

// The record of a daily-file line, or `unreadable` when the line is not a
// JSON object with the record fields.
export function parseLogRecord(line: string): LogRecord | "unreadable" {
  let value: unknown;
  try {
    value = JSON.parse(line);
  } catch {
    return "unreadable";
  }
  const item = record(value);
  const attributes = record(item?.Attributes);
  if (!item || !attributes) return "unreadable";
  if (typeof item.Timestamp !== "string" || !Number.isFinite(Date.parse(item.Timestamp))) return "unreadable";
  if (typeof item.SeverityText !== "string" || typeof item.SeverityNumber !== "number") return "unreadable";
  if (typeof item.Body !== "string" || typeof attributes["event.name"] !== "string") return "unreadable";
  return value as LogRecord;
}

// A failure the watcher retries with backoff (ADR 0021). Times are ISO 8601.
export type RetriedFailure = {
  class: "retry";
  reason: string;
  since: string;
  attempts: number;
  nextTry: string;
};

// A change whose delegation failed after its claim; the change owner resumes
// it or releases the claim.
export type NeedsOwner = { reason: string; since: string };

// The watcher's failures after its last poll: the whole-watcher failure, each
// failing host and change, and the changes that need the change owner. The
// watcher writes it; the viewer only reads it.
export type WatcherState = {
  updatedAt: string;
  watcher?: RetriedFailure;
  hosts: Record<string, RetriedFailure>;
  changes: Record<string, RetriedFailure>;
  needsOwner: Record<string, NeedsOwner>;
};

export function emptyWatcherState(updatedAt = ""): WatcherState {
  return { updatedAt, hosts: {}, changes: {}, needsOwner: {} };
}

export function watcherStatePath(directory: string): string {
  return join(directory, "watcher-state.json");
}

// Writes the state to a temporary file, then renames it, so a reader never
// sees half a file.
export function writeWatcherState(directory: string, state: WatcherState): void {
  const path = watcherStatePath(directory);
  const temporary = `${path}.tmp`;
  writeFileSync(temporary, `${JSON.stringify(state, null, 2)}\n`);
  renameSync(temporary, path);
}

function isTime(value: unknown): value is string {
  return typeof value === "string" && !Number.isNaN(Date.parse(value));
}

function retriedFailure(value: unknown): RetriedFailure | undefined {
  const item = record(value);
  if (!item || item.class !== "retry" || typeof item.reason !== "string" || !isTime(item.since) ||
    typeof item.attempts !== "number" || !Number.isSafeInteger(item.attempts) || item.attempts < 1 ||
    !isTime(item.nextTry)) return undefined;
  return { class: "retry", reason: item.reason, since: item.since, attempts: item.attempts, nextTry: item.nextTry };
}

function needsOwner(value: unknown): NeedsOwner | undefined {
  const item = record(value);
  if (!item || typeof item.reason !== "string" || !isTime(item.since)) return undefined;
  return { reason: item.reason, since: item.since };
}

function entries<T>(value: unknown, parse: (item: unknown) => T | undefined): Record<string, T> | undefined {
  const items = record(value);
  if (!items) return undefined;
  const result: Record<string, T> = {};
  for (const [key, item] of Object.entries(items)) {
    const parsed = parse(item);
    if (!parsed) return undefined;
    result[key] = parsed;
  }
  return result;
}

// Reads the state. A missing, unreadable, or invalid file means no failures.
export function readWatcherState(directory: string): WatcherState {
  let value: unknown;
  try {
    value = JSON.parse(readFileSync(watcherStatePath(directory), "utf8")) as unknown;
  } catch {
    return emptyWatcherState();
  }
  const item = record(value);
  if (!item || !isTime(item.updatedAt)) return emptyWatcherState();
  const watcher = item.watcher === undefined ? undefined : retriedFailure(item.watcher);
  const hosts = entries(item.hosts, retriedFailure);
  const changes = entries(item.changes, retriedFailure);
  const owner = entries(item.needsOwner, needsOwner);
  if ((item.watcher !== undefined && !watcher) || !hosts || !changes || !owner) return emptyWatcherState();
  return { updatedAt: item.updatedAt, ...(watcher ? { watcher } : {}), hosts, changes, needsOwner: owner };
}
