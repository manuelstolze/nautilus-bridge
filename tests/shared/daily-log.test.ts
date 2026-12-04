import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { expiredLogFiles, listLogDays, logFileName, type DailyLogName } from "../../src/shared/daily-log.ts";
import { WATCHER_LOG } from "../../src/shared/watch-events.ts";

const COMMANDS_LOG: DailyLogName = { prefix: "commands" };

async function withDirectory(run: (directory: string) => Promise<void>): Promise<void> {
  const directory = await mkdtemp(join(tmpdir(), "daily-log-"));
  try {
    await run(directory);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

test("logFileName uses the UTC date on both sides of midnight", () => {
  assert.equal(logFileName(WATCHER_LOG, new Date("2026-11-17T23:59:59Z")), "watch-2026-11-17.jsonl");
  assert.equal(logFileName(WATCHER_LOG, new Date("2026-11-18T00:00:00Z")), "watch-2026-11-18.jsonl");
});

test("listLogDays returns sorted valid .jsonl days and ignores .log days and other files", async () => {
  await withDirectory(async (directory) => {
    assert.deepEqual(listLogDays(join(directory, "missing"), WATCHER_LOG), []);
    await writeFile(join(directory, "watch-2026-11-24.jsonl"), "");
    await writeFile(join(directory, "watch-2026-11-18.jsonl"), "");
    await writeFile(join(directory, "watch-2026-11-20.jsonl"), "");
    await writeFile(join(directory, "watch-2026-11-22.log"), "");
    await writeFile(join(directory, "watch-2026-02-30.jsonl"), "");
    await writeFile(join(directory, "watch-2026-1-1.jsonl"), "");
    await writeFile(join(directory, "watch.log"), "");
    await writeFile(join(directory, "notes.jsonl"), "");
    assert.deepEqual(listLogDays(directory, WATCHER_LOG), ["2026-11-18", "2026-11-20", "2026-11-24"]);
  });
});

test("expiredLogFiles keeps 14 UTC days of .jsonl and .log files and ignores other names", () => {
  const today = new Date("2026-11-20T12:00:00Z");
  const days = Array.from({ length: 20 }, (_, index) => new Date(Date.UTC(2026, 10, 20 - index)).toISOString().slice(0, 10));
  const names = [
    ...days.flatMap((date) => [`watch-${date}.jsonl`, `watch-${date}.log`]),
    "watch.log",
    "watch.lock",
    "watch-2026-1-1.jsonl",
    "watch-2026-02-30.log",
    "watch-2026-11-01.txt",
    "notes.log",
    "claims-seen.json",
  ];
  assert.deepEqual(expiredLogFiles(names, WATCHER_LOG, today), days.slice(14).flatMap((date) => [`watch-${date}.jsonl`, `watch-${date}.log`]));
});

test("a log lists and expires only its own days", async () => {
  await withDirectory(async (directory) => {
    await writeFile(join(directory, "commands-2026-11-18.jsonl"), "");
    await writeFile(join(directory, "watch-2026-11-19.jsonl"), "");
    assert.deepEqual(listLogDays(directory, COMMANDS_LOG), ["2026-11-18"]);
    assert.deepEqual(listLogDays(directory, WATCHER_LOG), ["2026-11-19"]);
  });
  const today = new Date("2026-11-20T12:00:00Z");
  const names = ["commands-2026-01-01.jsonl", "commands-2026-01-01.log", "watch-2026-01-01.jsonl", "watch-2026-01-01.log", "watch.log", "notes.txt"];
  assert.deepEqual(expiredLogFiles(names, COMMANDS_LOG, today), ["commands-2026-01-01.jsonl"]);
  assert.deepEqual(expiredLogFiles(names, WATCHER_LOG, today), ["watch-2026-01-01.jsonl", "watch-2026-01-01.log"]);
  assert.equal(logFileName(COMMANDS_LOG, new Date("2026-11-17T23:59:59Z")), "commands-2026-11-17.jsonl");
  assert.equal(logFileName(COMMANDS_LOG, new Date("2026-11-18T00:00:00Z")), "commands-2026-11-18.jsonl");
});

test("a prefix or retired extension that is not a lowercase name is refused", () => {
  const date = new Date("2026-11-20T00:00:00Z");
  for (const prefix of ["Watch", "wa.tch", "../x", ""]) {
    assert.throws(() => logFileName({ prefix }, date), RangeError, prefix);
    assert.throws(() => listLogDays("/nowhere", { prefix }), RangeError, prefix);
    assert.throws(() => expiredLogFiles([], { prefix }, date), RangeError, prefix);
  }
  assert.throws(() => expiredLogFiles([], { prefix: "watch", retiredExtensions: ["l.og"] }, date), RangeError);
});
