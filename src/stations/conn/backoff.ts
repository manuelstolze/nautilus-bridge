// The watcher's retry table (ADR 0021). Each failing change, host, or the
// whole watcher has its own entry, keyed `change:<id>`, `host:<host>`, or
// `watcher`. The wait after the nth failure is the poll interval times
// 2^(n−1), capped at 15 minutes, with no limit on the number of retries.

export const BACKOFF_CAP_MS = 15 * 60 * 1000;

export type BackoffKey = `change:${string}` | `host:${string}` | "watcher";

export type BackoffEntry = {
  reason: string;
  // The first failure since the last success.
  since: Date;
  attempts: number;
  nextTry: Date;
};

// The wait after the given failed attempt. An interval above the cap keeps
// the interval, so a retry never comes sooner than the next poll.
export function backoffWait(intervalMs: number, attempt: number): number {
  const cap = Math.max(BACKOFF_CAP_MS, intervalMs);
  const exponent = Math.min(Math.max(0, attempt - 1), 30);
  return Math.min(intervalMs * 2 ** exponent, cap);
}

export { formatDuration } from "../../shared/watch-events.ts";

export type Backoff = {
  // Changes the base interval and reschedules existing retries from now.
  setInterval(intervalMs: number, now: Date): void;
  // Records a failure and returns its entry and the wait until its next try.
  fail(key: BackoffKey, reason: string, now: Date): BackoffEntry & { waitMs: number };
  // Clears the entry and returns its number of failed attempts when the key
  // was failing.
  succeed(key: BackoffKey): number | undefined;
  // Whether the key may be tried again: it is not failing, or its next try
  // has come.
  due(key: BackoffKey, now: Date): boolean;
  get(key: BackoffKey): BackoffEntry | undefined;
  entries(): Array<[BackoffKey, BackoffEntry]>;
};

export function createBackoff(intervalMs: number): Backoff {
  const table = new Map<BackoffKey, BackoffEntry>();
  let currentIntervalMs = intervalMs;
  return {
    setInterval(nextIntervalMs, now) {
      currentIntervalMs = nextIntervalMs;
      for (const [key, entry] of table) {
        table.set(key, {
          ...entry,
          nextTry: new Date(now.getTime() + backoffWait(currentIntervalMs, entry.attempts)),
        });
      }
    },
    fail(key, reason, now) {
      const previous = table.get(key);
      const attempts = (previous?.attempts ?? 0) + 1;
      const wait = backoffWait(currentIntervalMs, attempts);
      const entry = {
        reason,
        since: previous?.since ?? now,
        attempts,
        nextTry: new Date(now.getTime() + wait),
      };
      table.set(key, entry);
      return { ...entry, waitMs: wait };
    },
    succeed(key) {
      const previous = table.get(key);
      if (!previous) return undefined;
      table.delete(key);
      return previous.attempts;
    },
    due(key, now) {
      const entry = table.get(key);
      return !entry || now.getTime() >= entry.nextTry.getTime();
    },
    get: (key) => table.get(key),
    entries: () => [...table.entries()],
  };
}
