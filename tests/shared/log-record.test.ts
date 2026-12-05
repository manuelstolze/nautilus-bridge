import assert from "node:assert/strict";
import test from "node:test";
import { logRecord, parseLogRecord, SEVERITY_NUMBERS, timestamp } from "../../src/shared/log-record.ts";

const TIME = new Date("2026-12-04T09:00:15.123Z");

test("timestamp is the UTC time to the second", () => {
  assert.equal(timestamp(TIME), "2026-12-04T09:00:15Z");
});

test("the severity numbers are those of OpenTelemetry", () => {
  assert.deepEqual(SEVERITY_NUMBERS, { INFO: 9, WARN: 13, ERROR: 17 });
});

test("logRecord builds the five fields for a catalog event name", () => {
  assert.deepEqual(logRecord("bridge.watch.started", "INFO", "watch started", { mode: "once" }, TIME), {
    Timestamp: "2026-12-04T09:00:15Z",
    SeverityText: "INFO",
    SeverityNumber: 9,
    Body: "watch started",
    Attributes: { "event.name": "bridge.watch.started", mode: "once" },
  });
});

test("logRecord builds a record for an event name outside the watcher's catalog", () => {
  const built = logRecord(
    "bridge.command.module_failed",
    "ERROR",
    "first line\n  second line\r\nthird",
    { "process.pid": 7 },
    TIME,
  );
  assert.deepEqual(Object.keys(built), ["Timestamp", "SeverityText", "SeverityNumber", "Body", "Attributes"]);
  assert.equal(built.Timestamp, "2026-12-04T09:00:15Z");
  assert.equal(built.SeverityNumber, 17);
  assert.equal(built.Body, "first line second line third");
  assert.deepEqual(built.Attributes, { "event.name": "bridge.command.module_failed", "process.pid": 7 });
  assert.deepEqual(parseLogRecord(JSON.stringify(built)), built);
});

test("parseLogRecord returns a record, or unreadable for a broken line", () => {
  const line = JSON.stringify({
    Timestamp: "2026-12-04T09:00:15Z",
    SeverityText: "INFO",
    SeverityNumber: 9,
    Body: "delegated b with harness type claude",
    Attributes: { "event.name": "bridge.watch.change.delegated", "change.id": "NBR-0117" },
  });
  assert.deepEqual(parseLogRecord(line), JSON.parse(line));
  for (const broken of [
    "",
    "2026-12-04T09:00:15Z watch started",
    '{"Timestamp":',
    "[]",
    JSON.stringify({
      Timestamp: "later",
      SeverityText: "INFO",
      SeverityNumber: 9,
      Body: "x",
      Attributes: { "event.name": "x" },
    }),
    JSON.stringify({
      Timestamp: "2026-12-04T09:00:15Z",
      SeverityText: "INFO",
      SeverityNumber: 9,
      Body: "x",
      Attributes: {},
    }),
    JSON.stringify({
      Timestamp: "2026-12-04T09:00:15Z",
      SeverityText: "INFO",
      Body: "x",
      Attributes: { "event.name": "x" },
    }),
  ]) {
    assert.equal(parseLogRecord(broken), "unreadable", broken);
  }
});
