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

// A duration as hours, minutes, and seconds, such as `5m`, `1m30s`, or `15m`.
export function formatDuration(milliseconds: number): string {
  const total = Math.max(0, Math.round(milliseconds / 1000));
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const seconds = total % 60;
  const parts = [hours ? `${hours}h` : "", minutes ? `${minutes}m` : "", seconds ? `${seconds}s` : ""].join("");
  return parts || "0s";
}

export type Backoff = {
  // Records a failure and returns its `retrying: …` text.
  fail(key: BackoffKey, reason: string, now: Date): string;
  // Clears the entry and returns the `recovered after …` text when the key
  // was failing.
  succeed(key: BackoffKey): string | undefined;
  // Whether the key may be tried again: it is not failing, or its next try
  // has come.
  due(key: BackoffKey, now: Date): boolean;
  get(key: BackoffKey): BackoffEntry | undefined;
  entries(): Array<[BackoffKey, BackoffEntry]>;
};

export function createBackoff(intervalMs: number): Backoff {
  const table = new Map<BackoffKey, BackoffEntry>();
  return {
    fail(key, reason, now) {
      const previous = table.get(key);
      const attempts = (previous?.attempts ?? 0) + 1;
      const wait = backoffWait(intervalMs, attempts);
      table.set(key, {
        reason,
        since: previous?.since ?? now,
        attempts,
        nextTry: new Date(now.getTime() + wait),
      });
      return `retrying: ${reason} (attempt ${attempts}, next in ${formatDuration(wait)})`;
    },
    succeed(key) {
      const previous = table.get(key);
      if (!previous) return undefined;
      table.delete(key);
      return `recovered after ${previous.attempts} attempt${previous.attempts === 1 ? "" : "s"}`;
    },
    due(key, now) {
      const entry = table.get(key);
      return !entry || now.getTime() >= entry.nextTry.getTime();
    },
    get: (key) => table.get(key),
    entries: () => [...table.entries()],
  };
}
