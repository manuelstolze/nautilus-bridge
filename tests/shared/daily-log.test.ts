import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  appendToDailyLog,
  DailyLogWriteError,
  expiredLogFiles,
  listLogDays,
  logFileName,
  openDailyLog,
  type DailyLogName,
} from "../../src/shared/daily-log.ts";
import { logRecord, type LogRecord } from "../../src/shared/log-record.ts";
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
  const days = Array.from({ length: 20 }, (_, index) =>
    new Date(Date.UTC(2026, 10, 20 - index)).toISOString().slice(0, 10),
  );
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
  assert.deepEqual(
    expiredLogFiles(names, WATCHER_LOG, today),
    days.slice(14).flatMap((date) => [`watch-${date}.jsonl`, `watch-${date}.log`]),
  );
});

test("a log lists and expires only its own days", async () => {
  await withDirectory(async (directory) => {
    await writeFile(join(directory, "commands-2026-11-18.jsonl"), "");
    await writeFile(join(directory, "watch-2026-11-19.jsonl"), "");
    assert.deepEqual(listLogDays(directory, COMMANDS_LOG), ["2026-11-18"]);
    assert.deepEqual(listLogDays(directory, WATCHER_LOG), ["2026-11-19"]);
  });
  const today = new Date("2026-11-20T12:00:00Z");
  const names = [
    "commands-2026-01-01.jsonl",
    "commands-2026-01-01.log",
    "watch-2026-01-01.jsonl",
    "watch-2026-01-01.log",
    "watch.log",
    "notes.txt",
  ];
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

function recordAt(time: string, body = "x"): LogRecord {
  return logRecord("bridge.test.event", "INFO", body, {}, new Date(time));
}

function retention(reason: string, time: Date): LogRecord {
  return logRecord("bridge.test.retention", "WARN", reason, {}, time);
}

function bodies(path: string): string[] {
  return readFileSync(path, "utf8")
    .split("\n")
    .filter(Boolean)
    .map((line) => (JSON.parse(line) as LogRecord).Body);
}

test("write shows each record before appending it to the file of its UTC day", async () => {
  await withDirectory(async (directory) => {
    const shown: Array<{ body: string; inFile: string[] }> = [];
    const day17 = join(directory, "watch-2026-11-17.jsonl");
    const day18 = join(directory, "watch-2026-11-18.jsonl");
    const log = openDailyLog({
      directory,
      name: WATCHER_LOG,
      today: new Date("2026-11-17T23:59:00Z"),
      show: (record) => shown.push({ body: record.Body, inFile: existsSync(day17) ? bodies(day17) : [] }),
      retentionRecord: retention,
    });
    log.write(recordAt("2026-11-17T23:59:59Z", "late"));
    log.write(recordAt("2026-11-18T00:00:00Z", "early"));
    assert.deepEqual(shown, [
      { body: "late", inFile: [] },
      { body: "early", inFile: ["late"] },
    ]);
    assert.deepEqual(bodies(day17), ["late"]);
    assert.deepEqual(bodies(day18), ["early"]);
  });
});

test("write deletes expired days at the first write and at the first write of a new UTC day only", async () => {
  await withDirectory(async (directory) => {
    for (const name of [
      "watch-2026-10-01.jsonl",
      "watch-2026-10-02.log",
      "commands-2026-10-01.jsonl",
      "watch-2026-11-10.jsonl",
    ]) {
      await writeFile(join(directory, name), "");
    }
    const deleted: string[] = [];
    const log = openDailyLog({
      directory,
      name: WATCHER_LOG,
      today: new Date("2026-11-17T10:00:00Z"),
      retentionRecord: retention,
      deleteFile: (path) => deleted.push(path.slice(directory.length + 1)),
    });
    log.write(recordAt("2026-11-17T10:00:00Z"));
    assert.deepEqual(deleted, ["watch-2026-10-01.jsonl", "watch-2026-10-02.log"]);
    log.write(recordAt("2026-11-17T11:00:00Z"));
    assert.equal(deleted.length, 2);
    log.write(recordAt("2026-11-18T00:00:01Z"));
    assert.equal(deleted.length, 4);
    log.write(recordAt("2026-11-18T00:00:02Z"));
    assert.equal(deleted.length, 4);
  });
});

test("write records each failed deletion after the triggering record, and a failed listing once", async () => {
  await withDirectory(async (directory) => {
    await writeFile(join(directory, "watch-2026-10-01.jsonl"), "");
    await writeFile(join(directory, "watch-2026-10-02.jsonl"), "");
    const shown: string[] = [];
    const log = openDailyLog({
      directory,
      name: WATCHER_LOG,
      today: new Date("2026-11-17T10:00:00Z"),
      show: (record) => shown.push(record.Body),
      retentionRecord: retention,
      deleteFile: (path) => {
        throw new Error(`busy ${path.slice(directory.length + 1)}`);
      },
    });
    log.write(recordAt("2026-11-17T10:00:00Z", "trigger"));
    assert.deepEqual(shown, [
      "trigger",
      "cannot delete expired log watch-2026-10-01.jsonl: busy watch-2026-10-01.jsonl",
      "cannot delete expired log watch-2026-10-02.jsonl: busy watch-2026-10-02.jsonl",
    ]);
    assert.deepEqual(bodies(join(directory, "watch-2026-11-17.jsonl")), shown);
  });
});

test("write records a failed listing once", async () => {
  await withDirectory(async (directory) => {
    const shown: string[] = [];
    const log = openDailyLog({
      directory,
      name: WATCHER_LOG,
      today: new Date("2026-11-17T10:00:00Z"),
      show: (record) => shown.push(record.Body),
      retentionRecord: retention,
    });
    chmodSync(directory, 0o300);
    try {
      log.write(recordAt("2026-11-17T10:00:00Z", "trigger"));
      log.write(recordAt("2026-11-17T10:00:01Z", "later"));
    } finally {
      chmodSync(directory, 0o700);
    }
    assert.equal(shown.length, 3);
    assert.equal(shown[0], "trigger");
    assert.match(shown[1] ?? "", /^cannot list expired logs: /);
    assert.equal(shown[2], "later");
  });
});

test("write throws cannot write the log after the record was shown", async () => {
  await withDirectory(async (directory) => {
    mkdirSync(join(directory, "watch-2026-11-17.jsonl"));
    const shown: string[] = [];
    assert.throws(
      () =>
        openDailyLog({
          directory,
          name: WATCHER_LOG,
          today: new Date("2026-11-17T10:00:00Z"),
          retentionRecord: retention,
        }),
      { message: /^cannot open the log .*watch-2026-11-17\.jsonl: / },
    );
    const log = openDailyLog({
      directory,
      name: { prefix: "other" },
      today: new Date("2026-11-17T10:00:00Z"),
      show: (record) => shown.push(record.Body),
      retentionRecord: retention,
    });
    mkdirSync(join(directory, "other-2026-11-18.jsonl"));
    assert.throws(
      () => log.write(recordAt("2026-11-18T00:00:00Z", "last words")),
      (error: unknown) =>
        error instanceof DailyLogWriteError &&
        error.path === join(directory, "other-2026-11-18.jsonl") &&
        error.message.startsWith(`cannot write the log ${error.path}: `),
    );
    assert.deepEqual(shown, ["last words"]);
  });
});

test("appendToDailyLog writes one line, deletes nothing, and returns a failure as a warning", async () => {
  await withDirectory(async (directory) => {
    await writeFile(join(directory, "watch-2026-10-01.jsonl"), "");
    assert.equal(appendToDailyLog(directory, WATCHER_LOG, recordAt("2026-11-17T10:00:00Z", "one")), undefined);
    assert.deepEqual(bodies(join(directory, "watch-2026-11-17.jsonl")), ["one"]);
    assert.equal(existsSync(join(directory, "watch-2026-10-01.jsonl")), true);
    mkdirSync(join(directory, "watch-2026-11-18.jsonl"));
    const warning = appendToDailyLog(directory, WATCHER_LOG, recordAt("2026-11-18T10:00:00Z"));
    assert.match(
      warning ?? "",
      new RegExp(
        `^cannot write the log ${join(directory, "watch-2026-11-18.jsonl").replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}: `,
      ),
    );
  });
});

test("openDailyLog creates a missing directory and the day's file, and refuses an unopenable one", async () => {
  await withDirectory(async (directory) => {
    const state = join(directory, "a", "b");
    openDailyLog({
      directory: state,
      name: WATCHER_LOG,
      today: new Date("2026-11-17T10:00:00Z"),
      retentionRecord: retention,
    });
    assert.equal(readFileSync(join(state, "watch-2026-11-17.jsonl"), "utf8"), "");
    await writeFile(join(directory, "file"), "");
    assert.throws(
      () =>
        openDailyLog({
          directory: join(directory, "file"),
          name: WATCHER_LOG,
          today: new Date("2026-11-17T10:00:00Z"),
          retentionRecord: retention,
        }),
      { message: /^cannot open the log .*watch-2026-11-17\.jsonl: / },
    );
  });
});
