import assert from "node:assert/strict";
import test from "node:test";
import {
  describeEvents,
  toLine,
  toRecord,
  WATCH_EVENTS,
  watchEvent,
  type EventName,
  type WatchEvent,
} from "../../src/shared/watch-events.ts";
import { SEVERITY_NUMBERS } from "../../src/shared/log-record.ts";

const TIME = new Date("2026-12-04T09:00:15.123Z");
const SHA = "0123456789abcdef0123456789abcdef01234567";

// One sample of every event kind the watcher can write, with the readable
// text the watcher printed for it before the catalog.
const SAMPLES: Array<{ event: WatchEvent; line: string }> = [
  {
    event: watchEvent.started({
      mode: "loop",
      interval: 300,
      maxAgents: 3,
      maxReviews: 1,
      delegationPaused: true,
      machine: "wsl",
      processId: 42,
      backend: "hc",
      backendName: "herdr-core",
      backendFromOption: true,
      delegateUntargeted: true,
    }),
    line: "watch started, interval 300 seconds, machine wsl, max agents 3, max reviews 1, process ID 42, delegation paused, delegates untargeted changes, backend herdr-core (from --backend)",
  },
  {
    event: watchEvent.started({
      mode: "once",
      machine: "wsl",
      processId: 42,
      backend: "herdr",
      backendName: "Herdr TUI",
      backendFromOption: false,
      delegateUntargeted: false,
    }),
    line: "watch started once, machine wsl, process ID 42, backend Herdr TUI",
  },
  { event: watchEvent.stopped(), line: "watch stopped" },
  { event: watchEvent.stoppedInterrupted(), line: "watch stopped before the poll ended" },
  { event: watchEvent.stoppedError("boom"), line: "watch stopped on an error" },
  { event: watchEvent.stopRequested(42), line: "watch stop requested (pid 42)" },
  { event: watchEvent.pollRequested(42), line: "watch poll requested (pid 42)" },
  { event: watchEvent.delegationPaused(), line: "watch delegation paused" },
  { event: watchEvent.delegationResumed(), line: "watch delegation resumed" },
  { event: watchEvent.lockTakeover(7), line: "watch took over the lock of process 7, which no longer runs" },
  {
    event: watchEvent.lockTakeover(undefined),
    line: "watch took over the lock of process unknown, which no longer runs",
  },
  { event: watchEvent.watcherError("logbook list failed"), line: "watch error: logbook list failed" },
  {
    event: watchEvent.startupWarning("Charts was skipped because x."),
    line: "watch warning: Charts was skipped because x.",
  },
  {
    event: watchEvent.settingsChanged([{ name: "max_agents", oldValue: 3, newValue: 1 }]),
    line: "watch settings changed: max_agents 3 → 1",
  },
  {
    event: watchEvent.toolUnavailable("glab", "not logged in", "hosts other than github.com", true),
    line: "watch warning: glab is not available: not logged in. Changes on hosts other than github.com are skipped until the watcher restarts.",
  },
  {
    event: watchEvent.stateWriteFailed("/s/watcher-state.json", "EACCES"),
    line: "watch warning: cannot write /s/watcher-state.json: EACCES",
  },
  {
    event: watchEvent.stateUpdateFailed("/s/watcher-state.json", "EACCES"),
    line: "watch warning: cannot update /s/watcher-state.json: EACCES",
  },
  {
    event: watchEvent.retentionWarning("cannot list expired logs: EIO"),
    line: "watch warning: cannot list expired logs: EIO",
  },
  { event: watchEvent.delegationPauseWarning("pause file is invalid"), line: "watch warning: pause file is invalid" },
  {
    event: watchEvent.versionChanged("3.5.0", "3.6.0"),
    line: "watch warning: the Bridge changed from 3.5.0 to 3.6.0 since this watcher started; restart it to use 3.6.0",
  },
  {
    event: watchEvent.versionUnreadable("no package.json"),
    line: "watch warning: cannot read the Bridge version: no package.json",
  },
  {
    event: watchEvent.claimsSeenInvalid("/s/claims-seen.json"),
    line: "watch warning: /s/claims-seen.json holds invalid entries; their first-seen times start again",
  },
  {
    event: watchEvent.changeMerged("NBR-0001", "https://x/pull/1"),
    line: "NBR-0001 merged https://x/pull/1, marked done",
  },
  {
    event: watchEvent.usage("NBR-0001", {
      harnessType: "claude",
      sessions: 2,
      status: "complete",
      inputTokens: 10,
      outputTokens: 20,
      cacheReadInputTokens: 30,
      cacheCreationInputTokens: 40,
    }),
    line: "NBR-0001 used 100 tokens in 2 sessions (claude)",
  },
  {
    event: watchEvent.mergeRequestStatus("NBR-0001", "https://x/pull/1", "draft"),
    line: "NBR-0001 draft https://x/pull/1",
  },
  { event: watchEvent.refreshWarning("NBR-0001", "logbook warned"), line: "NBR-0001 warning: logbook warned" },
  {
    event: watchEvent.delegated("NBR-0001", "feat/NBR-0001_x", "claude"),
    line: "NBR-0001 delegated feat/NBR-0001_x with harness type claude",
  },
  { event: watchEvent.changeSkipped("NBR-0001", "queued for macbook"), line: "NBR-0001 skipped: queued for macbook" },
  { event: watchEvent.notClaimed("NBR-0001", "claim held"), line: "NBR-0001 not claimed: claim held" },
  {
    event: watchEvent.waiting("NBR-0001", "blocked by NBR-0002 (approved)"),
    line: "NBR-0001 waiting: blocked by NBR-0002 (approved)",
  },
  { event: watchEvent.claimStale("NBR-0001"), line: "NBR-0001 claimed for 24 h without a merge request" },
  {
    event: watchEvent.delegationFailed("NBR-0001", "pane failed. Resume with x."),
    line: "NBR-0001 error: delegation failed after the claim, which is kept: pane failed. Resume with x.",
  },
  {
    event: watchEvent.spaceWarning("NBR-0001", "hc failed"),
    line: "NBR-0001 warning: herdr-app may not nest this change under its repository: hc failed",
  },
  {
    event: watchEvent.repositoryTrusted("NBR-0001", "/work/repository"),
    line: "NBR-0001 recorded Claude's trust for /work/repository",
  },
  {
    event: watchEvent.trustWarning("NBR-0001", "could not record Claude's trust for /work/repository: EACCES"),
    line: "NBR-0001 warning: could not record Claude's trust for /work/repository: EACCES",
  },
  {
    event: watchEvent.branchWarning("NBR-0001", "kept local main: no origin"),
    line: "NBR-0001 kept local main: no origin",
  },
  { event: watchEvent.changeError("NBR-0001", "gh failed"), line: "NBR-0001 error: gh failed" },
  {
    event: watchEvent.retrying({ host: "github.com" }, "gh timed out", 2, 600_000, new Date("2026-12-04T09:10:15Z")),
    line: "github.com retrying: gh timed out (attempt 2, next in 10m)",
  },
  { event: watchEvent.recovered({ change: "NBR-0001" }, 1), line: "NBR-0001 recovered after 1 attempt" },
  { event: watchEvent.recovered("watcher", 3), line: "watch recovered after 3 attempts" },
  {
    event: watchEvent.hostSkipped("NBR-0001", "github.com", "gh timed out"),
    line: "NBR-0001 skipped: github.com is failing: gh timed out",
  },
  { event: watchEvent.reviewStarted("NBR-0001", SHA), line: "NBR-0001 review started 0123456" },
  { event: watchEvent.reviewEnded("NBR-0001", "clean", SHA), line: "NBR-0001 review clean 0123456" },
  { event: watchEvent.reviewEnded("NBR-0001", "findings", SHA), line: "NBR-0001 review findings 0123456" },
  { event: watchEvent.reviewEnded("NBR-0001", "incomplete", SHA), line: "NBR-0001 review incomplete 0123456" },
  {
    event: watchEvent.reviewStartFailed("NBR-0001", SHA, "no pane"),
    line: "NBR-0001 error: review of 0123456 not started: no pane",
  },
  {
    event: watchEvent.reviewEndFailed("NBR-0001", SHA, "EACCES"),
    line: "NBR-0001 error: cannot end the review of 0123456: EACCES",
  },
  { event: watchEvent.reviewError("NBR-0001", "gh failed"), line: "NBR-0001 error: review not started: gh failed" },
  { event: watchEvent.reviewWarning("NBR-0001", "a tab failed"), line: "NBR-0001 warning: a tab failed" },
  { event: watchEvent.delegationWarning("NBR-0001", "Charts says X"), line: "NBR-0001 warning: Charts says X" },
  { event: watchEvent.logbookWarning({ change: "NBR-0001" }, "sync failed"), line: "NBR-0001 warning: sync failed" },
  { event: watchEvent.logbookWarning("watcher", "list slow"), line: "watch warning: list slow" },
  { event: watchEvent.cleanupDone("NBR-0001", "/w/x"), line: "NBR-0001 cleaned up /w/x" },
  {
    event: watchEvent.cleanupKept("NBR-0001", "/w/x", "uncommitted changes"),
    line: "NBR-0001 kept /w/x: uncommitted changes",
  },
  { event: watchEvent.cleanupKeptLocal("NBR-0001", "main", "no fetch"), line: "NBR-0001 kept local main: no fetch" },
  { event: watchEvent.cleanupSkipped("hc does not answer"), line: "watch cleanup skipped: hc does not answer" },
  { event: watchEvent.cleanupWarning("NBR-0001", "kept local main: dirty"), line: "NBR-0001 kept local main: dirty" },
];

