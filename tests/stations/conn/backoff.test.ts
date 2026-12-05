import assert from "node:assert/strict";
import test from "node:test";
import { BACKOFF_CAP_MS, backoffWait, createBackoff, formatDuration } from "../../../src/stations/conn/backoff.ts";
import { watchEvent } from "../../../src/shared/watch-events.ts";

const MINUTE = 60 * 1000;
const INTERVAL = 5 * MINUTE;

test("waits double from one poll interval and stop at 15 minutes", () => {
  assert.deepEqual(
    [1, 2, 3, 4, 5].map((attempt) => backoffWait(INTERVAL, attempt)),
    [5 * MINUTE, 10 * MINUTE, 15 * MINUTE, 15 * MINUTE, 15 * MINUTE],
  );
  assert.deepEqual(
    [1, 2, 3, 4, 5, 6].map((attempt) => backoffWait(MINUTE, attempt)),
    [1 * MINUTE, 2 * MINUTE, 4 * MINUTE, 8 * MINUTE, 15 * MINUTE, 15 * MINUTE],
  );
  assert.equal(backoffWait(MINUTE, 1000), BACKOFF_CAP_MS);
});

test("an interval above the cap waits one interval", () => {
  assert.equal(backoffWait(30 * MINUTE, 1), 30 * MINUTE);
  assert.equal(backoffWait(30 * MINUTE, 4), 30 * MINUTE);
});

test("durations read as hours, minutes, and seconds", () => {
  assert.equal(formatDuration(5 * MINUTE), "5m");
  assert.equal(formatDuration(90 * 1000), "1m30s");
  assert.equal(formatDuration(15 * MINUTE), "15m");
  assert.equal(formatDuration(60 * MINUTE), "1h");
  assert.equal(formatDuration(0), "0s");
});

test("with a fake clock, a key is retried at 1, 2, 4 … intervals, capped, without a limit", () => {
  const backoff = createBackoff(MINUTE);
  let now = Date.parse("2026-11-17T10:00:00Z");
  const lines: string[] = [];
  const waits: number[] = [];
  for (let attempt = 1; attempt <= 25; attempt += 1) {
    assert.equal(backoff.due("change:NBR-0006", new Date(now)), true, `attempt ${attempt} is due`);
    const failed = backoff.fail("change:NBR-0006", "gh pr list failed: timeout", new Date(now));
    lines.push(
      watchEvent.retrying({ change: "NBR-0006" }, failed.reason, failed.attempts, failed.waitMs, failed.nextTry).body,
    );
    const next = backoff.get("change:NBR-0006")!.nextTry.getTime();
    waits.push((next - now) / MINUTE);
    assert.equal(backoff.due("change:NBR-0006", new Date(next - 1)), false);
    now = next;
  }
  assert.deepEqual(waits.slice(0, 6), [1, 2, 4, 8, 15, 15]);
  assert.ok(waits.slice(4).every((wait) => wait === 15));
  assert.equal(lines.length, 25);
  assert.equal(lines[0], "retrying: gh pr list failed: timeout (attempt 1, next in 1m)");
  assert.equal(lines[2], "retrying: gh pr list failed: timeout (attempt 3, next in 4m)");
  assert.equal(lines[19], "retrying: gh pr list failed: timeout (attempt 20, next in 15m)");
  assert.equal(backoff.get("change:NBR-0006")!.attempts, 25);
  assert.equal(backoff.get("change:NBR-0006")!.since.toISOString(), "2026-11-17T10:00:00.000Z");

  assert.equal(backoff.succeed("change:NBR-0006"), 25);
  assert.equal(backoff.succeed("change:NBR-0006"), undefined);
  assert.equal(backoff.get("change:NBR-0006"), undefined);
});

test("keys keep their own entries, and a key without failures is due and recovers silently", () => {
  const backoff = createBackoff(INTERVAL);
  const now = new Date("2026-11-17T10:00:00Z");
  backoff.fail("host:github.com", "gh pr list failed: 502", now);
  backoff.fail("watcher", "Logbook list failed: broken", now);
  backoff.fail("watcher", "Logbook list failed: still broken", new Date(now.getTime() + INTERVAL));
  assert.equal(backoff.due("change:NBR-0007", now), true);
  assert.equal(backoff.succeed("change:NBR-0007"), undefined);
  assert.equal(backoff.get("host:github.com")!.attempts, 1);
  assert.equal(backoff.get("watcher")!.attempts, 2);
  assert.equal(backoff.get("watcher")!.reason, "Logbook list failed: still broken");
  assert.equal(backoff.succeed("host:github.com"), 1);
  assert.deepEqual(
    backoff.entries().map(([key]) => key),
    ["watcher"],
  );
});
