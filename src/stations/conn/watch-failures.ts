import { ChartCommandError } from "../../shared/charts.ts";
import { bridgeError } from "../../shared/errors.ts";
import type { BridgeError } from "../../shared/errors.ts";
import { classifyFailure, type FailureClass } from "../../shared/failure-class.ts";
import type { ChangeSummary } from "../../shared/logbook.ts";
import type { NeedsOwner, RetriedFailure, WatcherState } from "../../shared/watcher-files.ts";
import { RefreshError } from "../radio/refresh.ts";
import type { Backoff, BackoffEntry, BackoffKey } from "./backoff.ts";
import { WatchStop } from "./cleanup.ts";
import { watchEvent, type Subject, type WatchEvent } from "../../shared/watch-events.ts";
import { errorMessage } from "./watch-support.ts";

// Failures

type Classified = { kind: FailureClass; message: string; failure: BridgeError };

// Classifies a failure by its code (ADR 0021). A fatal WatchStop always stops,
// a data problem of the radio is skipped, and an error without a code counts
// as `external` and is retried.
export function classify(error: unknown): Classified {
  const message = errorMessage(error);
  if (error instanceof WatchStop) {
    return { kind: error.fatal ? "stop" : classifyFailure(error.failure), message, failure: error.failure };
  }
  if (error instanceof RefreshError) {
    const failure = error.failure ?? bridgeError("external", message);
    return { kind: error.kind === "data" ? "skip" : classifyFailure(failure), message, failure };
  }
  if (error instanceof ChartCommandError)
    return { kind: classifyFailure(error.failure), message, failure: error.failure };
  return { kind: "retry", message, failure: bridgeError("external", message) };
}

// The failures of the watcher's polls. A failed change or host is retried on
// its own backoff while the poll goes on with the others; a host that failed
// in a poll is not called again in that poll. Without a backoff, in a once
// run, each failure is logged as an error and makes the run exit with code 4.
export type Failures = {
  beginPoll(): void;
  changeDue(changeId: string): boolean;
  // Whether the host failed in this poll or waits for its backoff; notes the
  // host's reason on the change once.
  hostBlocked(changeId: string, host: string): boolean;
  // Each throws a fatal WatchStop when the failure stops the watcher.
  changeFailed(changeId: string, error: unknown): void;
  hostFailed(changeId: string, host: string, error: unknown): void;
  changeSucceeded(changeId: string): void;
  hostSucceeded(host: string): void;
  needsOwner(changeId: string, reason: string): void;
  // Drops the marks of changes whose claim was released or that have a merge
  // request.
  pruneNeedsOwner(changes: ChangeSummary[], machine: string): void;
  failed(): boolean;
  state(): WatcherState;
};

function retried(entry: BackoffEntry): RetriedFailure {
  return {
    class: "retry",
    reason: entry.reason,
    since: entry.since.toISOString(),
    attempts: entry.attempts,
    nextTry: entry.nextTry.toISOString(),
  };
}

export function createFailures(options: {
  log(event: WatchEvent): void;
  note(event: WatchEvent, key?: string): void;
  now(): Date;
  backoff?: Backoff | undefined;
  needsOwner: Record<string, NeedsOwner>;
}): Failures {
  const { log, note, now, backoff } = options;
  const owner = new Map(Object.entries(options.needsOwner));
  let hostsFailing = new Map<string, string>();
  let anyFailure = false;
  const stopOn = (subject: string, error: unknown, failure: BridgeError): never => {
    throw new WatchStop(subject, errorMessage(error), failure, { fatal: true });
  };
  const handle = (subject: Subject, key: BackoffKey, error: unknown, changeId: string): string | undefined => {
    const failure = classify(error);
    if (failure.kind === "stop") stopOn(changeId, error, failure.failure);
    if (failure.kind === "skip") {
      note(watchEvent.changeSkipped(changeId, failure.message));
      return undefined;
    }
    anyFailure = true;
    if (!backoff) {
      log(watchEvent.changeError(changeId, failure.message));
    } else {
      const retry = backoff.fail(key, failure.message, now());
      log(watchEvent.retrying(subject, retry.reason, retry.attempts, retry.waitMs, retry.nextTry));
    }
    return failure.message;
  };
  // Asks the clock only for a failing key.
  const due = (key: BackoffKey): boolean => {
    const entry = backoff?.get(key);
    return !entry || now().getTime() >= entry.nextTry.getTime();
  };
  const recover = (subject: Subject, key: BackoffKey): void => {
    const attempts = backoff?.succeed(key);
    if (attempts) log(watchEvent.recovered(subject, attempts));
  };
  return {
    beginPoll() {
      hostsFailing = new Map();
    },
    changeDue: (changeId) => due(`change:${changeId}`),
    hostBlocked(changeId, host) {
      const reason = hostsFailing.get(host) ?? (due(`host:${host}`) ? undefined : backoff?.get(`host:${host}`)?.reason);
      if (reason === undefined) return false;
      note(watchEvent.hostSkipped(changeId, host, reason), `${changeId} host`);
      return true;
    },
    changeFailed(changeId, error) {
      handle({ change: changeId }, `change:${changeId}`, error, changeId);
    },
    hostFailed(changeId, host, error) {
      const reason = handle({ host }, `host:${host}`, error, changeId);
      if (reason !== undefined) hostsFailing.set(host, reason);
    },
    changeSucceeded: (changeId) => recover({ change: changeId }, `change:${changeId}`),
    hostSucceeded: (host) => recover({ host }, `host:${host}`),
    needsOwner(changeId, reason) {
      anyFailure = true;
      owner.set(changeId, { reason, since: now().toISOString() });
    },
    pruneNeedsOwner(changes, machine) {
      const byId = new Map(changes.map((change) => [change.id, change]));
      for (const changeId of owner.keys()) {
        const change = byId.get(changeId);
        if (!change || change.claimedBy !== machine || change.mergeRequest !== null) owner.delete(changeId);
      }
    },
    failed: () => anyFailure,
    state() {
      const state: WatcherState = {
        updatedAt: now().toISOString(),
        hosts: {},
        changes: {},
        needsOwner: Object.fromEntries(owner),
      };
      for (const [key, entry] of backoff?.entries() ?? []) {
        if (key === "watcher") state.watcher = retried(entry);
        else if (key.startsWith("host:")) state.hosts[key.slice("host:".length)] = retried(entry);
        else state.changes[key.slice("change:".length)] = retried(entry);
      }
      return state;
    },
  };
}