const SEVERITIES: Record<EventName, "INFO" | "WARN" | "ERROR"> = {
  "bridge.watch.started": "INFO",
  "bridge.watch.stopped": "INFO",
  "bridge.watch.stopped.interrupted": "INFO",
  "bridge.watch.stopped.error": "ERROR",
  "bridge.watch.stop.requested": "INFO",
  "bridge.watch.poll.requested": "INFO",
  "bridge.watch.delegation.paused": "INFO",
  "bridge.watch.delegation.resumed": "INFO",
  "bridge.watch.lock.takeover": "WARN",
  "bridge.watch.error": "ERROR",
  "bridge.watch.startup.warning": "WARN",
  "bridge.watch.tool.unavailable": "WARN",
  "bridge.watch.state.write_failed": "WARN",
  "bridge.watch.state.update_failed": "WARN",
  "bridge.watch.retention.warning": "WARN",
  "bridge.watch.delegation_pause.warning": "WARN",
  "bridge.watch.version.changed": "WARN",
  "bridge.watch.version.unreadable": "WARN",
  "bridge.watch.claims_seen.invalid": "WARN",
  "bridge.watch.settings.changed": "INFO",
  "bridge.watch.change.merged": "INFO",
  "bridge.watch.change.usage": "INFO",
  "bridge.watch.mr.status": "INFO",
  "bridge.watch.refresh.warning": "WARN",
  "bridge.watch.change.delegated": "INFO",
  "bridge.watch.change.skipped": "WARN",
  "bridge.watch.change.not_claimed": "WARN",
  "bridge.watch.change.waiting": "INFO",
  "bridge.watch.change.claim_stale": "WARN",
  "bridge.watch.change.delegation_failed": "ERROR",
  "bridge.watch.change.space_warning": "WARN",
  "bridge.watch.change.repository_trusted": "INFO",
  "bridge.watch.change.trust_warning": "WARN",
  "bridge.watch.change.branch_warning": "WARN",
  "bridge.watch.change.delegation_warning": "WARN",
  "bridge.watch.change.error": "ERROR",
  "bridge.watch.logbook.warning": "WARN",
  "bridge.watch.retrying": "WARN",
  "bridge.watch.recovered": "INFO",
  "bridge.watch.host.skipped": "WARN",
  "bridge.watch.review.started": "INFO",
  "bridge.watch.review.clean": "INFO",
  "bridge.watch.review.findings": "WARN",
  "bridge.watch.review.incomplete": "WARN",
  "bridge.watch.review.start_failed": "ERROR",
  "bridge.watch.review.end_failed": "ERROR",
  "bridge.watch.review.error": "ERROR",
  "bridge.watch.review.warning": "WARN",
  "bridge.watch.cleanup.done": "INFO",
  "bridge.watch.cleanup.kept": "INFO",
  "bridge.watch.cleanup.kept_local": "WARN",
  "bridge.watch.cleanup.skipped": "INFO",
  "bridge.watch.cleanup.warning": "WARN",
};

