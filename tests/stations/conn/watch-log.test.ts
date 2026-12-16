import assert from "node:assert/strict";
import { appendFileSync, mkdirSync, writeFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import type { CommandResult, Runner } from "../../../src/shared/types.ts";
import { runWatch, type WatchDependencies } from "../../../src/stations/conn/watch.ts";
import { toRecord, watchEvent, type WatchEvent } from "../../../src/shared/watch-events.ts";

// A runner that fails the test: --log calls no tool.
const NO_TOOLS: Runner = {
  run(command: string, args: string[]): CommandResult {
    throw new Error(`--log must not run ${command} ${args.join(" ")}`);
  },
};

type Run = { code: number; stdout: string; stderr: string };

async function withState(run: (state: string) => Promise<void>): Promise<void> {
  const root = await mkdtemp(join(tmpdir(), "bridge-watch-log-"));
  try {
    await run(join(root, "state", "nautilus-bridge"));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

function record(event: WatchEvent, time: string): string {
  return JSON.stringify(toRecord(event, new Date(time)));
}

function writeDay(state: string, day: string, lines: string[]): void {
  mkdirSync(state, { recursive: true });
  writeFileSync(join(state, `watch-${day}.jsonl`), lines.map((line) => `${line}\n`).join(""));
}

async function logRun(state: string, args: string[], extra: Partial<WatchDependencies> = {}): Promise<Run> {
  let stdout = "";
  let stderr = "";
  const code = await runWatch(args, {
    runner: NO_TOOLS,
    environment: {},
    homeDirectory: "/nowhere",
    stateDirectory: state,
    now: () => new Date("2026-12-04T10:00:00.000Z"),
    stdout: (text) => {
      stdout += text;
    },
    stderr: (text) => {
      stderr += text;
    },
    ...extra,
  });
  return { code, stdout, stderr };
}

const STARTED = watchEvent.started({
  mode: "loop",
  interval: 300,
  maxAgents: 3,
  maxReviews: 1,
  delegationPaused: false,
  machine: "wsl",
  processId: 42,
  backend: "hc",
  backendName: "herdr-core",
  backendFromOption: false,
  delegateUntargeted: false,
});
const DELEGATED = watchEvent.delegated("NBR-0117", "feat/NBR-0117_viewer-filter", "claude");
const WARNING = watchEvent.versionChanged("3.5.0", "3.6.0");

test("--log prints today's events as the watcher's standard output lines", async () => {
  await withState(async (state) => {
    writeDay(state, "2026-12-04", [
      record(STARTED, "2026-12-04T09:00:00Z"),
      record(DELEGATED, "2026-12-04T09:00:15Z"),
      record(WARNING, "2026-12-04T09:05:02Z"),
    ]);
    const run = await logRun(state, ["--log"]);
    assert.equal(run.code, 0, run.stderr);
    assert.equal(
      run.stdout,
      [
        "2026-12-04T09:00:00Z watch started, interval 300 seconds, machine wsl, max agents 3, max reviews 1, process ID 42, backend herdr-core",
        "2026-12-04T09:00:15Z NBR-0117 delegated feat/NBR-0117_viewer-filter with harness type claude",
        "2026-12-04T09:05:02Z watch warning: the Bridge changed from 3.5.0 to 3.6.0 since this watcher started; restart it to use 3.6.0",
        "",
      ].join("\n"),
    );
  });
});

test("--log --date prints a kept earlier day, and --json prints the stored lines unchanged", async () => {
  await withState(async (state) => {
    const lines = [record(DELEGATED, "2026-12-01T08:00:00Z"), record(WARNING, "2026-12-01T08:01:00Z")];
    writeDay(state, "2026-12-01", lines);
    writeDay(state, "2026-12-04", [record(STARTED, "2026-12-04T09:00:00Z")]);
    const readable = await logRun(state, ["--log", "--date", "2026-12-01"]);
    assert.equal(readable.code, 0, readable.stderr);
    assert.equal(
      readable.stdout,
      "2026-12-01T08:00:00Z NBR-0117 delegated feat/NBR-0117_viewer-filter with harness type claude\n" +
        "2026-12-01T08:01:00Z watch warning: the Bridge changed from 3.5.0 to 3.6.0 since this watcher started; restart it to use 3.6.0\n",
    );
    const json = await logRun(state, ["--log", "--json", "--date", "2026-12-01"]);
    assert.equal(json.code, 0, json.stderr);
    assert.equal(json.stdout, `${lines.join("\n")}\n`);
  });
});

test("a broken line prints as unreadable with its number, and the rest still prints", async () => {
  await withState(async (state) => {
    writeDay(state, "2026-12-04", [
      record(STARTED, "2026-12-04T09:00:00Z"),
      "2026-12-04T09:00:01Z watch plain text",
      record(DELEGATED, "2026-12-04T09:00:15Z"),
    ]);
    const run = await logRun(state, ["--log"]);
    assert.equal(run.code, 0, run.stderr);
    const lines = run.stdout.split("\n").filter(Boolean);
    assert.equal(lines.length, 3);
    assert.equal(lines[1], "<unreadable line 2>");
    assert.match(lines[2], / NBR-0117 delegated /);
    const json = await logRun(state, ["--log", "--json"]);
    assert.equal(json.code, 0);
    assert.equal(json.stdout.split("\n").filter(Boolean).length, 2);
    assert.equal(json.stderr, "<unreadable line 2>\n");
  });
});

test("no state directory or no file for today prints nothing and exits 0", async () => {
  await withState(async (state) => {
    const missing = await logRun(state, ["--log"]);
    assert.deepEqual(missing, { code: 0, stdout: "", stderr: "" });
    writeDay(state, "2026-12-01", [record(DELEGATED, "2026-12-01T08:00:00Z")]);
    const noToday = await logRun(state, ["--log", "--json"]);
    assert.deepEqual(noToday, { code: 0, stdout: "", stderr: "" });
  });
});

test("--log refuses other options, --date with --follow, and a day without a file as usage errors", async () => {
  await withState(async (state) => {
    writeDay(state, "2026-12-01", [record(DELEGATED, "2026-12-01T08:00:00Z")]);
    const cases: Array<[string[], RegExp]> = [
      [["--log", "--once"], /--log takes only --date, --follow, and --json/],
      [["--log", "--interval", "60"], /was removed; set it with bridge settings/],
      [["--log", "--status"], /--log takes only --date, --follow, and --json/],
      [["--log", "--date", "2026-12-01", "--follow"], /--date and --follow cannot be combined/],
      [["--log", "--date", "2026-11-02"], /no watcher log for 2026-11-02/],
      [["--log", "--date", "2026-02-30"], /--date needs a UTC day as YYYY-MM-DD/],
      [["--follow"], /--date and --follow can only be used with --log/],
    ];
    for (const [args, message] of cases) {
      const run = await logRun(state, args);
      assert.equal(run.code, 1, args.join(" "));
      assert.match(run.stderr, message, args.join(" "));
      assert.equal(run.stdout, "", args.join(" "));
    }
  });
});

test("--log --follow prints an event appended after it started, and one on the next UTC day", async () => {
  await withState(async (state) => {
    writeDay(state, "2026-12-04", [record(STARTED, "2026-12-04T23:59:00Z")]);
    let time = Date.parse("2026-12-04T23:59:58.000Z");
    let handler: (() => void) | undefined;
    let sleeps = 0;
    const waits: number[] = [];
    const run = await logRun(state, ["--log", "--follow"], {
      now: () => new Date(time),
      onSignal: (listener) => {
        handler = () => listener("SIGINT");
        return () => {
          handler = undefined;
        };
      },
      sleep: async (milliseconds) => {
        waits.push(milliseconds);
        sleeps += 1;
        time += milliseconds;
        if (sleeps === 1)
          appendFileSync(join(state, "watch-2026-12-04.jsonl"), `${record(DELEGATED, "2026-12-04T23:59:58Z")}\n`);
        if (sleeps === 3) {
          // Half a line first: only whole lines print.
          const line = `${record(WARNING, "2026-12-05T00:00:00Z")}\n`;
          writeFileSync(join(state, "watch-2026-12-05.jsonl"), line.slice(0, 20));
          time = Date.parse("2026-12-05T00:00:00.500Z");
        }
        if (sleeps === 4)
          appendFileSync(
            join(state, "watch-2026-12-05.jsonl"),
            `${record(WARNING, "2026-12-05T00:00:00Z")}\n`.slice(20),
          );
        if (sleeps === 5) handler?.();
      },
    });
    assert.equal(run.code, 0, run.stderr);
    assert.deepEqual(
      run.stdout
        .split("\n")
        .filter(Boolean)
        .map((line) => line.split(" ").slice(0, 3).join(" ")),
      [
        "2026-12-04T23:59:00Z watch started,",
        "2026-12-04T23:59:58Z NBR-0117 delegated",
        "2026-12-05T00:00:00Z watch warning:",
      ],
    );
    assert.ok(waits.every((wait) => wait === 500));
    assert.equal(handler, undefined);
  });
});

test("--log --follow waits for today's file when it does not exist yet", async () => {
  await withState(async (state) => {
    let handler: (() => void) | undefined;
    let sleeps = 0;
    const run = await logRun(state, ["--log", "--follow"], {
      onSignal: (listener) => {
        handler = () => listener("SIGTERM");
        return () => undefined;
      },
      sleep: async () => {
        sleeps += 1;
        if (sleeps === 2) writeDay(state, "2026-12-04", [record(DELEGATED, "2026-12-04T10:00:00Z")]);
        if (sleeps === 3) handler?.();
      },
    });
    assert.equal(run.code, 0, run.stderr);
    assert.equal(
      run.stdout,
      "2026-12-04T10:00:00Z NBR-0117 delegated feat/NBR-0117_viewer-filter with harness type claude\n",
    );
  });
});