test("every catalog name has a sample, starts with bridge.watch., and is listed once", () => {
  const names = Object.keys(WATCH_EVENTS);
  assert.equal(new Set(names).size, names.length);
  for (const name of names) assert.match(name, /^bridge\.watch\.[a-z_.]+$/);
  assert.deepEqual(new Set(SAMPLES.map(({ event }) => event.name)), new Set(names));
});

test("severity text and number are fixed per name: INFO 9, WARN 13, ERROR 17", () => {
  assert.deepEqual(SEVERITY_NUMBERS, { INFO: 9, WARN: 13, ERROR: 17 });
  assert.deepEqual(Object.keys(SEVERITIES).sort(), Object.keys(WATCH_EVENTS).sort());
  for (const { event } of SAMPLES) {
    const record = toRecord(event, TIME);
    assert.equal(record.SeverityText, SEVERITIES[event.name], event.name);
    assert.equal(record.SeverityNumber, SEVERITY_NUMBERS[SEVERITIES[event.name]], event.name);
  }
});

test("a warning or error is stored without its prefix, and the readable line puts it back", () => {
  for (const { event, line } of SAMPLES) {
    const record = toRecord(event, TIME);
    assert.doesNotMatch(record.Body, /^(warning|error): /, event.name);
    assert.equal(toLine(record), `2026-12-04T09:00:15Z ${line}\n`, event.name);
  }
  const warning = toRecord(watchEvent.startupWarning("x"), TIME);
  assert.deepEqual([warning.SeverityText, warning.SeverityNumber, warning.Body], ["WARN", 13, "x"]);
  const error = toRecord(watchEvent.changeError("NBR-0001", "x"), TIME);
  assert.deepEqual([error.SeverityText, error.SeverityNumber, error.Body], ["ERROR", 17, "x"]);
  const stopped = toRecord(watchEvent.stoppedError("x"), TIME);
  assert.deepEqual([stopped.SeverityText, stopped.SeverityNumber], ["ERROR", 17]);
  const delegated = toRecord(watchEvent.delegated("NBR-0001", "b", "claude"), TIME);
  assert.deepEqual([delegated.SeverityText, delegated.SeverityNumber], ["INFO", 9]);
});

test("a record follows the OpenTelemetry logs data model with the event name and subject in Attributes", () => {
  const record = toRecord(watchEvent.delegated("NBR-0117", "feat/NBR-0117_viewer-filter", "claude"), TIME);
  assert.deepEqual(record, {
    Timestamp: "2026-12-04T09:00:15Z",
    SeverityText: "INFO",
    SeverityNumber: 9,
    Body: "delegated feat/NBR-0117_viewer-filter with harness type claude",
    Attributes: {
      "event.name": "bridge.watch.change.delegated",
      "change.id": "NBR-0117",
      branch: "feat/NBR-0117_viewer-filter",
      "harness.type": "claude",
    },
  });
  assert.equal(toRecord(watchEvent.changeError("NBR-0001", "a\n  b"), TIME).Body, "a b");
});

test("every event carries change.id, host.name, or no subject key, and exactly the described keys", () => {
  const described = new Map(describeEvents().map((entry) => [entry.name, entry]));
  for (const { event } of SAMPLES) {
    const { Attributes } = toRecord(event, TIME);
    const entry = described.get(event.name)!;
    const keys = Object.keys(Attributes).filter((key) => key !== "event.name");
    const subjectKeys = keys.filter((key) => key === "change.id" || key === "host.name");
    const spec = WATCH_EVENTS[event.name];
    if (spec.subject === "watcher") assert.deepEqual(subjectKeys, [], event.name);
    if (spec.subject === "change") assert.deepEqual(subjectKeys, ["change.id"], event.name);
    if (spec.subject === "change and host") assert.deepEqual(subjectKeys, ["change.id", "host.name"], event.name);
    if (spec.subject === "any") assert.ok(subjectKeys.length <= 1, event.name);
    assert.deepEqual(
      keys.filter((key) => !entry.optional_attributes.includes(key)).sort(),
      [...entry.attributes].sort(),
      event.name,
    );
  }
});

test("an unknown event name reads without a prefix and with the watcher as subject", () => {
  assert.equal(
    toLine({
      Timestamp: "2026-12-04T09:00:15Z",
      SeverityText: "WARN",
      SeverityNumber: 13,
      Body: "x",
      Attributes: { "event.name": "other" },
    }),
    "2026-12-04T09:00:15Z watch x\n",
  );
});

test("usage reports unavailable reasons and describes every token attribute", () => {
  const described = new Map(describeEvents().map((entry) => [entry.name, entry]));
  assert.deepEqual(described.get("bridge.watch.change.usage"), {
    name: "bridge.watch.change.usage",
    severity: "INFO",
    attributes: [
      "change.id",
      "harness.type",
      "sessions",
      "usage.status",
      "gen_ai.usage.input_tokens",
      "gen_ai.usage.output_tokens",
      "gen_ai.usage.cache_read.input_tokens",
      "gen_ai.usage.cache_creation.input_tokens",
    ],
    optional_attributes: [],
  });
  const unavailable = watchEvent.usage("NBR-0001", {
    harnessType: "pi",
    sessions: 0,
    status: "unavailable",
    inputTokens: null,
    outputTokens: null,
    cacheReadInputTokens: null,
    cacheCreationInputTokens: null,
    reason: "session folder is missing",
  });
  assert.equal(unavailable.body, "token usage unavailable: session folder is missing");
  assert.equal(unavailable.attributes["usage.status"], "unavailable");
  assert.equal(unavailable.attributes["gen_ai.usage.input_tokens"], null);
});

test("the new warning events are listed with severity WARN and a reason", () => {
  const described = new Map(describeEvents().map((entry) => [entry.name, entry]));
  for (const name of ["bridge.watch.change.delegation_warning", "bridge.watch.logbook.warning"]) {
    assert.equal(described.get(name)?.severity, "WARN", name);
    assert.ok(described.get(name)?.attributes.includes("reason"), name);
  }
});

// Every event of Bridge 3.6.0 as "severity|attributes" in `bridge describe --json`.
const EVENTS_3_6_0: Record<string, string> = {
  "bridge.watch.started":
    "INFO|mode,interval,machine,max_agents,max_reviews,process.pid,delegation_paused,backend,backend_source,delegate_untargeted",
  "bridge.watch.stopped": "INFO|",
  "bridge.watch.stopped.interrupted": "INFO|",
  "bridge.watch.stopped.error": "ERROR|reason",
  "bridge.watch.stop.requested": "INFO|process.pid",
  "bridge.watch.delegation.paused": "INFO|",
  "bridge.watch.delegation.resumed": "INFO|",
  "bridge.watch.lock.takeover": "WARN|process.pid",
  "bridge.watch.error": "ERROR|reason",
  "bridge.watch.startup.warning": "WARN|reason",
  "bridge.watch.tool.unavailable": "WARN|tool,reason,hosts",
  "bridge.watch.state.write_failed": "WARN|path,reason",
  "bridge.watch.state.update_failed": "WARN|path,reason",
  "bridge.watch.retention.warning": "WARN|reason",
  "bridge.watch.delegation_pause.warning": "WARN|reason",
  "bridge.watch.version.changed": "WARN|version.start,version.current",
  "bridge.watch.version.unreadable": "WARN|reason",
  "bridge.watch.claims_seen.invalid": "WARN|path",
  "bridge.watch.change.merged": "INFO|change.id,merge_request.url",
  "bridge.watch.mr.status": "INFO|change.id,merge_request.url,merge_request.status",
  "bridge.watch.refresh.warning": "WARN|change.id,reason",
  "bridge.watch.change.delegated": "INFO|change.id,branch,harness.type",
  "bridge.watch.change.skipped": "WARN|change.id,reason",
  "bridge.watch.change.not_claimed": "WARN|change.id,reason",
  "bridge.watch.change.waiting": "INFO|change.id,reason",
  "bridge.watch.change.claim_stale": "WARN|change.id",
  "bridge.watch.change.delegation_failed": "ERROR|change.id,reason",
  "bridge.watch.change.space_warning": "WARN|change.id,reason",
  "bridge.watch.change.repository_trusted": "INFO|change.id,path",
  "bridge.watch.change.trust_warning": "WARN|change.id,reason",
  "bridge.watch.change.branch_warning": "WARN|change.id,reason",
  "bridge.watch.change.error": "ERROR|change.id,reason",
  "bridge.watch.retrying": "WARN|reason,attempt,retry_after",
  "bridge.watch.recovered": "INFO|attempts",
  "bridge.watch.host.skipped": "WARN|change.id,host.name,reason",
  "bridge.watch.review.started": "INFO|change.id,commit",
  "bridge.watch.review.clean": "INFO|change.id,commit",
  "bridge.watch.review.findings": "WARN|change.id,commit",
  "bridge.watch.review.incomplete": "WARN|change.id,commit",
  "bridge.watch.review.start_failed": "ERROR|change.id,commit,reason",
  "bridge.watch.review.end_failed": "ERROR|change.id,commit,reason",
  "bridge.watch.review.error": "ERROR|change.id,reason",
  "bridge.watch.review.warning": "WARN|change.id,reason",
  "bridge.watch.cleanup.done": "INFO|change.id,path",
  "bridge.watch.cleanup.kept": "INFO|change.id,path,reason",
  "bridge.watch.cleanup.kept_local": "WARN|change.id,branch,reason",
  "bridge.watch.cleanup.skipped": "INFO|reason",
  "bridge.watch.cleanup.warning": "WARN|change.id,reason",
};

test("every event of Bridge 3.6.0 is still listed with the same severity and attributes", () => {
  const described = new Map(describeEvents().map((entry) => [entry.name, entry]));
  for (const [name, expected] of Object.entries(EVENTS_3_6_0)) {
    const entry = described.get(name);
    assert.ok(entry, name);
    assert.equal(`${entry.severity}|${entry.attributes.join(",")}`, expected, name);
  }
});
