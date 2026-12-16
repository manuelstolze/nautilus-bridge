import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import type { Change } from "../../../src/shared/logbook.ts";
import { readSettings as readBridgeSettings, type SettingsRead } from "../../../src/shared/settings.ts";
import type { CommandResult, Environment, Runner } from "../../../src/shared/types.ts";
import { readyChanges, type WatchDelegateResult } from "../../../src/stations/conn/queued.ts";
import { chartsSkipped } from "../../../src/stations/conn/cleanup.ts";
import { HOST_TIMEOUT_MS } from "../../../src/stations/radio/refresh.ts";
import { readDelegateTemplate } from "../../../src/stations/helm/delegate-prompt.ts";
import { readReviewTemplate } from "../../../src/stations/helm/review-prompt.ts";
import { runWatch, type WatchDependencies } from "../../../src/stations/conn/watch.ts";
import { signalWatcher } from "../../../src/stations/conn/watch-control.ts";
import type { LogRecord } from "../../../src/shared/log-record.ts";
import { toLine } from "../../../src/shared/watch-events.ts";
import type { WatchReviewRequest } from "../../../src/stations/conn/reviews.ts";
import {
  axisFile,
  prepareReviewFolder,
  readReviewRecord,
  reviewFolder,
  type PaneState,
  type ReviewRecord,
} from "../../../src/shared/review-report.ts";
import { bridgeError, moduleError } from "../../../src/shared/errors.ts";
import type { WatcherState } from "../../../src/shared/watcher-files.ts";
import { createInMemoryLogbook, type InMemoryLogbook } from "../../shared/in-memory-logbook.ts";
import { assertNoHerdrCall } from "../helm/herdr-spy.ts";
import { InMemoryHc } from "../helm/in-memory-hc.ts";

const GITHUB = "git@github.com:example/demo.git";
const URL_ONE = "https://github.com/example/demo/pull/7";
const SHA = "0123456789abcdef0123456789abcdef01234567";
const LINE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z (watch|[A-Z][A-Z0-9]{2,4}-\d{4}) \S.*$/;

function chartsCommand(command: string, args: string[]): boolean {
  return (
    (command === "charts" && args[0] === "show") ||
    (command === process.execPath && args[0]?.endsWith("/charts.js") === true && args[1] === "show")
  );
}

const ok = (stdout = ""): CommandResult => ({ code: 0, stdout, stderr: "" });
const failed = (stderr: string): CommandResult => ({ code: 1, stdout: "", stderr });

type Worktree = { branch: string; path: string; linked: boolean; workspace?: string | undefined };

// Answers every command the watcher runs. Tests change the maps, or set
// `override` for a single command.
class FakeRunner implements Runner {
  readonly calls: Array<{ command: string; args: string[]; options?: { timeoutMs?: number } }> = [];
  readonly host = new Map<string, unknown[] | { error: string }>();
  readonly worktrees = new Map<string, Worktree[]>();
  readonly workspaces: unknown[] = [];
  readonly repositoryWorkspaces = new Map<string, string>();
  readonly charts = new Map<string, Record<string, unknown>>();
  herdrVersion = "0.9.5";
  private nextWorkspaceId = 1;
  readonly status = new Map<string, string>();
  readonly unpushed = new Map<string, number>();
  readonly missingCommits = new Set<string>();
  readonly missingHarnesses = new Set<string>();
  // Answers of the harness check's status commands; a harness without one passes.
  readonly harnessStatus = new Map<string, CommandResult>();
  fetchFails = false;
  refreshFetchFails = false;
  lsRemoteCode = 0;
  updateRefFails = false;
  originMissing = false;
  localDefaultSha = SHA;
  remoteDefaultSha = SHA;
  mergeBaseCode = 0;
  override?: (command: string, args: string[]) => CommandResult | undefined;

  run(command: string, args: string[], options?: { timeoutMs?: number }): CommandResult {
    this.calls.push({ command, args, ...(options ? { options } : {}) });
    const overridden = this.override?.(command, args);
    if (overridden) return overridden;
    const joined = args.join(" ");
    if ((command === "gh" || command === "glab") && joined === "auth status") return ok();
    if (command === "sh" && args[1] === 'command -v "$1"') {
      const harness = args[3];
      return this.missingHarnesses.has(harness)
        ? { code: 1, stdout: "", stderr: "" }
        : ok(`/usr/local/bin/${harness}\n`);
    }
    if (command === "/usr/local/bin/pi" && joined === "--list-models")
      return this.harnessStatus.get("pi") ?? ok("provider  model\nopencode  big-pickle\n");
    if (command === "/usr/local/bin/claude" && joined === "auth status")
      return this.harnessStatus.get("claude") ?? ok(JSON.stringify({ loggedIn: true }));
    if ((command === "gh" && args[0] === "pr") || (command === "glab" && args[0] === "mr")) {
      const output = this.host.get(args[args.indexOf(command === "gh" ? "--head" : "--source-branch") + 1]) ?? [];
      return Array.isArray(output) ? ok(JSON.stringify(output)) : failed(output.error);
    }
    if (command === process.execPath && args[0]?.endsWith("/logbook.js") && args[1] === "--version") {
      return ok(JSON.stringify({ module: "logbook", version: "0.1.0" }));
    }
    if (command === process.execPath && args[0]?.endsWith("/charts.js") && args[1] === "--version") {
      return ok(JSON.stringify({ module: "charts", version: "0.1.0" }));
    }
    if (command === "herdr") {
      if (args[0] === "--version") return ok(`herdr ${this.herdrVersion}\n`);
      if (joined === "workspace list") return ok(JSON.stringify({ result: { workspaces: this.workspaces } }));
      if (args[0] === "workspace" && args[1] === "create") {
        const cwd = args[args.indexOf("--cwd") + 1];
        const workspaceId = `repository-${this.nextWorkspaceId++}`;
        this.repositoryWorkspaces.set(workspaceId, cwd);
        this.workspaces.push({ workspace_id: workspaceId });
        return ok(JSON.stringify({ result: { workspace: { workspace_id: workspaceId } } }));
      }
      if (args[0] === "worktree" && args[1] === "list") {
        const workspaceId = args.includes("--workspace") ? args[args.indexOf("--workspace") + 1] : undefined;
        if (workspaceId) {
          const workspace = this.workspaces.find(
            (value) => (value as Record<string, unknown>).workspace_id === workspaceId,
          ) as Record<string, unknown> | undefined;
          const membership = workspace?.worktree as Record<string, unknown> | undefined;
          const repoRoot = this.repositoryWorkspaces.get(workspaceId) ?? membership?.repo_root;
          if (typeof repoRoot !== "string") {
            return failed(JSON.stringify({ error: { code: "not_git_worktree", message: "not a Git worktree" } }));
          }
          // Like Herdr 0.9.5, a linked child lists its repository with the parent as source.
          const sourceWorkspaceId =
            membership?.is_linked_worktree === true
              ? ([...this.repositoryWorkspaces].find(([, cwd]) => cwd === repoRoot)?.[0] ?? null)
              : workspaceId;
          return ok(
            JSON.stringify({
              result: { source: { repo_root: repoRoot, source_workspace_id: sourceWorkspaceId }, worktrees: [] },
            }),
          );
        }
        const list = (this.worktrees.get(args[3]) ?? []).map((item) => ({
          branch: item.branch,
          path: item.path,
          is_linked_worktree: item.linked,
          ...(item.workspace ? { open_workspace_id: item.workspace } : {}),
        }));
        return ok(JSON.stringify({ result: { worktrees: list } }));
      }
      if (args[0] === "worktree" && args[1] === "create") {
        const parentWorkspaceId = args[args.indexOf("--workspace") + 1];
        const branch = args[args.indexOf("--branch") + 1];
        const path = args[args.indexOf("--path") + 1];
        const repository = this.repositoryWorkspaces.get(parentWorkspaceId) ?? args[args.indexOf("--cwd") + 1];
        const workspaceId = `child-${this.nextWorkspaceId++}`;
        this.workspaces.push({
          workspace_id: workspaceId,
          worktree: { is_linked_worktree: true, repo_root: repository },
        });
        this.worktrees.set(repository, [
          ...(this.worktrees.get(repository) ?? []),
          { branch, path, linked: true, workspace: workspaceId },
        ]);
        return ok(
          JSON.stringify({
            result: {
              workspace: { workspace_id: workspaceId },
              root_pane: { pane_id: `${workspaceId}:p1`, workspace_id: workspaceId },
              worktree: { path, branch, open_workspace_id: workspaceId },
            },
          }),
        );
      }
      if (args[0] === "worktree" && args[1] === "open") {
        const path = args[args.indexOf("--path") + 1];
        return ok(
          JSON.stringify({
            result: {
              workspace: { workspace_id: "wOpened" },
              root_pane: { pane_id: "wOpened:p1", workspace_id: "wOpened" },
              worktree: { path },
            },
          }),
        );
      }
      if (args[0] === "worktree" && args[1] === "remove")
        return ok(JSON.stringify({ result: { type: "worktree_removed" } }));
    }
    if (chartsCommand(command, args)) {
      const commandArgs = command === process.execPath ? args.slice(1) : args;
      const id = commandArgs[commandArgs.indexOf("show") + 1];
      const chart = this.charts.get(id);
      // The real `charts show` answers an unlisted ID on stdout with exit code 2.
      return chart
        ? ok(JSON.stringify(chart))
        : {
            code: 2,
            stdout: `${JSON.stringify({ error: { code: "entry-not-found", message: `No entry for ${id}` } }, null, 2)}\n`,
            stderr: "",
          };
    }
    if (command === "git") {
      if (args[0] === "check-ref-format") return ok(`${args[1]}\n`);
      const path = args[1];
      const verb = args[2];
      if (verb === "status") return ok(this.status.get(path) ?? "");
      if (verb === "remote") {
        if (args[3] === "get-url")
          return this.originMissing ? failed("error: No such remote 'origin'") : ok(`${GITHUB}\n`);
        return ok(this.originMissing ? "" : "origin\n");
      }
      if (verb === "symbolic-ref") return failed("fatal: ref refs/remotes/origin/HEAD is not a symbolic ref");
      if (verb === "rev-parse") {
        if (args[5] === "refs/heads/main") return ok(`${this.localDefaultSha}\n`);
        if (args[5] === "refs/remotes/origin/main") return ok(`${this.remoteDefaultSha}\n`);
        return ok(`${REPO}\n`);
      }
      if (verb === "merge-base")
        return {
          code: this.mergeBaseCode,
          stdout: "",
          stderr: this.mergeBaseCode > 1 ? "fatal: merge-base failed" : "",
        };
      if (verb === "worktree") return ok(`worktree ${REPO}\nHEAD ${SHA}\nbranch refs/heads/feature-x\n\n`);
      if (verb === "merge") return ok();
      if (verb === "ls-remote") {
        const requested = args.at(-1) ?? "";
        if (requested.startsWith("refs/heads/")) return ok(`${SHA}\t${requested}\n`);
        return this.lsRemoteCode === 0
          ? ok(`${SHA}\trefs/heads/${requested}\n`)
          : { code: this.lsRemoteCode, stdout: "", stderr: "fatal: remote query failed" };
      }
      if (verb === "cat-file") return this.missingCommits.has(path) ? failed("missing") : ok();
      if (verb === "fetch") {
        if (args[4]?.startsWith("refs/heads/")) {
          return this.fetchFails || this.refreshFetchFails ? failed("fatal: couldn't find remote ref") : ok();
        }
        return this.fetchFails ? failed("fatal: couldn't find remote ref") : ok();
      }
      if (verb === "update-ref") return this.updateRefFails ? failed("fatal: cannot update ref") : ok();
      if (verb === "rev-list") return ok(`${this.unpushed.get(path) ?? 0}\n`);
      if (verb === "branch") return ok();
    }
    return failed(`unexpected command ${command} ${joined}`);
  }

  commands(command: string, ...prefix: string[]): string[][] {
    return this.calls
      .filter((call) => call.command === command && prefix.every((part, index) => call.args[index] === part))
      .map((call) => call.args);
  }
}

function change(overrides: Partial<Change> = {}): Change {
  return {
    id: "NBR-0006",
    volume: null,
    repository: "demo",
    slug: "sample",
    ticket: null,
    remote: GITHUB,
    branch: "feat/NBR-0006-sample",
    documents: { spec: "approved", plan: "approved", tasks: "approved" },
    mergeRequest: null,
    mergeRequestStatus: null,
    prerequisites: [],
    queued: false,
    claimedBy: null,
    harnessType: null,
    harnessModel: null,
    reviewRequest: false,
    targetMachine: null,
    ...overrides,
  };
}

function gh(state: string, headRefOid = SHA, baseRefName = "main"): Record<string, unknown> {
  return {
    url: URL_ONE,
    state,
    isDraft: false,
    createdAt: "2026-11-12T10:00:00Z",
    isCrossRepository: false,
    headRefOid,
    baseRefName,
  };
}

type Fixture = {
  root: string;
  state: string;
  logbookPath: string;
  chartsPath: string;
  logbook: InMemoryLogbook;
  runner: FakeRunner;
  alive: Set<number>;
};

type Run = { code: number; stdout: string; stderr: string; lines: string[] };

function makeChartsAvailable(fixture: Fixture): void {
  mkdirSync(join(fixture.chartsPath, "bin"), { recursive: true });
  writeFileSync(join(fixture.chartsPath, "bin", "charts.js"), "process.exit(0);\n");
}

async function withFixture(changes: Change[], body: (fixture: Fixture) => Promise<void>): Promise<void> {
  const root = await mkdtemp(join(tmpdir(), "bridge-watch-"));
  const logbookPath = join(root, "logbook");
  const chartsPath = join(root, "charts");
  mkdirSync(join(logbookPath, "bin"), { recursive: true });
  writeFileSync(join(logbookPath, "bin", "logbook.js"), "process.exit(0);\n");
  try {
    await body({
      root,
      state: join(root, "state", "nautilus-bridge"),
      logbookPath,
      chartsPath,
      logbook: createInMemoryLogbook({ changes }),
      runner: new FakeRunner(),
      alive: new Set(),
    });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

// A clock that moves on by each sleep of the watcher. `waits` keeps each
// sleep's length; `onSleep` runs before the clock moves.
type Clock = {
  now(): Date;
  waits: number[];
  onSleep?: () => void;
  advance(milliseconds: number): void;
  emitSignal?: (signal: string) => void;
};

function clock(start = "2026-11-17T10:00:00Z", onSleep?: () => void): Clock {
  let time = Date.parse(start);
  const waits: number[] = [];
  return {
    now: () => new Date(time),
    waits,
    ...(onSleep ? { onSleep } : {}),
    advance(milliseconds: number) {
      waits.push(milliseconds);
      time += milliseconds;
    },
  };
}

// Runs the watcher for the given number of polls, then sends SIGINT. With a
// clock, each sleep moves the clock on by its length.
async function watch(
  fixture: Fixture,
  args: string[] = [],
  polls = 1,
  extra: Partial<WatchDependencies> & { rawArgs?: boolean } = {},
  fakeClock?: Clock,
): Promise<Run> {
  const settings = {
    maxAgents: 3,
    maxReviews: 1,
    interval: 300,
    harnessType: "pi" as const,
    harnessModel: "default",
    delegateUntargeted: false,
  };
  const argsForWatch = [...args];
  const preserveArguments =
    extra.rawArgs === true ||
    args.some((argument) => ["--once", "--pause", "--resume", "--status", "--stop"].includes(argument));
  if (!preserveArguments) {
    for (let index = 0; index < argsForWatch.length; index += 1) {
      const option = argsForWatch[index];
      const value = argsForWatch[index + 1];
      if (value === undefined) continue;
      if (option === "--max-agents" && /^[1-9][0-9]*$/.test(value)) settings.maxAgents = Number(value);
      else if (option === "--max-reviews" && /^[1-9][0-9]*$/.test(value)) settings.maxReviews = Number(value);
      else if (option === "--interval" && /^[0-9]+$/.test(value) && Number(value) >= 60)
        settings.interval = Number(value);
      else continue;
      argsForWatch.splice(index, 2);
      index -= 1;
    }
  }
  const fakeSettings = (): SettingsRead => ({
    path: "settings.json",
    settings: { trustRepository: false, ...settings },
    defaults: {
      maxAgents: false,
      maxReviews: false,
      interval: false,
      harnessType: false,
      harnessModel: false,
      delegateUntargeted: false,
    },
    warnings: [],
  });
  let stdout = "";
  let stderr = "";
  let handler: ((signal: string) => void) | undefined;
  if (fakeClock) fakeClock.emitSignal = (signal) => handler?.(signal);
  let sleeps = 0;
  const code = await runWatch(argsForWatch, {
    runner: fixture.runner,
    environment: {
      HERDR_ENV: "1",
      NAUTILUS_HOME: fixture.root,
      NAUTILUS_LOGBOOK: fixture.logbookPath,
      NAUTILUS_CHARTS: fixture.chartsPath,
      XDG_STATE_HOME: join(fixture.root, "state"),
      NAUTILUS_MACHINE: "laptop-1",
      ...extra.environment,
    },
    homeDirectory: fixture.root,
    logbook: fixture.logbook,
    readSettings: extra.readSettings ?? fakeSettings,
    now: fakeClock?.now ?? (() => new Date("2026-11-17T10:05:00.123Z")),
    sleep: async (milliseconds) => {
      sleeps += 1;
      fakeClock?.onSleep?.();
      fakeClock?.advance(milliseconds);
      if (sleeps >= polls) handler?.("SIGINT");
    },
    onSignal: (listener) => {
      handler = listener;
      return () => {
        handler = undefined;
      };
    },
    processId: 1000,
    temporaryDirectory: fixture.root,
    isAlive: (processId) => fixture.alive.has(processId),
    stdout: (text) => {
      stdout += text;
    },
    stderr: (text) => {
      stderr += text;
    },
    ...Object.fromEntries(Object.entries(extra).filter(([key]) => key !== "environment" && key !== "rawArgs")),
  });
  return { code, stdout, stderr, lines: stdout.split("\n").filter(Boolean) };
}

function writes(fixture: Fixture): string[] {
  return fixture.logbook.calls
    .filter(({ operation }) => operation === "record" || operation === "done")
    .map(({ operation }) => operation);
}

function lockPath(fixture: Fixture): string {
  return join(fixture.state, "watch.lock");
}

function dailyLogPath(fixture: Fixture, date = "2026-11-17"): string {
  return join(fixture.state, `watch-${date}.jsonl`);
}

// The records of a daily file.
function logRecords(fixture: Fixture, date = "2026-11-17"): LogRecord[] {
  return readFileSync(dailyLogPath(fixture, date), "utf8")
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line) as LogRecord);
}

// The severity and body of every record with the event name.
function recordsNamed(fixture: Fixture, name: string, date = "2026-11-17"): Array<[string, number, string]> {
  return logRecords(fixture, date)
    .filter((record) => record.Attributes["event.name"] === name)
    .map((record) => [record.SeverityText, record.SeverityNumber, record.Body]);
}

// The records of a daily file as the readable lines of standard output.
function readableLog(fixture: Fixture, date = "2026-11-17"): string[] {
  return logRecords(fixture, date).map((record) => toLine(record).trimEnd());
}

function changeLines(run: Run, id: string): string[] {
  return run.lines.filter((line) => line.split(" ")[1] === id).map((line) => line.split(" ").slice(2).join(" "));
}

// Arguments

test("removed watcher settings and unknown options are usage errors before any check", async () => {
  await withFixture([], async (fixture) => {
    for (const args of [
      ["--interval", "120"],
      ["--max-agents", "2"],
      ["--max-reviews", "2"],
      ["--every", "60"],
      ["--backend", "pi"],
      ["--backend"],
      ["--pause", "--backend", "hc"],
      ["--resume", "--backend", "herdr"],
    ]) {
      const run = await watch(fixture, args, 1, { rawArgs: true });
      assert.equal(run.code, 1, args.join(" "));
      assert.match(run.stderr, /Usage: bridge watch/);
      if (["--interval", "--max-agents", "--max-reviews"].includes(args[0] ?? ""))
        assert.match(run.stderr, /bridge settings/);
    }
    assert.equal(fixture.runner.calls.length, 0);
    assert.equal(existsSync(fixture.state), false);
  });
});

test("--backend accepts hc and herdr with --once", async () => {
  await withFixture([], async (fixture) => {
    for (const backend of ["hc", "herdr"]) {
      if (backend === "hc") hcAnswers(fixture);
      const run = await watch(fixture, ["--backend", backend, "--once"]);
      assert.equal(run.code, 0, `${backend}: ${run.stderr}`);
      assert.match(run.lines[0], /watch started once/);
    }
  });
});

test("the watcher uses its default interval and rejects interval flags", async () => {
  await withFixture([], async (fixture) => {
    const standard = await watch(fixture);
    assert.equal(standard.code, 0, standard.stderr);
    assert.match(standard.lines[0], / watch started, interval 300 seconds/);
    const removed = await watch(fixture, ["--interval", "60"], 1, { rawArgs: true });
    assert.equal(removed.code, 1);
    assert.match(removed.stderr, /bridge settings/);
  });
});

test("interval reload schedules from the last poll start", async () => {
  async function check(changeAfterMs: number, expectedPollAfterMs: number): Promise<void> {
    await withFixture([], async (fixture) => {
      let interval = 600;
      let time: Clock;
      const settingsReads: number[] = [];
      const readSettings = (): SettingsRead => {
        settingsReads.push(time.now().getTime());
        return {
          path: "settings.json",
          settings: {
            trustRepository: false,
            maxAgents: 3,
            maxReviews: 1,
            interval,
            harnessType: "pi",
            harnessModel: "default",
            delegateUntargeted: false,
          },
          defaults: {
            maxAgents: false,
            maxReviews: false,
            interval: false,
            harnessType: false,
            harnessModel: false,
            delegateUntargeted: false,
          },
          warnings: [],
        };
      };
      time = clock("2026-11-17T10:00:00Z");
      let sleeps = 0;
      const sleep = async (milliseconds: number): Promise<void> => {
        sleeps += 1;
        if (sleeps === 1) {
          interval = 60;
          time.advance(changeAfterMs);
          time.emitSignal?.("SIGHUP");
          return;
        }
        if (sleeps === 2) {
          assert.equal(milliseconds, Math.max(0, expectedPollAfterMs - changeAfterMs));
          time.advance(milliseconds);
          return;
        }
        time.emitSignal?.("SIGINT");
      };
      const run = await watch(fixture, [], 2, { readSettings, sleep }, time);
      assert.equal(run.code, 0, run.stderr);
      assert.equal(fixture.logbook.calls.filter(({ operation }) => operation === "list").length, 2);
      assert.equal(
        settingsReads.filter((at) => at === Date.parse("2026-11-17T10:00:00Z") + expectedPollAfterMs).length,
        changeAfterMs === expectedPollAfterMs ? 2 : 1,
      );
    });
  }

  await check(30_000, 60_000);
  await check(90_000, 90_000);
});

test("--pause and --resume work without Herdr and log only state changes", async () => {
  await withFixture([], async (fixture) => {
    mkdirSync(fixture.state, { recursive: true });
    const expired = join(fixture.state, "watch-2026-10-01.jsonl");
    writeFileSync(expired, "old\n");
    const paused = await watch(fixture, ["--pause"]);
    const repeatedPause = await watch(fixture, ["--pause"]);
    const resumed = await watch(fixture, ["--resume"]);
    const repeatedResume = await watch(fixture, ["--resume"]);
    const since = new Date("2026-11-17T10:05:00.123Z");
    const clockText = `${String(since.getHours()).padStart(2, "0")}:${String(since.getMinutes()).padStart(2, "0")}`;

    assert.equal(paused.code, 0, paused.stderr);
    assert.equal(paused.stdout, "delegation paused\n");
    assert.equal(repeatedPause.code, 0, repeatedPause.stderr);
    assert.equal(repeatedPause.stdout, `delegation already paused since ${clockText}\n`);
    assert.equal(resumed.code, 0, resumed.stderr);
    assert.equal(resumed.stdout, "delegation resumed\n");
    assert.equal(repeatedResume.code, 0, repeatedResume.stderr);
    assert.equal(repeatedResume.stdout, "delegation is not paused\n");
    assert.deepEqual(readableLog(fixture), [
      "2026-11-17T10:05:00Z watch delegation paused",
      "2026-11-17T10:05:00Z watch delegation resumed",
    ]);
    assert.deepEqual(
      logRecords(fixture).map((record) => record.Attributes),
      [{ "event.name": "bridge.watch.delegation.paused" }, { "event.name": "bridge.watch.delegation.resumed" }],
    );
    assert.equal(existsSync(expired), true);
    assert.equal(existsSync(lockPath(fixture)), false);
    assert.deepEqual(fixture.runner.calls, []);
  });
});

test("pause and resume reject combinations with each other or other options", async () => {
  await withFixture([], async (fixture) => {
    for (const args of [
      ["--pause", "--resume"],
      ["--pause", "--once"],
      ["--pause", "--interval", "60"],
      ["--resume", "--max-agents", "2"],
    ]) {
      const run = await watch(fixture, args);
      assert.equal(run.code, 1, args.join(" "));
      assert.match(run.stderr, /Usage: bridge watch/, args.join(" "));
    }
    assert.equal(existsSync(fixture.state), false);
    assert.deepEqual(fixture.runner.calls, []);
  });
});

test("--help wins over --pause, --resume, --status, and --stop", async () => {
  await withFixture([], async (fixture) => {
    for (const toggle of ["--pause", "--resume", "--status", "--stop", "--poll-now"]) {
      const run = await watch(fixture, [toggle, "--help"]);
      assert.equal(run.code, 0, toggle);
      assert.match(run.stdout, /Usage: bridge watch/, toggle);
    }
    assert.equal(existsSync(fixture.state), false);
    assert.deepEqual(fixture.runner.calls, []);
  });
});

test("a pause state write failure is an external error", async () => {
  await withFixture([], async (fixture) => {
    const blocked = join(fixture.root, "not-a-directory");
    writeFileSync(blocked, "file\n");
    const run = await watch(fixture, ["--pause"], 1, { stateDirectory: blocked });
    assert.equal(run.code, 4);
    assert.match(run.stderr, /cannot update delegation pause state/);
    assert.equal(run.stdout, "");
    assert.deepEqual(fixture.runner.calls, []);
  });
});

test("a pause log write failure warns but keeps exit code zero", async () => {
  await withFixture([], async (fixture) => {
    mkdirSync(fixture.state, { recursive: true });
    mkdirSync(dailyLogPath(fixture));
    const run = await watch(fixture, ["--pause"]);
    assert.equal(run.code, 0, run.stderr);
    assert.equal(run.stdout, "delegation paused\n");
    assert.match(run.stderr, /warning: cannot write the log/);
    assert.equal(readFileSync(join(fixture.state, "delegation-paused"), "utf8"), "2026-11-17T10:05:00.123Z\n");
    assert.equal(existsSync(lockPath(fixture)), false);
    assert.deepEqual(fixture.runner.calls, []);
  });
});

test("--help prints usage without watcher limit flags", async () => {
  await withFixture([], async (fixture) => {
    const run = await watch(fixture, ["--help"]);
    assert.equal(run.code, 0);
    assert.match(run.stdout, /Usage: bridge watch \[--backend/);
    assert.doesNotMatch(run.stdout, /--interval|--max-agents|--max-reviews/);
    assert.match(run.stdout, /at least one of gh and glab logged in; it skips changes\non the host of a missing one\./);
    assert.match(run.stdout, /refreshes approved changes claimed by this machine or with no claim/);
    assert.doesNotMatch(run.stdout, /refreshes the merge request of every approved change/);
    assert.equal(fixture.runner.calls.length, 0);
  });
});

test("--help lists --status, --json, and --stop", async () => {
  await withFixture([], async (fixture) => {
    const run = await watch(fixture, ["--help"]);
    assert.equal(run.code, 0);
    assert.match(run.stdout, /bridge watch --status \[--json\]/);
    assert.match(run.stdout, /^  --status +Show whether this machine's watcher runs/m);
    assert.match(run.stdout, /^  --json +With --status, print one JSON object; with --log, the stored records\./m);
    for (const option of ["--log", "--date <YYYY-MM-DD>", "--follow"])
      assert.match(run.stdout, new RegExp(`^  ${option} `, "m"));
    assert.match(run.stdout, /^  --stop +Stop this machine's running watcher/m);
    assert.match(run.stdout, /^  --poll-now +Ask this machine's running watcher to poll at once\./m);
  });
});

test("--status, --stop, and --json reject every other combination", async () => {
  await withFixture([], async (fixture) => {
    for (const args of [
      ["--status", "--pause"],
      ["--status", "--resume"],
      ["--status", "--stop"],
      ["--stop", "--pause"],
      ["--stop", "--json"],
      ["--json", "--stop"],
      ["--json"],
      ["--json", "--pause"],
      ["--json", "--resume"],
      ["--json", "--once"],
      ["--json", "--interval", "60"],
      ["--status", "--json", "--once"],
      ["--status", "--repo-path", "x"],
      ["--status", "--once"],
      ["--status", "--backend", "hc"],
      ["--stop", "--machine", "x"],
      ["--stop", "--interval", "60"],
      ["--stop", "--max-agents", "2"],
      ["--stop", "--max-reviews", "2"],
    ]) {
      const run = await watch(fixture, args);
      assert.equal(run.code, 1, args.join(" "));
      assert.match(run.stderr, /Usage: bridge watch/, args.join(" "));
      assert.equal(run.stdout, "", args.join(" "));
    }
    const jsonRun = await watch(fixture, ["--stop", "--json"]);
    assert.match(jsonRun.stderr, /--json can only be used with --status or --log/);
    assert.equal(existsSync(fixture.state), false);
    assert.deepEqual(fixture.runner.calls, []);
  });
});

function localClock(iso: string): string {
  const time = new Date(iso);
  return `${String(time.getHours()).padStart(2, "0")}:${String(time.getMinutes()).padStart(2, "0")}`;
}

test("--status reports the watcher and delegation in text and JSON in every state", async () => {
  await withFixture([], async (fixture) => {
    const since = "2026-11-17T09:30:00.000Z";
    for (const live of [false, true]) {
      for (const paused of [false, true]) {
        mkdirSync(fixture.state, { recursive: true });
        writeFileSync(lockPath(fixture), "4242\n");
        if (live) fixture.alive.add(4242);
        else fixture.alive.delete(4242);
        const pausePath = join(fixture.state, "delegation-paused");
        if (paused) writeFileSync(pausePath, `${since}\n`);
        else rmSync(pausePath, { force: true });
        const label = `live ${live}, paused ${paused}`;

        const text = await watch(fixture, ["--status"]);
        assert.equal(text.code, 0, `${label}: ${text.stderr}`);
        assert.equal(
          text.stdout,
          `watcher ${live ? "on" : "off"}\n${paused ? `delegation paused since ${localClock(since)}` : "delegation on"}\ndelegate untargeted off\n${live ? "agents ?/3, reviews ?/1\n" : ""}`,
          label,
        );
        assert.equal(text.stderr, "", label);

        const json = await watch(fixture, ["--status", "--json"]);
        assert.equal(json.code, 0, `${label}: ${json.stderr}`);
        assert.equal(json.stdout.split("\n").filter(Boolean).length, 1, label);
        assert.deepEqual(
          JSON.parse(json.stdout),
          {
            watcher_running: live,
            delegation_paused: paused,
            delegation_paused_since: paused ? since : null,
            agents_held: null,
            max_agents: 3,
            reviews_running: null,
            max_reviews: 1,
            interval: 300,
            delegate_untargeted: false,
            warnings: [],
          },
          label,
        );
        const reversed = await watch(fixture, ["--json", "--status"]);
        assert.equal(reversed.stdout, json.stdout, label);
      }
    }
    assert.equal(readFileSync(lockPath(fixture), "utf8"), "4242\n");
    assert.equal(existsSync(dailyLogPath(fixture)), false);
    assert.deepEqual(fixture.runner.calls, []);
  });
});

test("--status reads live slot counts and current settings", async () => {
  await withFixture([], async (fixture) => {
    liveWatcher(fixture);
    writeFileSync(
      join(fixture.state, "watcher-state.json"),
      JSON.stringify({
        updatedAt: "2026-11-17T10:00:00.000Z",
        agents_held: 4,
        max_agents: 3,
        reviews_running: 1,
        max_reviews: 1,
        hosts: {},
        changes: {},
        needsOwner: {},
      }),
    );
    const configHome = join(fixture.root, "config");
    const settingsFile = join(configHome, "nautilus-bridge", "settings.json");
    mkdirSync(join(settingsFile, ".."), { recursive: true });
    writeFileSync(
      settingsFile,
      JSON.stringify({ version: 1, maxAgents: 2, maxReviews: 3, interval: 60, delegateUntargeted: true }),
    );
    const statusEnvironment = { environment: { XDG_CONFIG_HOME: configHome } };
    const text = await watch(fixture, ["--status"], 1, statusEnvironment);
    assert.equal(text.stdout, "watcher on\ndelegation on\ndelegate untargeted on\nagents 4/2, reviews 1/3\n");
    const json = await watch(fixture, ["--status", "--json"], 1, statusEnvironment);
    assert.deepEqual(JSON.parse(json.stdout), {
      watcher_running: true,
      delegation_paused: false,
      delegation_paused_since: null,
      agents_held: 4,
      max_agents: 2,
      reviews_running: 1,
      max_reviews: 3,
      interval: 60,
      delegate_untargeted: true,
      warnings: [],
    });
    writeFileSync(settingsFile, JSON.stringify({ version: 1, delegateUntargeted: false }));
    const off = await watch(fixture, ["--status", "--json"], 1, statusEnvironment);
    assert.equal((JSON.parse(off.stdout) as Record<string, unknown>).delegate_untargeted, false);
    const offText = await watch(fixture, ["--status"], 1, statusEnvironment);
    assert.match(offText.stdout, /\ndelegate untargeted off\n/);
  });
});

test("--status counts an invalid pause file as paused with one warning", async () => {
  await withFixture([], async (fixture) => {
    mkdirSync(fixture.state, { recursive: true });
    writeFileSync(join(fixture.state, "delegation-paused"), "yesterday\n");
    const json = await watch(fixture, ["--status", "--json"]);
    assert.equal(json.code, 0, json.stderr);
    const status = JSON.parse(json.stdout) as Record<string, unknown>;
    assert.equal(status.watcher_running, false);
    assert.equal(status.delegation_paused, true);
    assert.equal(status.delegation_paused_since, null);
    assert.equal((status.warnings as string[]).length, 1);
    assert.match((status.warnings as string[])[0], /does not contain a valid ISO time/);

    const text = await watch(fixture, ["--status"]);
    assert.equal(text.code, 0);
    assert.equal(text.stdout, "watcher off\ndelegation paused\ndelegate untargeted off\n");
    assert.match(text.stderr, /warning: delegation pause state .* does not contain a valid ISO time/);
  });
});

test("--status counts an unreadable pause file as paused with one warning", async () => {
  await withFixture([], async (fixture) => {
    mkdirSync(join(fixture.state, "delegation-paused"), { recursive: true });
    const json = await watch(fixture, ["--status", "--json"]);
    assert.equal(json.code, 0, json.stderr);
    const status = JSON.parse(json.stdout) as Record<string, unknown>;
    assert.equal(status.delegation_paused, true);
    assert.equal(status.delegation_paused_since, null);
    assert.equal((status.warnings as string[]).length, 1);
    assert.match((status.warnings as string[])[0], /cannot read delegation pause state/);
  });
});

test("--status reports the watcher off for a dead, non-numeric, or missing lock", async () => {
  await withFixture([], async (fixture) => {
    mkdirSync(fixture.state, { recursive: true });
    for (const content of ["4242\n", "watcher\n", "", undefined]) {
      if (content === undefined) rmSync(lockPath(fixture), { force: true });
      else writeFileSync(lockPath(fixture), content);
      const json = await watch(fixture, ["--status", "--json"]);
      assert.equal((JSON.parse(json.stdout) as Record<string, unknown>).watcher_running, false, String(content));
      const text = await watch(fixture, ["--status"]);
      assert.equal(text.stdout.split("\n")[0], "watcher off", String(content));
    }
  });
});

// A fake kill that records each signal; `fail` makes it throw that errno code.
function killer(fail?: string): { calls: [number, string][]; kill: NonNullable<WatchDependencies["kill"]> } {
  const calls: [number, string][] = [];
  return {
    calls,
    kill: (processId, signal) => {
      calls.push([processId, signal]);
      if (fail) throw Object.assign(new Error(`kill ${fail}`), { code: fail });
    },
  };
}

function liveWatcher(fixture: Fixture, processId = 4242): void {
  mkdirSync(fixture.state, { recursive: true });
  writeFileSync(lockPath(fixture), `${processId}\n`);
  fixture.alive.add(processId);
}

test("--stop logs the request, sends SIGTERM once, and waits until the watcher is gone", async () => {
  await withFixture([], async (fixture) => {
    liveWatcher(fixture);
    const signals = killer();
    let polls = 0;
    let loggedBeforeSignal = false;
    const run = await watch(fixture, ["--stop"], Number.POSITIVE_INFINITY, {
      kill: (processId, signal) => {
        loggedBeforeSignal = readableLog(fixture).includes("2026-11-17T10:05:00Z watch stop requested (pid 4242)");
        signals.kill(processId, signal);
      },
      isAlive: (processId) => {
        if (processId !== 4242 || signals.calls.length === 0) return fixture.alive.has(processId);
        polls += 1;
        return polls <= 2;
      },
    });
    assert.equal(run.code, 0, run.stderr);
    assert.equal(run.stdout, "watcher stopped\n");
    assert.deepEqual(signals.calls, [[4242, "SIGTERM"]]);
    assert.equal(loggedBeforeSignal, true);
    assert.deepEqual(readableLog(fixture), ["2026-11-17T10:05:00Z watch stop requested (pid 4242)"]);
    assert.deepEqual(logRecords(fixture)[0].Attributes, {
      "event.name": "bridge.watch.stop.requested",
      "process.pid": 4242,
    });
    assert.deepEqual(fixture.runner.calls, []);
  });
});

test("--stop fails after 10 seconds of polling every 200 ms and sends no further signal", async () => {
  await withFixture([], async (fixture) => {
    liveWatcher(fixture);
    const signals = killer();
    const fakeClock = clock("2026-11-17T10:05:00Z");
    const run = await watch(fixture, ["--stop"], Number.POSITIVE_INFINITY, { kill: signals.kill }, fakeClock);
    assert.equal(run.code, 4);
    assert.equal(run.stdout, "");
    assert.match(run.stderr, /process ID 4242 still runs 10 seconds after SIGTERM/);
    assert.deepEqual(signals.calls, [[4242, "SIGTERM"]]);
    assert.equal(fakeClock.waits.length, 50);
    assert.ok(fakeClock.waits.every((wait) => wait === 200));
  });
});

test("--poll-now signals a live watcher and logs the request", async () => {
  await withFixture([], async (fixture) => {
    const absent = await watch(fixture, ["--poll-now"]);
    assert.equal(absent.code, 0, absent.stderr);
    assert.equal(absent.stdout, "no watcher running\n");
    assert.equal(existsSync(dailyLogPath(fixture)), false);

    liveWatcher(fixture);
    const signals = killer();
    const requested = await watch(fixture, ["--poll-now"], 1, { kill: signals.kill });
    assert.equal(requested.code, 0, requested.stderr);
    assert.equal(requested.stdout, "poll requested\n");
    assert.deepEqual(signals.calls, [[4242, "SIGUSR1"]]);
    assert.deepEqual(readableLog(fixture), ["2026-11-17T10:05:00Z watch poll requested (pid 4242)"]);
    assert.deepEqual(logRecords(fixture)[0]?.Attributes, {
      "event.name": "bridge.watch.poll.requested",
      "process.pid": 4242,
    });
  });
});

test("--poll-now rejects other options and reports signal failures as external", async () => {
  await withFixture([], async (fixture) => {
    for (const args of [
      ["--poll-now", "--json"],
      ["--poll-now", "--once"],
      ["--poll-now", "--stop"],
    ]) {
      const run = await watch(fixture, args);
      assert.equal(run.code, 1, args.join(" "));
      assert.match(run.stderr, /Usage: bridge watch/);
    }
    liveWatcher(fixture);
    const unreachable = await watch(fixture, ["--poll-now"], 1, { kill: killer("EACCES").kill });
    assert.equal(unreachable.code, 4);
    assert.match(unreachable.stderr, /cannot request a poll from the watcher/);
    assert.equal(existsSync(dailyLogPath(fixture)), false);
  });
});

test("signalWatcher sends a signal only to a live lock owner", async () => {
  await withFixture([], async (fixture) => {
    mkdirSync(fixture.state, { recursive: true });
    writeFileSync(lockPath(fixture), "4242\n");
    fixture.alive.add(4242);
    const signals: Array<{ processId: number; signal: NodeJS.Signals }> = [];
    const kill = (processId: number, signal: NodeJS.Signals): void => {
      signals.push({ processId, signal });
    };

    assert.equal(
      signalWatcher("SIGHUP", fixture.state, (processId) => fixture.alive.has(processId), kill),
      true,
    );
    assert.deepEqual(signals, [{ processId: 4242, signal: "SIGHUP" }]);
    fixture.alive.clear();
    assert.equal(
      signalWatcher("SIGHUP", fixture.state, (processId) => fixture.alive.has(processId), kill),
      false,
    );
    assert.equal(signals.length, 1);
  });
});

test("--stop without a live watcher succeeds and writes no log event", async () => {
  await withFixture([], async (fixture) => {
    const signals = killer();
    const missing = await watch(fixture, ["--stop"], 1, { kill: signals.kill });
    assert.equal(missing.code, 0, missing.stderr);
    assert.equal(missing.stdout, "no watcher running\n");
    mkdirSync(fixture.state, { recursive: true });
    writeFileSync(lockPath(fixture), "4242\n");
    const dead = await watch(fixture, ["--stop"], 1, { kill: signals.kill });
    assert.equal(dead.code, 0, dead.stderr);
    assert.equal(dead.stdout, "no watcher running\n");
    assert.deepEqual(signals.calls, []);
    assert.equal(existsSync(dailyLogPath(fixture)), false);
  });
});

test("--stop warns on a failed log append and still stops the watcher", async () => {
  await withFixture([], async (fixture) => {
    liveWatcher(fixture);
    mkdirSync(dailyLogPath(fixture));
    const signals = killer();
    const run = await watch(fixture, ["--stop"], 1, {
      kill: (processId, signal) => {
        signals.kill(processId, signal);
        fixture.alive.delete(processId);
      },
    });
    assert.equal(run.code, 0, run.stderr);
    assert.equal(run.stdout, "watcher stopped\n");
    assert.match(run.stderr, /warning: cannot write the log/);
    assert.deepEqual(signals.calls, [[4242, "SIGTERM"]]);
  });
});

test("--stop treats a kill that finds no process as stopped and another kill failure as external", async () => {
  await withFixture([], async (fixture) => {
    liveWatcher(fixture);
    const gone = killer("ESRCH");
    const stopped = await watch(fixture, ["--stop"], 1, {
      kill: (processId, signal) => {
        fixture.alive.delete(processId);
        gone.kill(processId, signal);
      },
    });
    assert.equal(stopped.code, 0, stopped.stderr);
    assert.equal(stopped.stdout, "watcher stopped\n");

    liveWatcher(fixture);
    const denied = killer("EPERM");
    const failed = await watch(fixture, ["--stop"], 1, { kill: denied.kill });
    assert.equal(failed.code, 4);
    assert.equal(failed.stdout, "");
    assert.match(failed.stderr, /cannot stop the watcher with process ID 4242: kill EPERM/);
    assert.deepEqual(denied.calls, [[4242, "SIGTERM"]]);
  });
});

test("--status and --stop run outside Herdr and herdr-core without any module or host tool", async () => {
  await withFixture([], async (fixture) => {
    const bare = {
      HERDR_ENV: undefined,
      HC_TERMINAL_ID: undefined,
      NAUTILUS_LOGBOOK: undefined,
      NAUTILUS_CHARTS: undefined,
      NAUTILUS_MACHINE: undefined,
      PATH: "",
    };
    const status = await watch(fixture, ["--status"], 1, { environment: bare });
    assert.equal(status.code, 0, status.stderr);
    assert.equal(status.stdout, "watcher off\ndelegation on\ndelegate untargeted off\n");
    const json = await watch(fixture, ["--status", "--json"], 1, { environment: bare });
    assert.equal(json.code, 0, json.stderr);
    assert.equal((JSON.parse(json.stdout) as Record<string, unknown>).watcher_running, false);

    const missing = await watch(fixture, ["--stop"], 1, { environment: bare });
    assert.equal(missing.code, 0, missing.stderr);
    assert.equal(missing.stdout, "no watcher running\n");
    liveWatcher(fixture);
    const signals = killer();
    const stopped = await watch(fixture, ["--stop"], 1, {
      environment: bare,
      kill: (processId, signal) => {
        signals.kill(processId, signal);
        fixture.alive.delete(processId);
      },
    });
    assert.equal(stopped.code, 0, stopped.stderr);
    assert.equal(stopped.stdout, "watcher stopped\n");
    assert.deepEqual(signals.calls, [[4242, "SIGTERM"]]);
    assert.deepEqual(fixture.runner.calls, []);
    assert.deepEqual(fixture.logbook.calls, []);
  });
});

// Start checks

async function assertRefused(fixture: Fixture, message: RegExp, code = 4): Promise<void> {
  const run = await watch(fixture);
  assert.equal(run.code, code);
  assert.match(run.stderr, message);
  assert.equal(run.stdout, "");
  assert.deepEqual(fixture.logbook.calls, []);
  assert.deepEqual(fixture.runner.commands("herdr", "worktree", "remove"), []);
}

test("refuses to start when it cannot read a prompt template", async () => {
  await withFixture([change()], async (fixture) => {
    const path = join(fixture.root, "missing-prompt.md");
    const run = await watch(fixture, [], 1, {
      readTemplates: () => {
        throw new Error(`cannot read the prompt template ${path}: permission denied`);
      },
    });

    assert.equal(run.code, 4);
    assert.equal(run.stdout, "");
    assert.match(run.stderr, new RegExp(`cannot read the prompt template ${path}: permission denied`));
    assert.deepEqual(fixture.logbook.calls, []);
    assert.equal(existsSync(lockPath(fixture)), false);
    assert.equal(existsSync(fixture.state), false);
  });
});

test("--once skips prompt reads while it starts the poll", async () => {
  await withFixture([], async (fixture) => {
    let read = false;
    const run = await watch(fixture, ["--once"], 1, {
      readTemplates: () => {
        read = true;
        throw new Error("must not read templates");
      },
    });

    assert.equal(run.code, 0, run.stderr);
    assert.equal(read, false);
    assert.match(run.lines[0], /watch started once/);
  });
});

test("refuses to start when it cannot read the Bridge version", async () => {
  for (const args of [[], ["--once"]]) {
    await withFixture([change()], async (fixture) => {
      const run = await watch(fixture, args, 1, {
        bridgeVersion: () => ({ error: "package.json is unreadable" }),
        readTemplates: () => assert.fail("template read followed a failed version check"),
      });

      assert.equal(run.code, 4);
      assert.equal(run.stdout, "");
      assert.match(run.stderr, /cannot read the Bridge version: package\.json is unreadable/);
      assert.deepEqual(fixture.logbook.calls, []);
      assert.equal(existsSync(lockPath(fixture)), false);
      assert.equal(existsSync(fixture.state), false);
    });
  }
});

test("logs a warning for each newer Bridge version and keeps polling", async () => {
  await withFixture([queued()], async (fixture) => {
    charted(fixture);
    const versions = ["2.8.3", "2.8.3", "2.8.4", "2.8.4", "2.8.5", "2.8.3"];
    const delegated: Delegated[] = [];
    const run = await watch(fixture, [], 5, {
      ...fakeDelegate(delegated),
      bridgeVersion: () => ({ version: versions.shift() ?? "2.8.3" }),
    });

    assert.equal(run.code, 0, run.stderr);
    assert.deepEqual(
      run.lines.filter((line) => line.includes("warning: the Bridge changed")),
      [
        "2026-11-17T10:05:00Z watch warning: the Bridge changed from 2.8.3 to 2.8.4 since this watcher started; restart it to use 2.8.4",
        "2026-11-17T10:05:00Z watch warning: the Bridge changed from 2.8.3 to 2.8.5 since this watcher started; restart it to use 2.8.5",
      ],
    );
    assert.deepEqual(
      delegated.map(({ changeId }) => changeId),
      ["NBR-0006"],
    );
    assert.equal(fixture.logbook.calls.filter(({ operation }) => operation === "list").length, 5);
  });
});

test("logs one Bridge version read warning while the failure lasts", async () => {
  await withFixture([], async (fixture) => {
    const versions = [
      { version: "2.8.3" },
      { error: "package.json is unreadable" },
      { error: "package.json is unreadable" },
      { version: "2.8.3" },
    ];
    const run = await watch(fixture, [], 3, {
      bridgeVersion: () => versions.shift() ?? { version: "2.8.3" },
    });

    assert.equal(run.code, 0, run.stderr);
    assert.deepEqual(
      run.lines.filter((line) => line.includes("warning: cannot read the Bridge version")),
      ["2026-11-17T10:05:00Z watch warning: cannot read the Bridge version: package.json is unreadable"],
    );
    assert.equal(fixture.logbook.calls.filter(({ operation }) => operation === "list").length, 3);
  });
});

test("refuses to start when neither gh nor glab is available", async () => {
  await withFixture([change()], async (fixture) => {
    fixture.runner.override = (command, args) => {
      if (command === "gh") return failed("spawnSync gh ENOENT");
      if (command === "glab" && args[0] === "auth") return failed("No token found for gitlab.com\nRun glab auth login");
      return undefined;
    };
    await assertRefused(
      fixture,
      /neither gh nor glab is available \(gh: spawnSync gh ENOENT; glab: No token found for gitlab\.com\)\. The watcher needs at least one of them logged in\./,
    );
  });
});

test("starts with one tool missing and logs one warning after the started line", async () => {
  const cases = [
    { tool: "glab", detail: "spawnSync glab ENOENT", hosts: "hosts other than github.com" },
    { tool: "gh", detail: "You are not logged into any GitHub hosts", hosts: "github.com" },
  ];
  for (const { tool, detail, hosts } of cases) {
    await withFixture([], async (fixture) => {
      fixture.runner.override = (command, args) =>
        command === tool && args[0] === "auth" ? failed(`${detail}\nmore`) : undefined;
      const run = await watch(fixture);
      assert.equal(run.code, 0, run.stderr);
      const warning = `watch warning: ${tool} is not available: ${detail}. Changes on ${hosts} are skipped until the watcher restarts.`;
      assert.match(run.lines[0], / watch started, /);
      assert.equal(run.lines[1].split(" ").slice(1).join(" "), warning);
      assert.equal(run.lines.filter((line) => line.includes(" warning: ")).length, 1);
      assert.deepEqual(readableLog(fixture), run.lines);
    });
  }
});

const TIMED_OUT = (tool: string): CommandResult => ({ code: 1, stdout: "", stderr: `spawnSync ${tool} ETIMEDOUT` });

test("both login checks have the host time limit", async () => {
  await withFixture([], async (fixture) => {
    const run = await watch(fixture);
    assert.equal(run.code, 0, run.stderr);
    const checks = fixture.runner.calls.filter(
      ({ command, args }) => (command === "gh" || command === "glab") && args.join(" ") === "auth status",
    );
    assert.deepEqual(
      checks.map(({ command, options }) => [command, options?.timeoutMs]),
      [
        ["gh", 60_000],
        ["glab", 60_000],
      ],
    );
    assert.equal(HOST_TIMEOUT_MS, 60_000);
  });
});

test("a timed-out gh login check counts as a failed check, with or without --once", async () => {
  for (const args of [[], ["--once"]]) {
    await withFixture([], async (fixture) => {
      fixture.runner.override = (command, commandArgs) =>
        command === "gh" && commandArgs[0] === "auth" ? TIMED_OUT("gh") : undefined;
      const run = await watch(fixture, args);
      assert.equal(run.code, 0, run.stderr);
      const until = args.length ? "" : " until the watcher restarts";
      const warning = `watch warning: gh is not available: spawnSync gh ETIMEDOUT. Changes on github.com are skipped${until}.`;
      assert.equal(
        run.lines.filter((line) => line.split(" ").slice(1).join(" ") === warning).length,
        1,
        args.join(" "),
      );
    });
  }
});

test("refuses to start when both login checks time out", async () => {
  await withFixture([change()], async (fixture) => {
    fixture.runner.override = (command, args) =>
      (command === "gh" || command === "glab") && args[0] === "auth" ? TIMED_OUT(command) : undefined;
    await assertRefused(
      fixture,
      /neither gh nor glab is available \(gh: spawnSync gh ETIMEDOUT; glab: spawnSync glab ETIMEDOUT\)/,
    );
  });
});

test("with both tools available, no warning follows the started line", async () => {
  await withFixture([], async (fixture) => {
    const run = await watch(fixture);
    assert.equal(run.code, 0, run.stderr);
    assert.match(run.lines[0], / watch started, /);
    assert.match(run.lines[1], / watch stopped$/);
  });
});

test("watch checks the Logbook version before its first Logbook call", async () => {
  await withFixture([change()], async (fixture) => {
    fixture.runner.override = (command, args) =>
      command === process.execPath && args[0]?.endsWith("/logbook.js") && args[1] === "--version"
        ? ok(JSON.stringify({ module: "logbook", version: "1.3.0" }))
        : undefined;
    const run = await watch(fixture, [], 1, { logbook: undefined });

    assert.equal(run.code, 4);
    assert.match(run.stderr, /1\.3\.0/);
    assert.match(run.stderr, /\^0\.1/);
    assert.match(run.stderr, /git pull && npm ci/);
    const calls = fixture.runner.calls.filter(
      (call) => call.command === process.execPath && call.args[0]?.endsWith("/logbook.js"),
    );
    assert.equal(calls.length, 1);
    assert.deepEqual(calls[0].args.slice(1), ["--version", "--json"]);
    assert.deepEqual(fixture.logbook.calls, []);
  });
});

test("watch refuses Logbook 1.1.x", async () => {
  await withFixture([change()], async (fixture) => {
    fixture.runner.override = (command, args) =>
      command === process.execPath && args[0]?.endsWith("/logbook.js") && args[1] === "--version"
        ? ok(JSON.stringify({ module: "logbook", version: "1.1.9" }))
        : undefined;
    const run = await watch(fixture, [], 1, { logbook: undefined });

    assert.equal(run.code, 4);
    assert.match(run.stderr, /version 1\.1\.9 is not supported/);
    assert.match(run.stderr, /Supported range is \^0\.1/);
    assert.deepEqual(fixture.logbook.calls, []);
  });
});

test("refuses to start without the Logbook", async () => {
  await withFixture([change()], async (fixture) => {
    await rm(fixture.logbookPath, { recursive: true });
    await assertRefused(fixture, /Logbook is required but was not found/);
    assert.equal(fixture.runner.calls.length, 0);
  });
});

test("refuses to start when herdr does not answer", async () => {
  await withFixture([change()], async (fixture) => {
    fixture.runner.override = (command) =>
      command === "herdr" ? failed("cannot connect to the herdr socket") : undefined;
    await assertRefused(fixture, /herdr does not answer: cannot connect/);
  });
});

test("refuses to start when the log cannot be opened", async () => {
  await withFixture([change()], async (fixture) => {
    mkdirSync(dailyLogPath(fixture), { recursive: true });
    await assertRefused(fixture, /cannot open the log/);
  });
});

test("refuses to start while another watcher runs, and names its process ID", async () => {
  await withFixture([change()], async (fixture) => {
    mkdirSync(fixture.state, { recursive: true });
    writeFileSync(lockPath(fixture), "4242\n");
    fixture.alive.add(4242);
    await assertRefused(fixture, /process ID 4242/, 3);
    assert.equal(readFileSync(lockPath(fixture), "utf8"), "4242\n");
  });
});

test("takes over the lock of a process that no longer runs, and logs it", async () => {
  await withFixture([], async (fixture) => {
    mkdirSync(fixture.state, { recursive: true });
    writeFileSync(lockPath(fixture), "4242\n");
    const run = await watch(fixture);
    assert.equal(run.code, 0, run.stderr);
    assert.match(run.lines[1], / watch took over the lock of process 4242, which no longer runs$/);
    assert.equal(existsSync(lockPath(fixture)), false);
  });
});

// Log and interrupt

test("every line has the log format, and the log file holds the pane's lines", async () => {
  await withFixture([change()], async (fixture) => {
    fixture.runner.host.set("feat/NBR-0006-sample", [gh("OPEN")]);
    const run = await watch(fixture);
    assert.equal(run.code, 0, run.stderr);
    assert.ok(run.lines.length >= 3);
    for (const line of run.lines) assert.match(line, LINE);
    assert.equal(run.lines[1], `2026-11-17T10:05:00Z NBR-0006 open ${URL_ONE}`);
    assert.deepEqual(readableLog(fixture), run.lines);
  });
});

test("start cleanup keeps the 14 newest days of .jsonl and .log files and leaves unrelated files", async () => {
  await withFixture([], async (fixture) => {
    mkdirSync(fixture.state, { recursive: true });
    const names = Array.from({ length: 20 }, (_, index) => {
      const date = new Date(Date.UTC(2026, 10, 17 - index)).toISOString().slice(0, 10);
      return [`watch-${date}.jsonl`, `watch-${date}.log`];
    });
    for (const name of names.flat()) writeFileSync(join(fixture.state, name), "old log\n");
    writeFileSync(join(fixture.state, "notes.txt"), "keep\n");
    writeFileSync(join(fixture.state, "watch.log"), "2026-10-01T00:00:00Z watch started\n");

    const run = await watch(fixture);

    assert.equal(run.code, 0, run.stderr);
    const remaining = readdirSync(fixture.state)
      .filter((name) => /^watch-\d{4}-\d{2}-\d{2}\.(jsonl|log)$/.test(name))
      .sort();
    assert.deepEqual(remaining, names.slice(0, 14).flat().sort());
    assert.equal(readFileSync(join(fixture.state, "notes.txt"), "utf8"), "keep\n");
    assert.equal(readFileSync(join(fixture.state, "watch.log"), "utf8"), "2026-10-01T00:00:00Z watch started\n");
  });
});

test("the watcher switches daily logs at UTC midnight and deletes the newly expired file", async () => {
  const first = change();
  const second = change({ id: "NBR-0007", branch: "feat/NBR-0007-other" });
  await withFixture([first, second], async (fixture) => {
    mkdirSync(fixture.state, { recursive: true });
    writeFileSync(dailyLogPath(fixture, "2026-11-07"), "old\n");
    writeFileSync(join(fixture.state, "notes.txt"), "keep\n");
    fixture.runner.host.set("feat/NBR-0006-sample", [gh("OPEN")]);
    fixture.runner.host.set("feat/NBR-0007-other", [gh("OPEN")]);
    const times = [
      "2026-11-20T23:59:57Z",
      "2026-11-20T23:59:58Z",
      "2026-11-20T23:59:59Z",
      "2026-11-21T00:00:00Z",
      "2026-11-21T00:00:01Z",
    ].map((value) => new Date(value));
    let index = 0;

    const run = await watch(fixture, [], 1, { now: () => times[Math.min(index++, times.length - 1)] });

    assert.equal(run.code, 0, run.stderr);
    const yesterday = readableLog(fixture, "2026-11-20").join("\n");
    const today = readableLog(fixture, "2026-11-21").join("\n");
    assert.match(yesterday, /2026-11-20T23:59:58Z watch started/);
    assert.doesNotMatch(yesterday, /NBR-0006 open/);
    assert.match(today, /2026-11-21T00:00:00Z NBR-0006 open/);
    assert.match(today, /2026-11-21T00:00:01Z NBR-0007 open/);
    assert.match(today, /2026-11-21T00:00:01Z watch stopped/);
    assert.equal(existsSync(dailyLogPath(fixture, "2026-11-07")), false);
    assert.equal(readFileSync(join(fixture.state, "notes.txt"), "utf8"), "keep\n");
  });
});

test("a failed daily-log deletion is logged as a warning and polling continues", async () => {
  await withFixture([change()], async (fixture) => {
    mkdirSync(fixture.state, { recursive: true });
    const expired = dailyLogPath(fixture, "2026-11-01");
    writeFileSync(expired, "old\n");
    const run = await watch(fixture, [], 2, {
      deleteFile: () => {
        throw new Error("permission denied");
      },
    });

    assert.equal(run.code, 0, run.stderr);
    assert.equal(
      run.lines.filter((line) => line.includes("warning: cannot delete expired log watch-2026-11-01.jsonl")).length,
      1,
    );
    assert.equal(fixture.runner.commands("gh", "pr").length, 2);
    assert.equal(existsSync(expired), true);
  });
});

test("SIGINT logs stopped, removes the lock, and exits with code 0", async () => {
  await withFixture([], async (fixture) => {
    const run = await watch(fixture);
    assert.equal(run.code, 0);
    assert.match(run.lines.at(-1)!, / watch stopped$/);
    assert.equal(existsSync(lockPath(fixture)), false);
  });
});

test("an interrupt during a poll abandons the rest of the poll", async () => {
  const first = change();
  const second = change({ id: "NBR-0007", branch: "feat/NBR-0007-other" });
  await withFixture([first, second], async (fixture) => {
    let handler: ((signal: string) => void) | undefined;
    fixture.runner.override = (command, args) => {
      if (command === "gh" && args[0] === "pr") handler?.("SIGTERM");
      return undefined;
    };
    let stdout = "";
    const code = await runWatch([], {
      runner: fixture.runner,
      environment: {
        HERDR_ENV: "1",
        NAUTILUS_LOGBOOK: fixture.logbookPath,
        NAUTILUS_HOME: fixture.root,
        XDG_STATE_HOME: join(fixture.root, "state"),
      },
      homeDirectory: fixture.root,
      logbook: fixture.logbook,
      sleep: async () => assert.fail("no sleep after an interrupt"),
      onSignal: (listener) => {
        handler = listener;
        return () => undefined;
      },
      isAlive: () => false,
      stdout: (text) => {
        stdout += text;
      },
      stderr: () => undefined,
    });
    assert.equal(code, 0);
    assert.equal(fixture.runner.commands("gh", "pr").length, 1);
    assert.match(stdout, / watch stopped\n$/);
    assert.equal(existsSync(lockPath(fixture)), false);
  });
});

// Refresh

test("a merged merge request with approved documents is recorded and marked done in one line", async () => {
  await withFixture([change()], async (fixture) => {
    fixture.runner.host.set("feat/NBR-0006-sample", [gh("MERGED")]);
    const run = await watch(fixture);
    assert.equal(run.code, 0, run.stderr);
    assert.deepEqual(writes(fixture), ["record", "done"]);
    assert.deepEqual(changeLines(run, "NBR-0006"), [`merged ${URL_ONE}, marked done`]);
  });
});

test("an open merge request is recorded only", async () => {
  await withFixture([change()], async (fixture) => {
    fixture.runner.host.set("feat/NBR-0006-sample", [gh("OPEN")]);
    const run = await watch(fixture);
    assert.deepEqual(writes(fixture), ["record"]);
    assert.deepEqual(changeLines(run, "NBR-0006"), [`open ${URL_ONE}`]);
    assert.equal(fixture.logbook.changes[0].documents.spec, "approved");
  });
});

test("a closed merge request is recorded and logged, and the change is neither done nor cleaned up", async () => {
  await withFixture([change({ mergeRequest: URL_ONE, mergeRequestStatus: "open" })], async (fixture) => {
    fixture.runner.host.set("feat/NBR-0006-sample", [gh("CLOSED")]);
    const run = await watch(fixture, [], 2);
    assert.equal(run.code, 0, run.stderr);
    assert.deepEqual(writes(fixture), ["record"]);
    assert.deepEqual(changeLines(run, "NBR-0006"), [`closed ${URL_ONE}`]);
    assert.equal(fixture.logbook.changes[0].documents.spec, "approved");
    assert.deepEqual(fixture.runner.commands("herdr", "worktree"), []);
  });
});

test("an unchanged change logs nothing", async () => {
  await withFixture([change({ mergeRequest: URL_ONE, mergeRequestStatus: "open" })], async (fixture) => {
    fixture.runner.host.set("feat/NBR-0006-sample", [gh("OPEN")]);
    const run = await watch(fixture, [], 2);
    assert.deepEqual(writes(fixture), []);
    assert.deepEqual(changeLines(run, "NBR-0006"), []);
    assert.equal(fixture.runner.commands("gh", "pr").length, 2);
  });
});

test("refreshes only approved changes with a branch", async () => {
  const noBranch = change({ id: "NBR-0007", branch: null, remote: null });
  const draft = change({
    id: "NBR-0008",
    branch: "feat/NBR-0008",
    documents: { spec: "draft", plan: "draft", tasks: "draft" },
  });
  await withFixture([change(), noBranch, draft], async (fixture) => {
    await watch(fixture);
    assert.deepEqual(
      fixture.runner.commands("gh", "pr").map((args) => args[args.indexOf("--head") + 1]),
      ["feat/NBR-0006-sample"],
    );
  });
});

test("the watcher refreshes its own claims and unclaimed changes only", async () => {
  const own = change({ claimedBy: "laptop-1" });
  const other = change({ id: "NBR-0007", branch: "feat/NBR-0007-other", claimedBy: "laptop-2" });
  const unclaimed = change({ id: "NBR-0008", branch: "feat/NBR-0008-free", claimedBy: null });
  await withFixture([own, other, unclaimed], async (fixture) => {
    fixture.runner.host.set(own.branch!, [gh("OPEN")]);
    fixture.runner.host.set(unclaimed.branch!, [gh("OPEN")]);

    const run = await watch(fixture);

    assert.equal(run.code, 0, run.stderr);
    assert.deepEqual(
      fixture.runner.commands("gh", "pr").map((args) => args[args.indexOf("--head") + 1]),
      [own.branch, unclaimed.branch],
    );
    assert.deepEqual(logbookCallsFor(fixture, other.id), []);
    assert.deepEqual(changeLines(run, other.id), []);
    assert.deepEqual(writes(fixture), ["record", "record"]);
  });
});

// One missing host tool

const GITLAB = "git@gitlab.example:group/demo.git";
const URL_GITLAB = "https://gitlab.example/group/demo/-/merge_requests/3";

function glab(state: string, draft = false): Record<string, unknown> {
  return {
    web_url: URL_GITLAB,
    state,
    draft,
    created_at: "2026-11-12T10:00:00Z",
    source_project_id: 1,
    target_project_id: 1,
    sha: SHA,
    target_branch: "main",
  };
}

// Fails the start check of `tool` and answers glab mr list with a merged
// merge request.
function withoutTool(fixture: Fixture, tool: "gh" | "glab"): void {
  fixture.runner.override = (command, args) => {
    if (command === tool && args[0] === "auth") return failed(`spawnSync ${tool} ENOENT`);
    if (command === "glab" && args[0] === "mr") return ok(JSON.stringify([glab("merged")]));
    return undefined;
  };
}

function logbookCallsFor(fixture: Fixture, id: string): string[] {
  return fixture.logbook.calls.filter((call) => JSON.stringify(call).includes(id)).map(({ operation }) => operation);
}

test("with glab missing, a github.com change is served and a GitLab change is left untouched", async () => {
  const github = change();
  const gitlab = change({ id: "NBR-0007", branch: "feat/NBR-0007-other", remote: GITLAB });
  await withFixture([github, gitlab], async (fixture) => {
    withoutTool(fixture, "glab");
    fixture.runner.host.set("feat/NBR-0006-sample", [gh("MERGED")]);
    const run = await watch(fixture, [], 2);
    assert.equal(run.code, 0, run.stderr);
    assert.match(run.lines[1], / watch warning: glab is not available: spawnSync glab ENOENT\. /);
    assert.deepEqual(changeLines(run, "NBR-0006"), [`merged ${URL_ONE}, marked done`]);
    assert.equal(fixture.logbook.changes.find((item) => item.id === "NBR-0006")?.documents.spec, "done");
    assert.deepEqual(changeLines(run, "NBR-0007"), []);
    assert.deepEqual(logbookCallsFor(fixture, "NBR-0007"), []);
    assert.deepEqual(
      fixture.runner.commands("glab").filter((args) => args[0] !== "auth"),
      [],
    );
    assert.equal(fixture.logbook.changes.find((item) => item.id === "NBR-0007")?.documents.spec, "approved");
  });
});

test("with gh missing, a GitLab change is served and a github.com change is left untouched", async () => {
  const github = change();
  const gitlab = change({ id: "NBR-0007", branch: "feat/NBR-0007-other", remote: GITLAB });
  await withFixture([github, gitlab], async (fixture) => {
    withoutTool(fixture, "gh");
    const run = await watch(fixture, [], 2);
    assert.equal(run.code, 0, run.stderr);
    assert.match(
      run.lines[1],
      / watch warning: gh is not available: spawnSync gh ENOENT\. Changes on github\.com are skipped /,
    );
    assert.deepEqual(changeLines(run, "NBR-0007"), [`merged ${URL_GITLAB}, marked done`]);
    assert.equal(fixture.logbook.changes.find((item) => item.id === "NBR-0007")?.documents.spec, "done");
    assert.deepEqual(changeLines(run, "NBR-0006"), []);
    assert.deepEqual(logbookCallsFor(fixture, "NBR-0006"), []);
    assert.deepEqual(
      fixture.runner.commands("gh").filter((args) => args[0] !== "auth"),
      [],
    );
  });
});

test("a remote of unknown form is still noted when a tool is missing", async () => {
  await withFixture([change({ remote: "not a remote" })], async (fixture) => {
    withoutTool(fixture, "glab");
    const run = await watch(fixture, [], 2);
    assert.equal(run.code, 0, run.stderr);
    assert.deepEqual(changeLines(run, "NBR-0006"), ["skipped: the recorded remote has an unknown form: not a remote"]);
  });
});

// Errors

test("a failing gh call is retried for its host, and the watcher keeps running", async () => {
  await withFixture([change()], async (fixture) => {
    fixture.runner.host.set("feat/NBR-0006-sample", { error: "HTTP 401: Bad credentials" });
    const run = await watch(fixture, [], 5);
    assert.equal(run.code, 0, run.stderr);
    // The clock stands still, so later polls wait for the host's backoff.
    assert.deepEqual(changeLines(run, "NBR-0006"), [
      "skipped: github.com is failing: gh pr list failed: HTTP 401: Bad credentials",
    ]);
    assert.equal(fixture.runner.commands("gh", "pr").length, 1);
    assert.equal(
      run.lines
        .filter((line) => line.split(" ")[1] === "github.com")
        .map((line) => line.split(" ").slice(2).join(" "))[0],
      "retrying: gh pr list failed: HTTP 401: Bad credentials (attempt 1, next in 5m)",
    );
    assert.match(run.lines.at(-1)!, / watch stopped$/);
    assert.equal(existsSync(lockPath(fixture)), false);
  });
});

test("a failing glab call stops the watcher", async () => {
  await withFixture([change({ remote: "git@gitlab.example:group/demo.git" })], async (fixture) => {
    fixture.runner.override = (command, args) =>
      command === "glab" && args[0] === "mr" ? failed("401 Unauthorized") : undefined;
    const run = await watch(fixture);
    assert.equal(run.code, 4);
    assert.deepEqual(changeLines(run, "NBR-0006"), ["error: glab mr list failed: 401 Unauthorized"]);
    assert.equal(existsSync(lockPath(fixture)), false);
  });
});

test("a failing logbook done is retried for its change", async () => {
  await withFixture([change()], async (fixture) => {
    fixture.runner.host.set("feat/NBR-0006-sample", [gh("MERGED")]);
    fixture.logbook.failures.done = "Logbook done failed: refused";
    const run = await watch(fixture);
    assert.equal(run.code, 0, run.stderr);
    assert.deepEqual(changeLines(run, "NBR-0006"), ["retrying: Logbook done failed: refused (attempt 1, next in 5m)"]);
    assert.equal(existsSync(lockPath(fixture)), false);
  });
});

test("a failing logbook list is retried for the whole watcher", async () => {
  await withFixture([change()], async (fixture) => {
    fixture.logbook.failures.list = "Logbook list failed: broken";
    const run = await watch(fixture);
    assert.equal(run.code, 0, run.stderr);
    assert.ok(
      run.lines.some((line) => line.endsWith(" watch retrying: Logbook list failed: broken (attempt 1, next in 5m)")),
    );
  });
});

test("a Logbook sync warning is logged and the poll goes on", async () => {
  const other = change({ id: "NBR-0007", branch: "feat/NBR-0007-other" });
  await withFixture([change(), other], async (fixture) => {
    fixture.runner.host.set("feat/NBR-0006-sample", [gh("OPEN")]);
    fixture.runner.host.set("feat/NBR-0007-other", [gh("OPEN")]);
    fixture.logbook.syncWarnings.record = ["changes: push failed"];
    const run = await watch(fixture);
    assert.equal(run.code, 0, run.stderr);
    assert.deepEqual(changeLines(run, "NBR-0006"), ["warning: changes: push failed", `open ${URL_ONE}`]);
    assert.deepEqual(changeLines(run, "NBR-0007"), ["warning: changes: push failed", `open ${URL_ONE}`]);
  });
});

// Retries (ADR 0021)

const MINUTE = 60 * 1000;

function failRecord(fixture: Fixture, id: string, failure: { error: string; code?: string }): void {
  const record = fixture.logbook.record.bind(fixture.logbook);
  fixture.logbook.record = async (changeId, fields) => {
    if (changeId !== id) return record(changeId, fields);
    fixture.logbook.calls.push({ operation: "record", changeId, fields });
    return {
      ok: false,
      error: failure.error,
      warnings: [],
      ...(failure.code ? { failure: moduleError(failure.code, failure.error) } : {}),
    };
  };
}

function statePath(fixture: Fixture): string {
  return join(fixture.state, "watcher-state.json");
}

function readState(fixture: Fixture): WatcherState | undefined {
  return existsSync(statePath(fixture))
    ? (JSON.parse(readFileSync(statePath(fixture), "utf8")) as WatcherState)
    : undefined;
}

test("a retried failure keeps the watcher running and logs one retrying line per attempt", async () => {
  await withFixture([change()], async (fixture) => {
    fixture.runner.host.set(BRANCH, { error: "HTTP 502: Bad Gateway" });
    const run = await watch(fixture, [], 4, {}, clock());
    assert.equal(run.code, 0, run.stderr);
    assert.deepEqual(
      run.lines.filter((line) => line.split(" ")[1] === "github.com").map((line) => line.split(" ").slice(2).join(" ")),
      [
        "retrying: gh pr list failed: HTTP 502: Bad Gateway (attempt 1, next in 5m)",
        "retrying: gh pr list failed: HTTP 502: Bad Gateway (attempt 2, next in 10m)",
        "retrying: gh pr list failed: HTTP 502: Bad Gateway (attempt 3, next in 15m)",
      ],
    );
    // The third poll waits for the host's backoff.
    assert.equal(fixture.runner.commands("gh", "pr").length, 3);
    assert.match(run.lines.at(-1)!, / watch stopped$/);
  });
});

test("each stop failure logs the error, removes the lock, and exits with 4, or 1 for usage", async () => {
  const cases: Array<[string, number]> = [
    ["unauthenticated", 4],
    ["usage", 1],
    ["module-version-unsupported", 4],
    ["logbook-unavailable", 4],
    ["unsupported-runtime", 4],
  ];
  for (const [code, exitCode] of cases) {
    await withFixture([change(), change({ id: "NBR-0007", branch: "feat/NBR-0007-other" })], async (fixture) => {
      fixture.runner.host.set(BRANCH, [gh("OPEN")]);
      fixture.runner.host.set("feat/NBR-0007-other", [gh("OPEN")]);
      failRecord(fixture, "NBR-0006", { error: `Logbook record failed: ${code}`, code });
      const run = await watch(fixture, [], 3);
      assert.equal(run.code, exitCode, code);
      assert.deepEqual(changeLines(run, "NBR-0006"), [`error: Logbook record failed: ${code}`], code);
      assert.match(run.lines.at(-1)!, / watch stopped on an error$/, code);
      assert.equal(existsSync(lockPath(fixture)), false, code);
    });
  }
});

test("gh exit code 4 stops the watcher as unauthenticated", async () => {
  await withFixture([change()], async (fixture) => {
    fixture.runner.override = (command, args) =>
      command === "gh" && args[0] === "pr"
        ? { code: 4, stdout: "", stderr: "To get started with GitHub CLI, please run:  gh auth login" }
        : undefined;
    const run = await watch(fixture, [], 3);
    assert.equal(run.code, 4);
    assert.deepEqual(changeLines(run, "NBR-0006"), [
      "error: gh pr list failed: To get started with GitHub CLI, please run:  gh auth login",
    ]);
    assert.match(run.lines.at(-1)!, / watch stopped on an error$/);
    assert.equal(existsSync(lockPath(fixture)), false);
  });
});

test("each skip failure notes the change once and carries on", async () => {
  for (const code of ["repository-unavailable", "entry-not-found"]) {
    const other = change({ id: "NBR-0007", branch: "feat/NBR-0007-other" });
    await withFixture([change(), other], async (fixture) => {
      fixture.runner.host.set(BRANCH, [gh("OPEN")]);
      fixture.runner.host.set("feat/NBR-0007-other", [gh("OPEN")]);
      failRecord(fixture, "NBR-0006", { error: `Logbook record failed: ${code}`, code });
      const run = await watch(fixture, [], 2, {}, clock());
      assert.equal(run.code, 0, run.stderr);
      assert.deepEqual(changeLines(run, "NBR-0006"), [`skipped: Logbook record failed: ${code}`], code);
      assert.deepEqual(changeLines(run, "NBR-0007"), [`open ${URL_ONE}`], code);
    });
  }
});

test("a failed record of one change leaves the next change recorded and done, and retries on its own backoff", async () => {
  const other = change({ id: "NBR-0007", branch: "feat/NBR-0007-other" });
  await withFixture([change(), other], async (fixture) => {
    fixture.runner.host.set(BRANCH, [gh("OPEN")]);
    fixture.runner.host.set("feat/NBR-0007-other", [gh("MERGED")]);
    failRecord(fixture, "NBR-0006", { error: "Logbook record failed: push failed" });
    const run = await watch(fixture, [], 4, {}, clock());
    assert.equal(run.code, 0, run.stderr);
    assert.deepEqual(changeLines(run, "NBR-0007"), [`merged ${URL_ONE}, marked done`]);
    assert.equal(fixture.logbook.changes.find((item) => item.id === "NBR-0007")?.documents.spec, "done");
    // Polls at 0, 5, 10, and 15 minutes: tried at 0, 5, and 15.
    assert.deepEqual(changeLines(run, "NBR-0006"), [
      "retrying: Logbook record failed: push failed (attempt 1, next in 5m)",
      "retrying: Logbook record failed: push failed (attempt 2, next in 10m)",
      "retrying: Logbook record failed: push failed (attempt 3, next in 15m)",
    ]);
    assert.equal(
      fixture.logbook.calls.filter(({ operation, changeId }) => operation === "record" && changeId === "NBR-0006")
        .length,
      3,
    );
  });
});

test("a failing host skips its other changes in the poll, and other hosts carry on", async () => {
  const second = change({ id: "NBR-0007", branch: "feat/NBR-0007-other" });
  const gitlab = change({ id: "NBR-0008", branch: "feat/NBR-0008-lab", remote: GITLAB });
  await withFixture([change(), second, gitlab], async (fixture) => {
    fixture.runner.host.set(BRANCH, { error: "HTTP 502: Bad Gateway" });
    fixture.runner.host.set("feat/NBR-0007-other", [gh("OPEN")]);
    fixture.runner.host.set("feat/NBR-0008-lab", [glab("opened")]);
    const run = await watch(fixture);
    assert.equal(run.code, 0, run.stderr);
    assert.equal(fixture.runner.commands("gh", "pr").length, 1);
    assert.deepEqual(changeLines(run, "NBR-0007"), [
      "skipped: github.com is failing: gh pr list failed: HTTP 502: Bad Gateway",
    ]);
    assert.deepEqual(changeLines(run, "NBR-0008"), [`open ${URL_GITLAB}`]);
    assert.deepEqual(logbookCallsFor(fixture, "NBR-0007"), []);
  });
});

test("a host recovers once its call succeeds, and logs it once", async () => {
  await withFixture([change()], async (fixture) => {
    let calls = 0;
    fixture.runner.override = (command, args) => {
      if (command !== "gh" || args[0] !== "pr") return undefined;
      calls += 1;
      return calls === 1 ? failed("HTTP 502: Bad Gateway") : ok(JSON.stringify([gh("OPEN")]));
    };
    const run = await watch(fixture, [], 3, {}, clock());
    assert.equal(run.code, 0, run.stderr);
    assert.deepEqual(
      run.lines.filter((line) => line.split(" ")[1] === "github.com").map((line) => line.split(" ").slice(2).join(" ")),
      ["retrying: gh pr list failed: HTTP 502: Bad Gateway (attempt 1, next in 5m)", "recovered after 1 attempt"],
    );
    assert.deepEqual(changeLines(run, "NBR-0006"), [`open ${URL_ONE}`]);
  });
});

function watcherLines(run: Run): string[] {
  return run.lines.filter((line) => line.split(" ")[1] === "watch").map((line) => line.split(" ").slice(2).join(" "));
}

test("a Logbook list warning is logged without a change, once over polls, and again after a poll without it", async () => {
  await withFixture([change()], async (fixture) => {
    fixture.runner.host.set(BRANCH, [gh("OPEN")]);
    fixture.logbook.readWarnings.list = ["X"];
    let sleeps = 0;
    const run = await watch(
      fixture,
      [],
      7,
      {},
      clock("2026-11-17T10:00:00Z", () => {
        sleeps += 1;
        fixture.logbook.readWarnings.list = sleeps === 5 ? [] : ["X"];
      }),
    );
    assert.equal(run.code, 0, run.stderr);
    assert.equal(watcherLines(run).filter((line) => line === "warning: X").length, 2);
    assert.equal(run.lines.filter((line) => line.includes("warning: X") && line.split(" ")[1] !== "watch").length, 0);
  });
});

test("a failing Logbook list that wrote a warning logs the warning and the error", async () => {
  await withFixture([change()], async (fixture) => {
    fixture.logbook.failures.list = "Logbook list failed: broken";
    fixture.logbook.readWarnings.list = ["X"];
    const run = await watch(fixture, [], 1);
    assert.equal(run.code, 0, run.stderr);
    const lines = watcherLines(run);
    assert.ok(lines.includes("warning: X"), lines.join("\n"));
    assert.ok(
      lines.some((line) => line.startsWith("retrying: Logbook list failed: broken")),
      lines.join("\n"),
    );
  });
});

test("a refresh show warning is logged for its change", async () => {
  const merged = change({ mergeRequest: URL_ONE, mergeRequestStatus: "open" });
  await withFixture([merged], async (fixture) => {
    fixture.runner.host.set(BRANCH, [gh("MERGED")]);
    fixture.logbook.readWarnings.show = ["Y"];
    const run = await watch(fixture, [], 1);
    assert.equal(run.code, 0, run.stderr);
    assert.ok(changeLines(run, "NBR-0006").includes("warning: Y"), run.lines.join("\n"));
  });
});

test("a failing logbook list is retried with backoff, and the state file's watcher entry clears on recovery", async () => {
  await withFixture([change()], async (fixture) => {
    fixture.runner.host.set(BRANCH, [gh("OPEN")]);
    const list = fixture.logbook.list.bind(fixture.logbook);
    let lists = 0;
    fixture.logbook.list = async (options) => {
      lists += 1;
      if (lists <= 2) return { ok: false, error: "Logbook list failed: broken", warnings: [] };
      return list(options);
    };
    const snapshots: Array<WatcherState | undefined> = [];
    const time = clock("2026-11-17T10:00:00Z", () => snapshots.push(readState(fixture)));
    const run = await watch(fixture, [], 3, {}, time);
    assert.equal(run.code, 0, run.stderr);
    assert.deepEqual(
      run.lines
        .filter((line) => line.split(" ")[1] === "watch")
        .map((line) => line.split(" ").slice(2).join(" "))
        .slice(1),
      [
        "retrying: Logbook list failed: broken (attempt 1, next in 5m)",
        "retrying: Logbook list failed: broken (attempt 2, next in 10m)",
        "recovered after 2 attempts",
        "stopped",
      ],
    );
    assert.deepEqual(time.waits, [5 * MINUTE, 10 * MINUTE, 5 * MINUTE]);
    assert.deepEqual(snapshots[1]?.watcher, {
      class: "retry",
      reason: "Logbook list failed: broken",
      since: "2026-11-17T10:00:00.000Z",
      attempts: 2,
      nextTry: "2026-11-17T10:15:00.000Z",
    });
    assert.equal(snapshots[2]?.watcher, undefined);
    assert.deepEqual(changeLines(run, "NBR-0006"), [`open ${URL_ONE}`]);
    // A clean stop removes the state file.
    assert.equal(readState(fixture), undefined);
  });
});

test("retry waits use the new interval after settings reload", async () => {
  await withFixture([change()], async (fixture) => {
    const list = fixture.logbook.list.bind(fixture.logbook);
    let lists = 0;
    fixture.logbook.list = async (options) => {
      lists += 1;
      if (lists <= 2) return { ok: false, error: "Logbook list failed: broken", warnings: [] };
      return list(options);
    };
    let interval = 300;
    const time = clock("2026-11-17T10:00:00Z");
    const readSettings = (): SettingsRead => ({
      path: "settings.json",
      settings: {
        trustRepository: false,
        maxAgents: 3,
        maxReviews: 1,
        interval,
        harnessType: "pi",
        harnessModel: "default",
        delegateUntargeted: false,
      },
      defaults: {
        maxAgents: false,
        maxReviews: false,
        interval: false,
        harnessType: false,
        harnessModel: false,
        delegateUntargeted: false,
      },
      warnings: [],
    });
    const waits: number[] = [];
    let sleeps = 0;
    const sleep = async (milliseconds: number): Promise<void> => {
      waits.push(milliseconds);
      sleeps += 1;
      if (sleeps === 1) {
        interval = 60;
        time.advance(30_000);
        time.emitSignal?.("SIGHUP");
      } else {
        time.advance(milliseconds);
        if (sleeps === 3) time.emitSignal?.("SIGINT");
      }
    };
    const run = await watch(fixture, [], 3, { readSettings, sleep }, time);

    assert.equal(run.code, 0, run.stderr);
    assert.deepEqual(waits, [300_000, 60_000, 120_000]);
    assert.equal(lists, 2);
  });
});

test("the state file lists failing changes and hosts, and stays after a stop on an error", async () => {
  const other = change({ id: "NBR-0007", branch: "feat/NBR-0007-other" });
  await withFixture([change(), other], async (fixture) => {
    fixture.runner.host.set(BRANCH, [gh("OPEN")]);
    fixture.runner.host.set("feat/NBR-0007-other", { error: "HTTP 502: Bad Gateway" });
    let records = 0;
    fixture.logbook.record = async () => {
      records += 1;
      if (records === 1) return { ok: false, error: "Logbook record failed: push failed", warnings: [] };
      return {
        ok: false,
        error: "Logbook record failed: login",
        failure: bridgeError("unauthenticated", "Logbook record failed: login"),
        warnings: [],
      };
    };
    const snapshots: Array<WatcherState | undefined> = [];
    const run = await watch(
      fixture,
      [],
      3,
      {},
      clock("2026-11-17T10:00:00Z", () => snapshots.push(readState(fixture))),
    );
    assert.equal(run.code, 4);
    assert.deepEqual(snapshots[0]?.changes, {
      "NBR-0006": {
        class: "retry",
        reason: "Logbook record failed: push failed",
        since: "2026-11-17T10:00:00.000Z",
        attempts: 1,
        nextTry: "2026-11-17T10:05:00.000Z",
      },
    });
    assert.deepEqual(Object.keys(snapshots[0]?.hosts ?? {}), ["github.com"]);
    assert.equal(snapshots[0]?.hosts["github.com"].reason, "gh pr list failed: HTTP 502: Bad Gateway");
    assert.ok(readState(fixture), "the state file stays after a stop on an error");
  });
});

test("a remote of unknown form is logged once over two polls and skipped", async () => {
  const other = change({ id: "NBR-0007", branch: "feat/NBR-0007-other" });
  await withFixture([change({ remote: "not a remote" }), other], async (fixture) => {
    fixture.runner.host.set("feat/NBR-0007-other", [gh("OPEN")]);
    const run = await watch(fixture, [], 2);
    assert.equal(run.code, 0, run.stderr);
    assert.deepEqual(changeLines(run, "NBR-0006"), ["skipped: the recorded remote has an unknown form: not a remote"]);
    assert.deepEqual(changeLines(run, "NBR-0007"), [`open ${URL_ONE}`]);
  });
});

// Cleanup

const REPO = "/work/demo";
const WORKTREE = "/home/owner/.herdr/worktrees/demo/feat-nbr-0006-sample";
const BRANCH = "feat/NBR-0006-sample";

function doneChange(overrides: Partial<Change> = {}): Change {
  return change({
    documents: { spec: "done", plan: "approved", tasks: "approved" },
    mergeRequest: URL_ONE,
    mergeRequestStatus: "merged",
    ...overrides,
  });
}

// A done change whose worktree is on this machine, found through Charts.
function local(fixture: Fixture, worktree: Partial<Worktree> = {}): void {
  makeChartsAvailable(fixture);
  fixture.runner.charts.set("demo", { id: "demo", local_path: REPO, local_path_status: "ok" });
  fixture.runner.worktrees.set(REPO, [
    { branch: "main", path: REPO, linked: false, workspace: "w1" },
    { branch: BRANCH, path: WORKTREE, linked: true, workspace: "wK", ...worktree },
  ]);
  fixture.runner.host.set(BRANCH, [gh("MERGED")]);
}

function removals(fixture: Fixture): string[][] {
  return fixture.runner.commands("herdr", "worktree", "remove");
}

function branchDeletions(fixture: Fixture): string[][] {
  return fixture.runner.commands("git").filter((args) => args[2] === "branch");
}

function remoteRefCalls(fixture: Fixture): string[][] {
  return fixture.runner
    .commands("git")
    .filter(
      (args) =>
        args[2] === "ls-remote" ||
        args[2] === "update-ref" ||
        (args[2] === "fetch" && args[4]?.startsWith("refs/heads/")),
    );
}

function remoteRefTimeouts(fixture: Fixture): Array<number | undefined> {
  return fixture.runner.calls
    .filter(
      ({ command, args }) =>
        command === "git" && (args[2] === "ls-remote" || (args[2] === "fetch" && args[4]?.startsWith("refs/heads/"))),
    )
    .map(({ options }) => options?.timeoutMs);
}

function assertNoForce(fixture: Fixture): void {
  assert.ok(fixture.runner.calls.every((call) => !call.args.includes("--force")));
}

function assertKept(fixture: Fixture): void {
  assert.deepEqual(removals(fixture), []);
  assert.deepEqual(branchDeletions(fixture), []);
}

test("a change done before the start with a clean, pushed worktree is cleaned up on the first poll", async () => {
  await withFixture([doneChange({ claimedBy: "laptop-2" })], async (fixture) => {
    local(fixture);
    const run = await watch(fixture);
    assert.equal(run.code, 0, run.stderr);
    assert.deepEqual(changeLines(run, "NBR-0006"), [`cleaned up ${WORKTREE}`]);
    const remove = fixture.runner.calls.findIndex((call) => call.command === "herdr" && call.args[1] === "remove");
    const deletion = fixture.runner.calls.findIndex((call) => call.command === "git" && call.args[2] === "branch");
    assert.deepEqual(fixture.runner.calls[remove].args, ["worktree", "remove", "--workspace", "wK"]);
    assert.deepEqual(fixture.runner.calls[deletion].args, ["-C", REPO, "branch", "-D", BRANCH]);
    assert.ok(remove < deletion);
    assert.deepEqual(
      fixture.runner.commands("git").map((args) => args[2]),
      [
        "status",
        "cat-file",
        "rev-list",
        "branch",
        "remote",
        "fetch",
        "ls-remote",
        "symbolic-ref",
        "remote",
        "rev-parse",
        "rev-parse",
      ],
    );
    assert.deepEqual(fixture.runner.commands("git", "-C", WORKTREE, "rev-list"), [
      ["-C", WORKTREE, "rev-list", "--count", `${SHA}..HEAD`],
    ]);
    assert.deepEqual(writes(fixture), []);
    assertNoForce(fixture);
  });
});

test("refreshes the base, then removes a deleted branch ref after cleanup", async () => {
  await withFixture([doneChange()], async (fixture) => {
    local(fixture);
    fixture.runner.lsRemoteCode = 2;
    const run = await watch(fixture);
    assert.equal(run.code, 0, run.stderr);
    assert.deepEqual(changeLines(run, "NBR-0006"), [`cleaned up ${WORKTREE}`]);

    const git = fixture.runner.commands("git");
    const deletion = git.findIndex((args) => args[2] === "branch");
    assert.deepEqual(
      git.slice(deletion + 1).map((args) => args[2]),
      ["remote", "fetch", "ls-remote", "update-ref", "symbolic-ref", "remote", "rev-parse", "rev-parse"],
    );
    assert.deepEqual(remoteRefCalls(fixture), [
      ["-C", REPO, "fetch", "origin", "refs/heads/main:refs/remotes/origin/main"],
      ["-C", REPO, "ls-remote", "--exit-code", "--heads", "origin", BRANCH],
      ["-C", REPO, "update-ref", "-d", `refs/remotes/origin/${BRANCH}`],
    ]);
    assert.deepEqual(remoteRefTimeouts(fixture), [HOST_TIMEOUT_MS, HOST_TIMEOUT_MS]);
  });
});

test("fetches another target branch and keeps its remote ref when the host still has it", async () => {
  await withFixture([doneChange()], async (fixture) => {
    local(fixture);
    fixture.runner.host.set(BRANCH, [gh("MERGED", SHA, "develop")]);
    const run = await watch(fixture);
    assert.equal(run.code, 0, run.stderr);
    assert.deepEqual(changeLines(run, "NBR-0006"), [`cleaned up ${WORKTREE}`]);
    assert.deepEqual(remoteRefCalls(fixture), [
      ["-C", REPO, "fetch", "origin", "refs/heads/develop:refs/remotes/origin/develop"],
      ["-C", REPO, "ls-remote", "--exit-code", "--heads", "origin", BRANCH],
      ["-C", REPO, "ls-remote", "--exit-code", "--heads", "origin", "refs/heads/main"],
      ["-C", REPO, "fetch", "origin", "refs/heads/main:refs/remotes/origin/main"],
    ]);
    assert.deepEqual(remoteRefTimeouts(fixture), [HOST_TIMEOUT_MS, HOST_TIMEOUT_MS, 60_000, 60_000]);
  });
});

test("fetches the default branch after a cleanup fetches a different base", async () => {
  await withFixture([doneChange()], async (fixture) => {
    local(fixture);
    fixture.runner.charts.set("demo", {
      id: "demo",
      local_path: REPO,
      local_path_status: "ok",
      default_branch: "main",
    });
    fixture.runner.host.set(BRANCH, [gh("MERGED", SHA, "feature-x")]);
    const run = await watch(fixture);

    assert.equal(run.code, 0, run.stderr);
    assert.deepEqual(changeLines(run, "NBR-0006"), [`cleaned up ${WORKTREE}`]);
    assert.deepEqual(remoteRefCalls(fixture), [
      ["-C", REPO, "fetch", "origin", "refs/heads/feature-x:refs/remotes/origin/feature-x"],
      ["-C", REPO, "ls-remote", "--exit-code", "--heads", "origin", BRANCH],
      ["-C", REPO, "ls-remote", "--exit-code", "--heads", "origin", "refs/heads/main"],
      ["-C", REPO, "fetch", "origin", "refs/heads/main:refs/remotes/origin/main"],
    ]);
    assert.deepEqual(remoteRefTimeouts(fixture), [HOST_TIMEOUT_MS, HOST_TIMEOUT_MS, 60_000, 60_000]);
  });
});

test("cleanup continues and warns when the repository has no origin remote", async () => {
  await withFixture([doneChange()], async (fixture) => {
    local(fixture);
    fixture.runner.charts.set("demo", {
      id: "demo",
      local_path: REPO,
      local_path_status: "ok",
      default_branch: "main",
    });
    fixture.runner.originMissing = true;
    const run = await watch(fixture);

    assert.equal(run.code, 0, run.stderr);
    assert.deepEqual(changeLines(run, "NBR-0006"), [
      `cleaned up ${WORKTREE}`,
      "kept local main: the repository has no origin remote",
    ]);
    assert.deepEqual(remoteRefCalls(fixture), []);
  });
});

test("a failed fetch of the cleanup base warns and continues when it is the default branch", async () => {
  await withFixture([doneChange()], async (fixture) => {
    local(fixture);
    fixture.runner.charts.set("demo", {
      id: "demo",
      local_path: REPO,
      local_path_status: "ok",
      default_branch: "main",
    });
    fixture.runner.refreshFetchFails = true;
    const run = await watch(fixture);

    assert.equal(run.code, 0, run.stderr);
    assert.deepEqual(changeLines(run, "NBR-0006"), [
      `cleaned up ${WORKTREE}`,
      "kept local main: could not fetch main from origin: fatal: couldn't find remote ref",
    ]);
    assert.deepEqual(remoteRefCalls(fixture), [
      ["-C", REPO, "fetch", "origin", "refs/heads/main:refs/remotes/origin/main"],
    ]);
  });
});

test("a default-branch warning does not stop cleanup", async () => {
  await withFixture([doneChange()], async (fixture) => {
    local(fixture);
    fixture.runner.charts.set("demo", {
      id: "demo",
      local_path: REPO,
      local_path_status: "ok",
      default_branch: "main",
    });
    fixture.runner.localDefaultSha = "local-main";
    fixture.runner.remoteDefaultSha = "remote-main";
    fixture.runner.mergeBaseCode = 1;
    const run = await watch(fixture);

    assert.equal(run.code, 0, run.stderr);
    assert.deepEqual(changeLines(run, "NBR-0006"), [
      `cleaned up ${WORKTREE}`,
      "kept local main: it has commits that origin/main does not contain",
    ]);
  });
});

test("logs a default-branch warning for each cleanup", async () => {
  const secondBranch = "feat/NBR-0007-sample";
  await withFixture([doneChange(), doneChange({ id: "NBR-0007", branch: secondBranch })], async (fixture) => {
    local(fixture);
    fixture.runner.worktrees
      .get(REPO)!
      .push({ branch: secondBranch, path: `${WORKTREE}-two`, linked: true, workspace: "wK2" });
    fixture.runner.host.set(secondBranch, [gh("MERGED")]);
    fixture.runner.charts.set("demo", {
      id: "demo",
      local_path: REPO,
      local_path_status: "ok",
      default_branch: "main",
    });
    fixture.runner.localDefaultSha = "local-main";
    fixture.runner.remoteDefaultSha = "remote-main";
    fixture.runner.mergeBaseCode = 1;
    const run = await watch(fixture);

    assert.equal(run.code, 0, run.stderr);
    const warning = "kept local main: it has commits that origin/main does not contain";
    assert.deepEqual(changeLines(run, "NBR-0006"), [`cleaned up ${WORKTREE}`, warning]);
    assert.deepEqual(changeLines(run, "NBR-0007"), [`cleaned up ${WORKTREE}-two`, warning]);
  });
});

test("a failed fetch of a non-default cleanup base is retried", async () => {
  await withFixture([doneChange()], async (fixture) => {
    local(fixture);
    fixture.runner.charts.set("demo", {
      id: "demo",
      local_path: REPO,
      local_path_status: "ok",
      default_branch: "develop",
    });
    fixture.runner.refreshFetchFails = true;
    const run = await watch(fixture);
    assert.equal(run.code, 0, run.stderr);
    assert.deepEqual(changeLines(run, "NBR-0006"), [
      `cleaned up ${WORKTREE}`,
      "retrying: git fetch failed: fatal: couldn't find remote ref (attempt 1, next in 5m)",
    ]);
    assert.equal(removals(fixture).length, 1);
    assert.deepEqual(branchDeletions(fixture), [["-C", REPO, "branch", "-D", BRANCH]]);
    assert.deepEqual(remoteRefCalls(fixture), [
      ["-C", REPO, "fetch", "origin", "refs/heads/main:refs/remotes/origin/main"],
    ]);
    assert.deepEqual(remoteRefTimeouts(fixture), [HOST_TIMEOUT_MS]);
    assert.equal(existsSync(lockPath(fixture)), false);
  });
});

test("a failed remote branch lookup is retried and leaves the ref alone", async () => {
  await withFixture([doneChange()], async (fixture) => {
    local(fixture);
    fixture.runner.lsRemoteCode = 128;
    const run = await watch(fixture);
    assert.equal(run.code, 0, run.stderr);
    assert.deepEqual(changeLines(run, "NBR-0006"), [
      `cleaned up ${WORKTREE}`,
      "retrying: git ls-remote failed: fatal: remote query failed (attempt 1, next in 5m)",
    ]);
    assert.deepEqual(remoteRefCalls(fixture), [
      ["-C", REPO, "fetch", "origin", "refs/heads/main:refs/remotes/origin/main"],
      ["-C", REPO, "ls-remote", "--exit-code", "--heads", "origin", BRANCH],
    ]);
    assert.deepEqual(remoteRefTimeouts(fixture), [HOST_TIMEOUT_MS, HOST_TIMEOUT_MS]);
    assert.equal(existsSync(lockPath(fixture)), false);
  });
});

test("a change marked done in a poll is cleaned up in the same poll", async () => {
  await withFixture([change({ claimedBy: "laptop-1" })], async (fixture) => {
    local(fixture);
    const run = await watch(fixture);
    assert.deepEqual(changeLines(run, "NBR-0006"), [
      `merged ${URL_ONE}, marked done`,
      "token usage unavailable: no harness session folders were found",
      `cleaned up ${WORKTREE}`,
    ]);
    assert.equal(removals(fixture).length, 1);
    assert.equal(fixture.runner.commands("gh", "pr").length, 2);
  });
});

test("usage is logged after merged and before cleanup only for this machine's claim", async () => {
  for (const once of [false, true]) {
    for (const claimer of ["laptop-1", "laptop-2"]) {
      await withFixture([change({ claimedBy: claimer, harnessType: "claude" })], async (fixture) => {
        local(fixture);
        const reads: Array<{ path: string; changeId: string; home: string; harness: string }> = [];
        const run = await watch(fixture, once ? ["--once"] : [], 1, {
          readUsage: async (path, changeId, home, harness) => {
            reads.push({ path, changeId, home, harness });
            return {
              harnessType: "claude",
              sessions: 1,
              status: "complete",
              inputTokens: 2,
              outputTokens: 3,
              cacheReadInputTokens: 4,
              cacheCreationInputTokens: 5,
            };
          },
        });
        assert.equal(run.code, 0, `${once ? "once" : "loop"}, ${claimer}: ${run.stderr}`);
        const records = logRecords(fixture).map((record) => record.Attributes["event.name"]);
        const usageIndex = records.indexOf("bridge.watch.change.usage");
        if (claimer === "laptop-1") {
          assert.equal(reads.length, 1);
          assert.deepEqual(reads[0], { path: WORKTREE, changeId: "NBR-0006", home: fixture.root, harness: "claude" });
          assert.ok(records.indexOf("bridge.watch.change.merged") < usageIndex);
          assert.ok(usageIndex < records.indexOf("bridge.watch.cleanup.done"));
          assert.deepEqual(recordsNamed(fixture, "bridge.watch.change.usage"), [
            ["INFO", 9, "used 14 tokens in 1 sessions (claude)"],
          ]);
        } else {
          assert.equal(reads.length, 0);
          assert.equal(usageIndex, -1);
        }
      });
    }
  }
});

test("usage falls back to Herdr's worktree path when no local worktree is found", async () => {
  const branch = "feat/NBR-0006_usage-tokens";
  await withFixture([change({ branch, claimedBy: "laptop-1", harnessType: "claude" })], async (fixture) => {
    fixture.runner.host.set(branch, [gh("MERGED")]);
    const paths: string[] = [];
    const run = await watch(fixture, [], 1, {
      readUsage: async (path) => {
        paths.push(path);
        return {
          harnessType: "claude",
          sessions: 0,
          status: "complete",
          inputTokens: 0,
          outputTokens: 0,
          cacheReadInputTokens: 0,
          cacheCreationInputTokens: 0,
        };
      },
    });

    assert.equal(run.code, 0, run.stderr);
    assert.deepEqual(paths, [join(fixture.root, ".herdr", "worktrees", "demo", "feat-nbr-0006_usage-tokens")]);
  });
});

test("usage read failures do not stop cleanup, other changes, polling, or --once", async () => {
  for (const once of [false, true]) {
    const second = change({ id: "NBR-0007", branch: "feat/NBR-0007-other", claimedBy: "laptop-1" });
    await withFixture([change({ claimedBy: "laptop-1" }), second], async (fixture) => {
      local(fixture);
      fixture.runner.worktrees.get(REPO)!.push({
        branch: second.branch!,
        path: `${WORKTREE}-two`,
        linked: true,
        workspace: "wK2",
      });
      fixture.runner.host.set(second.branch!, [gh("MERGED")]);
      let reads = 0;
      const run = await watch(fixture, once ? ["--once"] : [], once ? 1 : 2, {
        readUsage: async () => {
          reads += 1;
          throw new Error("simulated session read failure");
        },
      });

      assert.equal(run.code, 0, `${once ? "once" : "loop"}: ${run.stderr}`);
      assert.equal(reads, 2);
      assert.deepEqual(writes(fixture), ["record", "done", "record", "done"]);
      assert.equal(
        fixture.logbook.changes.every((item) => item.documents.spec === "done"),
        true,
      );
      for (const id of ["NBR-0006", "NBR-0007"]) {
        assert.ok(changeLines(run, id).includes("token usage unavailable: simulated session read failure"), id);
        assert.ok(
          changeLines(run, id).some((line) => line.startsWith("merged ")),
          id,
        );
        assert.ok(
          changeLines(run, id).some((line) => line.startsWith("cleaned up ")),
          id,
        );
      }
      assert.equal(recordsNamed(fixture, "bridge.watch.change.error").length, 0);
      assert.equal(recordsNamed(fixture, "bridge.watch.change.usage").length, 2);
      assert.ok(
        logRecords(fixture)
          .filter((record) => record.Attributes["event.name"] === "bridge.watch.change.usage")
          .every((record) => record.Attributes["gen_ai.usage.input_tokens"] === null),
      );
      assert.equal(fixture.logbook.calls.filter(({ operation }) => operation === "list").length, once ? 1 : 2);
    });
  }
});

test("uncommitted changes or an untracked file keep the worktree, logged once over two polls", async () => {
  for (const status of [" M src/index.ts", "?? notes.txt"]) {
    await withFixture([doneChange()], async (fixture) => {
      local(fixture);
      fixture.runner.status.set(WORKTREE, status);
      const run = await watch(fixture, [], 2);
      assert.equal(run.code, 0, run.stderr);
      assert.deepEqual(changeLines(run, "NBR-0006"), [`kept ${WORKTREE}: uncommitted changes`]);
      assert.deepEqual(
        fixture.runner.commands("git", "-C", WORKTREE, "status"),
        Array(2).fill(["-C", WORKTREE, "status", "--porcelain", "--untracked-files=all"]),
      );
      assert.deepEqual(remoteRefCalls(fixture), []);
      assertKept(fixture);
    });
  }
});

test("an unpushed commit keeps the worktree, logged once over two polls", async () => {
  await withFixture([doneChange()], async (fixture) => {
    local(fixture);
    fixture.runner.unpushed.set(WORKTREE, 1);
    const run = await watch(fixture, [], 2);
    assert.deepEqual(changeLines(run, "NBR-0006"), [`kept ${WORKTREE}: 1 unpushed commit`]);
    assertKept(fixture);
  });
});

test("a changed reason is logged again", async () => {
  await withFixture([doneChange()], async (fixture) => {
    local(fixture);
    let counts = 0;
    fixture.runner.override = (command, args) => {
      if (command !== "git" || args[2] !== "rev-list") return undefined;
      counts += 1;
      return ok(`${counts}\n`);
    };
    const run = await watch(fixture, [], 2);
    assert.deepEqual(changeLines(run, "NBR-0006"), [
      `kept ${WORKTREE}: 1 unpushed commit`,
      `kept ${WORKTREE}: 2 unpushed commits`,
    ]);
  });
});

test("a missing head commit is fetched, and a failed fetch keeps the worktree", async () => {
  await withFixture([doneChange()], async (fixture) => {
    local(fixture);
    fixture.runner.missingCommits.add(WORKTREE);
    fixture.runner.fetchFails = true;
    const run = await watch(fixture);
    assert.deepEqual(fixture.runner.commands("git", "-C", REPO, "fetch"), [["-C", REPO, "fetch", "origin", SHA]]);
    assert.deepEqual(changeLines(run, "NBR-0006"), [
      `kept ${WORKTREE}: cannot fetch the merge request head ${SHA}: fatal: couldn't find remote ref`,
    ]);
    assertKept(fixture);
  });
  await withFixture([doneChange()], async (fixture) => {
    local(fixture);
    fixture.runner.missingCommits.add(WORKTREE);
    const run = await watch(fixture);
    assert.deepEqual(changeLines(run, "NBR-0006"), [`cleaned up ${WORKTREE}`]);
  });
});

function isHeadFetch(command: string, args: string[]): boolean {
  return command === "git" && args[2] === "fetch" && args[4] === SHA;
}

function headFetchTimeouts(fixture: Fixture): Array<number | undefined> {
  return fixture.runner.calls
    .filter(({ command, args }) => isHeadFetch(command, args))
    .map(({ options }) => options?.timeoutMs);
}

// Runs one poll in which the head-commit fetch gives the result, or throws.
async function failedHeadFetch(result: CommandResult | Error): Promise<string[]> {
  let lines: string[] = [];
  await withFixture([doneChange()], async (fixture) => {
    local(fixture);
    fixture.runner.missingCommits.add(WORKTREE);
    fixture.runner.override = (command, args) => {
      if (!isHeadFetch(command, args)) return undefined;
      if (result instanceof Error) throw result;
      return result;
    };
    const run = await watch(fixture);
    assert.equal(run.code, 0, run.stderr);
    assertKept(fixture);
    lines = changeLines(run, "NBR-0006");
  });
  return lines;
}

test("the head-commit fetch has the host time limit", async () => {
  await withFixture([doneChange()], async (fixture) => {
    local(fixture);
    fixture.runner.missingCommits.add(WORKTREE);
    const run = await watch(fixture);
    assert.equal(run.code, 0, run.stderr);
    assert.deepEqual(headFetchTimeouts(fixture), [60_000]);
    assert.equal(HOST_TIMEOUT_MS, 60_000);
  });
});

test("a timed-out head fetch keeps the worktree, and the poll and the watcher go on", async () => {
  const secondBranch = "feat/NBR-0007-sample";
  await withFixture([doneChange(), doneChange({ id: "NBR-0007", branch: secondBranch })], async (fixture) => {
    local(fixture);
    fixture.runner.worktrees
      .get(REPO)!
      .push({ branch: secondBranch, path: `${WORKTREE}-two`, linked: true, workspace: "wK2" });
    fixture.runner.host.set(secondBranch, [gh("MERGED")]);
    fixture.runner.missingCommits.add(WORKTREE);
    fixture.runner.override = (command, args) =>
      isHeadFetch(command, args) ? { code: 1, stdout: "", stderr: "spawnSync git ETIMEDOUT" } : undefined;
    const run = await watch(fixture, [], 2);

    assert.equal(run.code, 0, run.stderr);
    assert.deepEqual(changeLines(run, "NBR-0006"), [
      `kept ${WORKTREE}: cannot fetch the merge request head ${SHA}: spawnSync git ETIMEDOUT`,
    ]);
    assert.equal(changeLines(run, "NBR-0007")[0], `cleaned up ${WORKTREE}-two`);
    assert.deepEqual(removals(fixture)[0], ["worktree", "remove", "--workspace", "wK2"]);
    assert.ok(removals(fixture).every((args) => args[3] !== "wK"));
    assert.ok(branchDeletions(fixture).every((args) => args[4] !== BRANCH));
    assert.equal(run.lines.filter((line) => line.includes(" error: ")).length, 0);
    assert.deepEqual(headFetchTimeouts(fixture), [HOST_TIMEOUT_MS, HOST_TIMEOUT_MS]);
    assert.match(run.lines.at(-1)!, / watch stopped$/);
  });
});

test("a runner that throws on the head fetch counts as a failed fetch", async () => {
  assert.deepEqual(await failedHeadFetch(new Error("spawnSync git EPIPE")), [
    `kept ${WORKTREE}: cannot fetch the merge request head ${SHA}: spawnSync git EPIPE`,
  ]);
});

test("the kept line for a failed head fetch names Git's first error line without credentials", async () => {
  const stderr =
    "fatal: unable to access 'https://user:token@example.com/o/r.git/': Could not resolve host\nsecond line";
  const lines = await failedHeadFetch(failed(stderr));
  assert.deepEqual(lines, [
    `kept ${WORKTREE}: cannot fetch the merge request head ${SHA}: fatal: unable to access 'https://example.com/o/r.git/': Could not resolve host`,
  ]);
  assert.ok(lines.every((line) => !line.includes("user:token@")));
});

test("a failed head fetch without output names Git's exit code", async () => {
  assert.deepEqual(await failedHeadFetch({ code: 128, stdout: "", stderr: "" }), [
    `kept ${WORKTREE}: cannot fetch the merge request head ${SHA}: Git exited with code 128`,
  ]);
});

test("a change without a local worktree causes no removal and no line", async () => {
  await withFixture([doneChange()], async (fixture) => {
    local(fixture);
    fixture.runner.worktrees.set(REPO, [{ branch: "main", path: REPO, linked: false, workspace: "w1" }]);
    const run = await watch(fixture);
    assert.deepEqual(changeLines(run, "NBR-0006"), []);
    assert.deepEqual(fixture.runner.commands("gh", "pr"), []);
    assert.deepEqual(remoteRefCalls(fixture), []);
    assertKept(fixture);
  });
  await withFixture([doneChange()], async (fixture) => {
    const run = await watch(fixture);
    assert.deepEqual(changeLines(run, "NBR-0006"), []);
    assert.deepEqual(fixture.runner.commands("herdr", "worktree"), []);
    assert.deepEqual(remoteRefCalls(fixture), []);
    assertKept(fixture);
  });
});

test("the repository is found through Herdr when Charts has no ok path", async () => {
  for (const charts of ["missing status", "no Charts"]) {
    await withFixture([doneChange()], async (fixture) => {
      if (charts === "missing status") {
        makeChartsAvailable(fixture);
        fixture.runner.charts.set("demo", { id: "demo", local_path: "/elsewhere", local_path_status: "missing" });
      }
      fixture.runner.workspaces.push(
        { workspace_id: "w1", worktree: { repo_root: "/work/other", is_linked_worktree: false } },
        { workspace_id: "wJ", worktree: { repo_root: "/work/other", is_linked_worktree: true } },
        { workspace_id: "wK", worktree: { repo_root: REPO, is_linked_worktree: true } },
      );
      fixture.runner.worktrees.set("/work/other", [
        { branch: "feat/other", path: "/wt/other", linked: true, workspace: "wJ" },
      ]);
      fixture.runner.worktrees.set(REPO, [{ branch: BRANCH, path: WORKTREE, linked: true, workspace: "wK" }]);
      fixture.runner.host.set(BRANCH, [gh("MERGED")]);
      const run = await watch(fixture);
      assert.deepEqual(changeLines(run, "NBR-0006"), [`cleaned up ${WORKTREE}`], charts);
      assert.deepEqual(branchDeletions(fixture), [["-C", REPO, "branch", "-D", BRANCH]]);
    });
  }
});

test("a repository Charts does not list is skipped, logged once over two polls, and kept", async () => {
  await withFixture([doneChange({ repository: "unlisted" })], async (fixture) => {
    local(fixture);
    fixture.runner.worktrees.set("/work/unlisted", [{ branch: BRANCH, path: WORKTREE, linked: true, workspace: "wK" }]);
    fixture.runner.workspaces.push({
      workspace_id: "wK",
      worktree: { repo_root: "/work/unlisted", is_linked_worktree: true },
    });
    const run = await watch(fixture, [], 2);
    assert.equal(run.code, 0, run.stderr);
    assert.deepEqual(changeLines(run, "NBR-0006"), ["skipped: Charts does not list unlisted"]);
    assert.deepEqual(fixture.runner.commands("herdr", "worktree"), []);
    // Only the start check asks Herdr for its workspaces.
    assert.deepEqual(fixture.runner.commands("herdr", "workspace"), [["workspace", "list"]]);
    assert.deepEqual(remoteRefCalls(fixture), []);
    assertKept(fixture);
  });
});

test("a repository Charts does not list leaves the cleanup of a listed one in the same poll", async () => {
  const other = "feat/NBR-0007-other";
  await withFixture(
    [doneChange({ repository: "unlisted" }), doneChange({ id: "NBR-0007", branch: other })],
    async (fixture) => {
      local(fixture, { branch: other });
      fixture.runner.host.set(other, [gh("MERGED")]);
      const run = await watch(fixture);
      assert.equal(run.code, 0, run.stderr);
      assert.deepEqual(changeLines(run, "NBR-0006"), ["skipped: Charts does not list unlisted"]);
      assert.deepEqual(changeLines(run, "NBR-0007"), [`cleaned up ${WORKTREE}`]);
      assert.deepEqual(branchDeletions(fixture), [["-C", REPO, "branch", "-D", other]]);
    },
  );
});

test("a non-entry-not-found Charts code is not treated as an unknown entry", async () => {
  await withFixture([doneChange()], async (fixture) => {
    local(fixture);
    fixture.runner.override = (command, args) =>
      chartsCommand(command, args)
        ? {
            code: 2,
            stdout: JSON.stringify({ error: { code: "charts-error", message: "unknown entry ID: other" } }),
            stderr: "",
          }
        : undefined;
    const run = await watch(fixture);
    assert.equal(run.code, 0, run.stderr);
    assert.match(changeLines(run, "NBR-0006").join("\n"), /^retrying: charts show failed/);
    assertKept(fixture);
  });
});

test("a branch checked out in the source checkout is logged once and never removed", async () => {
  await withFixture([doneChange()], async (fixture) => {
    local(fixture);
    fixture.runner.worktrees.set(REPO, [{ branch: BRANCH, path: REPO, linked: false, workspace: "w1" }]);
    const run = await watch(fixture, [], 2);
    assert.deepEqual(changeLines(run, "NBR-0006"), [`kept ${REPO}: the branch is checked out in the source checkout`]);
    assert.deepEqual(fixture.runner.commands("git"), []);
    assertKept(fixture);
  });
});

test("a worktree without an open workspace is opened before it is removed", async () => {
  await withFixture([doneChange()], async (fixture) => {
    local(fixture, { workspace: undefined });
    const run = await watch(fixture);
    assert.deepEqual(fixture.runner.commands("herdr", "worktree", "open"), [
      ["worktree", "open", "--cwd", REPO, "--path", WORKTREE, "--no-focus"],
    ]);
    assert.deepEqual(removals(fixture), [["worktree", "remove", "--workspace", "wOpened"]]);
    assert.deepEqual(changeLines(run, "NBR-0006"), [`cleaned up ${WORKTREE}`]);
    assertNoForce(fixture);
  });
});

test("with glab missing, a done GitLab change keeps its worktree, workspace, and branch, and has no line", async () => {
  await withFixture([doneChange({ remote: GITLAB })], async (fixture) => {
    local(fixture);
    withoutTool(fixture, "glab");
    const run = await watch(fixture, [], 2);
    assert.equal(run.code, 0, run.stderr);
    assert.deepEqual(changeLines(run, "NBR-0006"), []);
    assert.deepEqual(fixture.runner.commands("herdr", "worktree"), []);
    // Only the start check asks Herdr for its workspaces.
    assert.deepEqual(fixture.runner.commands("herdr", "workspace"), [["workspace", "list"]]);
    assert.deepEqual(fixture.runner.commands("git"), []);
    assert.deepEqual(
      fixture.runner.commands("glab").filter((args) => args[0] !== "auth"),
      [],
    );
    assert.ok(fixture.runner.worktrees.get(REPO)?.some((item) => item.path === WORKTREE));
    assertKept(fixture);
  });
});

test("only done changes with a merged merge request are cleaned up", async () => {
  await withFixture(
    [doneChange({ mergeRequestStatus: null }), doneChange({ id: "NBR-0007", mergeRequestStatus: "closed" })],
    async (fixture) => {
      local(fixture);
      await watch(fixture);
      assert.deepEqual(fixture.runner.commands("herdr", "worktree"), []);
    },
  );
});

test("a failing removal, Charts call, or Git call is retried for the change", async () => {
  const cases: Array<[string, (command: string, args: string[]) => CommandResult | undefined]> = [
    [
      "herdr worktree remove",
      (command, args) =>
        command === "herdr" && args[1] === "remove" ? failed("dirty_worktree_requires_force") : undefined,
    ],
    ["charts show", (command, args) => (chartsCommand(command, args) ? failed("charts broke") : undefined)],
    [
      "git status",
      (command, args) => (command === "git" && args[2] === "status" ? failed("not a git repository") : undefined),
    ],
  ];
  for (const [label, override] of cases) {
    await withFixture([doneChange()], async (fixture) => {
      local(fixture);
      fixture.runner.override = override;
      const run = await watch(fixture);
      assert.equal(run.code, 0, label);
      assert.match(changeLines(run, "NBR-0006").join("\n"), new RegExp(`^retrying: ${label} failed`), label);
      assert.deepEqual(branchDeletions(fixture), [], label);
      assert.equal(existsSync(lockPath(fixture)), false, label);
    });
  }
});

// Review fixes

test("a lock that changes while it is replaced makes the watcher refuse", async () => {
  await withFixture([], async (fixture) => {
    mkdirSync(fixture.state, { recursive: true });
    writeFileSync(lockPath(fixture), "4242\n");
    // Another watcher replaces the stale lock while this one probes it.
    const run = await runWatchWith(fixture, {
      isAlive: () => {
        writeFileSync(lockPath(fixture), "5151\n");
        return false;
      },
    });
    assert.equal(run.code, 3);
    assert.match(run.stderr, /another watcher took the lock/);
    assert.equal(readFileSync(lockPath(fixture), "utf8"), "5151\n");
  });
});

test("a failing write to the daily log stops the watcher with code 1 and removes the lock", async () => {
  await withFixture([change()], async (fixture) => {
    fixture.runner.host.set("feat/NBR-0006-sample", [gh("OPEN")]);
    let lines = 0;
    const run = await runWatchWith(fixture, {
      stdout: () => {
        lines += 1;
        // The start line was written; break the log before the next one.
        if (lines === 1) rmSync(dailyLogPath(fixture));
        if (lines === 1) mkdirSync(dailyLogPath(fixture));
      },
    });
    assert.equal(run.code, 4);
    assert.match(run.stderr, /cannot write the log/);
    assert.equal(existsSync(lockPath(fixture)), false);
  });
});

test("a failing write to the daily log during a poll stops the watcher on an error", async () => {
  await withFixture([change()], async (fixture) => {
    fixture.runner.host.set("feat/NBR-0006-sample", [gh("OPEN")]);
    const printed: string[] = [];
    const run = await runWatchWith(fixture, {
      stdout: (text) => {
        printed.push(text);
        // The start line was written; break the log before the refresh line.
        if (printed.length === 2) rmSync(dailyLogPath(fixture));
        if (printed.length === 2) mkdirSync(dailyLogPath(fixture));
      },
    });
    assert.equal(run.code, 4);
    assert.match(run.stderr, /cannot write the log/);
    assert.match(printed[1], / NBR-0006 open /);
    assert.equal(printed.at(-1), "2026-11-17T10:05:00Z watch stopped on an error\n");
    assert.equal(existsSync(lockPath(fixture)), false);
  });
});

async function runWatchWith(
  fixture: Fixture,
  overrides: Partial<Parameters<typeof runWatch>[1]>,
): Promise<{ code: number; stderr: string }> {
  let stderr = "";
  let handler: ((signal: string) => void) | undefined;
  const code = await runWatch([], {
    runner: fixture.runner,
    environment: {
      HERDR_ENV: "1",
      NAUTILUS_LOGBOOK: fixture.logbookPath,
      NAUTILUS_HOME: fixture.root,
      XDG_STATE_HOME: join(fixture.root, "state"),
    },
    homeDirectory: fixture.root,
    logbook: fixture.logbook,
    now: () => new Date("2026-11-17T10:05:00.123Z"),
    sleep: async () => handler?.("SIGINT"),
    onSignal: (listener) => {
      handler = listener;
      return () => undefined;
    },
    processId: 1000,
    isAlive: () => false,
    stdout: () => undefined,
    stderr: (text) => {
      stderr += text;
    },
    ...overrides,
  });
  return { code, stderr };
}

test("a rev-list without a count is retried and keeps the worktree", async () => {
  await withFixture([doneChange()], async (fixture) => {
    local(fixture);
    fixture.runner.override = (command, args) => (command === "git" && args[2] === "rev-list" ? ok("") : undefined);
    const run = await watch(fixture);
    assert.equal(run.code, 0, run.stderr);
    assert.deepEqual(changeLines(run, "NBR-0006"), [
      "retrying: git rev-list returned no count: empty output (attempt 1, next in 5m)",
    ]);
    assertKept(fixture);
  });
});

test("Charts and Herdr are asked once per repository in a poll", async () => {
  const changes = ["NBR-0006", "NBR-0007", "NBR-0008"].map((id) => doneChange({ id, branch: `feat/${id}` }));
  await withFixture(changes, async (fixture) => {
    local(fixture);
    const run = await watch(fixture, [], 2);
    assert.equal(run.code, 0, run.stderr);
    assert.equal(fixture.runner.calls.filter(({ command, args }) => chartsCommand(command, args)).length, 2);
    assert.equal(fixture.runner.commands("herdr", "worktree", "list").length, 2);
  });
});

// Queued delegation

type Delegated = {
  changeId: string;
  branch: string;
  base: string;
  harnessType: string;
  repoPath: string;
  model?: string;
  review?: boolean;
  harnessChecked?: boolean;
  harnessProgram?: string;
};

// A queued change targeted at the test watcher's machine, as `bridge queue`
// records it by default.
function queued(overrides: Partial<Change> = {}): Change {
  return change({ queued: true, harnessType: "pi", targetMachine: "laptop-1", ...overrides });
}

// A settings reader with every watcher value set and delegate_untargeted on or off.
function delegateUntargetedSettings(on: boolean): () => SettingsRead {
  return () => ({
    path: "settings.json",
    settings: {
      trustRepository: false,
      maxAgents: 3,
      maxReviews: 1,
      interval: 300,
      harnessType: "pi",
      harnessModel: "default",
      delegateUntargeted: on,
    },
    defaults: {
      maxAgents: false,
      maxReviews: false,
      interval: false,
      harnessType: false,
      harnessModel: false,
      delegateUntargeted: false,
    },
    warnings: [],
  });
}

async function withPiDefaultOnly<T>(home: string, run: () => Promise<T>): Promise<T> {
  const previous = process.env.XDG_CONFIG_HOME;
  process.env.XDG_CONFIG_HOME = join(home, "no-harness-model-config");
  try {
    return await run();
  } finally {
    if (previous === undefined) delete process.env.XDG_CONFIG_HOME;
    else process.env.XDG_CONFIG_HOME = previous;
  }
}

function approvedTasks(fixture: Fixture, id: string, approved: string): void {
  fixture.logbook.documents[id] = {
    tasks: { text: "", body: "", status: "approved", frontmatter: { status: "approved", approved } },
  };
}

function charted(fixture: Fixture, entry: Record<string, unknown> = {}): string {
  const path = join(fixture.root, "demo");
  mkdirSync(path, { recursive: true });
  makeChartsAvailable(fixture);
  fixture.runner.charts.set("demo", { local_path: path, local_path_status: "ok", ...entry });
  return path;
}

function fakeDelegate(
  delegated: Delegated[],
  result: Omit<WatchDelegateResult, "claimed"> & { claimed?: boolean } = {
    ok: true,
    message: "Delegation prompt sent.",
  },
  machine = "laptop-1",
): Partial<WatchDependencies> {
  return {
    delegate: async (request, logbook) => {
      delegated.push({ ...request });
      if (result.claimed === false) return { ...result, claimed: false };
      const claim = await logbook.claim(request.changeId, {
        machine,
        remote: GITHUB,
        branch: request.branch,
      });
      if (!claim.ok) {
        return {
          ok: false,
          message: claim.error,
          code: claim.failure?.code ?? (claim.refused ? "refused" : "external"),
          claimed: false,
          ...(claim.failure ? { error: claim.failure } : {}),
        };
      }
      return { ...result, claimed: true };
    },
  };
}

function claims(fixture: Fixture): string[] {
  return fixture.logbook.calls.filter(({ operation }) => operation === "claim").map(({ changeId }) => changeId!);
}

test("ready changes require delegation eligibility and no blocking prerequisites", () => {
  const ready = queued({ id: "NBR-0006" });
  const pinned = queued({ id: "NBR-0014", targetMachine: "laptop-1" });
  const candidates = [
    ready,
    pinned,
    queued({ id: "NBR-0007", prerequisites: [{ id: "NLO-0011", status: "approved" }] }),
    queued({ id: "NBR-0008", queued: false }),
    queued({ id: "NBR-0009", documents: { spec: "approved", plan: "approved", tasks: "draft" } }),
    queued({ id: "NBR-0010", claimedBy: "laptop-2" }),
    queued({ id: "NBR-0011", branch: null }),
    queued({ id: "NBR-0012", harnessType: null }),
    queued({ id: "NBR-0013", documents: { spec: "done", plan: "approved", tasks: "approved" } }),
  ];

  assert.deepEqual(readyChanges(candidates), [ready, pinned]);
});

test("a blocked queued change gets one wait line across two polls", async () => {
  const blocked = queued({ id: "NBR-0007", prerequisites: [{ id: "NLO-0011", status: "approved" }] });
  await withFixture([blocked], async (fixture) => {
    const delegated: Delegated[] = [];
    const run = await watch(fixture, [], 2, fakeDelegate(delegated));

    assert.equal(run.code, 0, run.stderr);
    assert.deepEqual(changeLines(run, blocked.id), ["waiting: blocked by NLO-0011 (approved)"]);
    assert.deepEqual(claims(fixture), []);
    assert.deepEqual(delegated, []);
    assert.equal(fixture.logbook.changes[0].queued, true);
    assert.equal(fixture.logbook.changes[0].claimedBy, null);
  });
});

test("wait lines change with blockers and return after a poll without a wait", async () => {
  const blocked = queued({
    id: "NBR-0007",
    prerequisites: [
      { id: "NLO-0011", status: "approved" },
      { id: "NLO-0012", status: null },
    ],
  });
  await withFixture([blocked], async (fixture) => {
    let sleeps = 0;
    const time = clock("2026-11-17T10:00:00Z", () => {
      sleeps += 1;
      const current = fixture.logbook.changes[0];
      if (sleeps === 1) {
        current.prerequisites = [
          { id: "NLO-0011", status: "draft" },
          { id: "NLO-0013", status: "blocked" },
        ];
      } else if (sleeps === 2) {
        current.queued = false;
        current.prerequisites = [];
      } else if (sleeps === 3) {
        current.queued = true;
        current.prerequisites = [{ id: "NLO-0012", status: "approved" }];
      }
    });
    const run = await watch(fixture, [], 4, {}, time);

    assert.equal(run.code, 0, run.stderr);
    assert.deepEqual(changeLines(run, blocked.id), [
      "waiting: blocked by NLO-0011 (approved), NLO-0012 (not in the Logbook)",
      "waiting: blocked by NLO-0011 (draft), NLO-0013 (blocked)",
      "waiting: blocked by NLO-0012 (approved)",
    ]);
  });
});

test("ineligible blocked changes get no wait line", async () => {
  const prerequisite = [{ id: "NLO-0011", status: "approved" }];
  const changes = [
    queued({
      id: "NBR-0007",
      prerequisites: prerequisite,
      documents: { spec: "approved", plan: "approved", tasks: "draft" },
    }),
    queued({ id: "NBR-0008", prerequisites: prerequisite, queued: false }),
    queued({ id: "NBR-0009", prerequisites: prerequisite, claimedBy: "laptop-2" }),
    queued({ id: "NBR-0010", prerequisites: prerequisite, branch: null }),
    queued({ id: "NBR-0011", prerequisites: prerequisite, harnessType: null }),
    queued({
      id: "NBR-0012",
      prerequisites: prerequisite,
      documents: { spec: "done", plan: "approved", tasks: "approved" },
    }),
  ];
  await withFixture(changes, async (fixture) => {
    const run = await watch(fixture);

    assert.equal(run.code, 0, run.stderr);
    for (const candidate of changes) assert.deepEqual(changeLines(run, candidate.id), [], candidate.id);
    assert.deepEqual(claims(fixture), []);
  });
});

test("a blocked change gets a wait line when the agent limit is full", async () => {
  const held = change({ id: "NBR-0006", claimedBy: "laptop-1" });
  const blocked = queued({ id: "NBR-0007", prerequisites: [{ id: "NLO-0011", status: "approved" }] });
  await withFixture([held, blocked], async (fixture) => {
    const run = await watch(fixture, ["--max-agents", "1"]);

    assert.equal(run.code, 0, run.stderr);
    assert.deepEqual(changeLines(run, blocked.id), ["waiting: blocked by NLO-0011 (approved)"]);
    assert.deepEqual(claims(fixture), []);
    assert.equal(fixture.logbook.changes[1].queued, true);
    assert.equal(fixture.logbook.changes[1].claimedBy, null);
  });
});

test("a blocked change does not prevent delegation of a ready change", async () => {
  const blocked = queued({ id: "NBR-0007", prerequisites: [{ id: "NLO-0011", status: "approved" }] });
  const ready = queued({ id: "NBR-0008", branch: "feat/NBR-0008-sample" });
  await withFixture([blocked, ready], async (fixture) => {
    charted(fixture);
    const delegated: Delegated[] = [];
    const run = await watch(fixture, [], 1, fakeDelegate(delegated));

    assert.equal(run.code, 0, run.stderr);
    assert.deepEqual(changeLines(run, blocked.id), ["waiting: blocked by NLO-0011 (approved)"]);
    assert.deepEqual(claims(fixture), [ready.id]);
    assert.deepEqual(
      delegated.map(({ changeId }) => changeId),
      [ready.id],
    );
    assert.equal(fixture.logbook.changes[0].queued, true);
    assert.equal(fixture.logbook.changes[0].claimedBy, null);
  });
});

test("a poll that delegates writes only OpenTelemetry records to watch-<today>.jsonl", async () => {
  const ready = queued({ id: "NBR-0008", branch: "feat/NBR-0008-sample" });
  await withFixture([ready], async (fixture) => {
    charted(fixture);
    const delegated: Delegated[] = [];
    const run = await watch(fixture, [], 1, fakeDelegate(delegated));

    assert.equal(run.code, 0, run.stderr);
    assert.deepEqual(
      readdirSync(fixture.state).filter((name) => name.startsWith("watch-")),
      ["watch-2026-11-17.jsonl"],
    );
    const lines = readFileSync(dailyLogPath(fixture), "utf8").split("\n").filter(Boolean);
    assert.equal(lines.length, run.lines.length);
    for (const line of lines) {
      const record = JSON.parse(line) as LogRecord;
      assert.equal(record.Timestamp, "2026-11-17T10:05:00Z");
      assert.ok(["INFO", "WARN", "ERROR"].includes(record.SeverityText));
      assert.equal(typeof record.SeverityNumber, "number");
      assert.equal(typeof record.Body, "string");
      assert.match(record.Attributes["event.name"], /^bridge\.watch\./);
    }
    const record = logRecords(fixture).find(
      (item) => item.Attributes["event.name"] === "bridge.watch.change.delegated",
    )!;
    assert.deepEqual(record.Attributes, {
      "event.name": "bridge.watch.change.delegated",
      "change.id": "NBR-0008",
      branch: "feat/NBR-0008-sample",
      "harness.type": "pi",
    });
    assert.deepEqual([record.SeverityText, record.SeverityNumber], ["INFO", 9]);
    assert.deepEqual(changeLines(run, "NBR-0008"), [record.Body]);
    assert.deepEqual(readableLog(fixture), run.lines);
  });
});

test("watcher state records slot counts after a claim and poll", async () => {
  const ready = queued({ id: "NBR-0008", branch: "feat/NBR-0008-sample" });
  await withFixture([ready], async (fixture) => {
    charted(fixture);
    const delegated: Delegated[] = [];
    let stateAfterPoll: WatcherState | undefined;
    const time = clock("2026-11-17T10:00:00Z", () => {
      stateAfterPoll = readState(fixture);
    });
    const run = await watch(fixture, [], 1, fakeDelegate(delegated), time);

    assert.equal(run.code, 0, run.stderr);
    assert.deepEqual(
      {
        agents_held: stateAfterPoll?.agents_held,
        max_agents: stateAfterPoll?.max_agents,
        reviews_running: stateAfterPoll?.reviews_running,
        max_reviews: stateAfterPoll?.max_reviews,
      },
      { agents_held: 1, max_agents: 3, reviews_running: 0, max_reviews: 1 },
    );
  });
});

test("a pause blocks queued delegation but keeps refresh, done marking, and cleanup active", async () => {
  const waiting = queued({ id: "NBR-0007", branch: "feat/NBR-0007-sample" });
  const merged = change({ id: "NBR-0006", branch: BRANCH, mergeRequest: URL_ONE, mergeRequestStatus: "open" });
  await withFixture([waiting, merged], async (fixture) => {
    local(fixture);
    fixture.runner.host.set(waiting.branch!, [gh("OPEN")]);
    mkdirSync(fixture.state, { recursive: true });
    writeFileSync(join(fixture.state, "delegation-paused"), "2026-11-17T10:00:00.000Z\n");
    const delegated: Delegated[] = [];

    const paused = await watch(fixture, [], 3, fakeDelegate(delegated));

    assert.equal(paused.code, 0, paused.stderr);
    assert.deepEqual(claims(fixture), []);
    assert.deepEqual(delegated, []);
    assert.equal(fixture.logbook.changes.find(({ id }) => id === waiting.id)?.queued, true);
    assert.equal(fixture.logbook.changes.find(({ id }) => id === waiting.id)?.claimedBy, null);
    assert.equal(fixture.logbook.changes.find(({ id }) => id === merged.id)?.documents.spec, "done");
    assert.ok(removals(fixture).length > 0);
    assert.ok(removals(fixture).every((args) => args.at(-1) === "wK"));

    const resumed = await watch(fixture, ["--resume"]);
    assert.equal(resumed.code, 0, resumed.stderr);
    const afterResume = await watch(fixture, [], 1, fakeDelegate(delegated));
    assert.equal(afterResume.code, 0, afterResume.stderr);
    assert.deepEqual(claims(fixture), [waiting.id]);
    assert.deepEqual(
      delegated.map(({ changeId }) => changeId),
      [waiting.id],
    );
  });
});

test("a pause set after one claim stops the next claim in the same poll", async () => {
  const first = queued({ id: "NBR-0006" });
  const second = queued({ id: "NBR-0007", branch: "feat/NBR-0007-sample" });
  await withFixture([first, second], async (fixture) => {
    charted(fixture);
    const delegated: Delegated[] = [];
    const run = await watch(fixture, [], 1, {
      delegate: async (request, logbook) => {
        delegated.push({ ...request });
        const claim = await logbook.claim(request.changeId, {
          machine: "laptop-1",
          remote: GITHUB,
          branch: request.branch,
        });
        assert.equal(claim.ok, true);
        if (delegated.length === 1) {
          writeFileSync(join(fixture.state, "delegation-paused"), "2026-11-17T10:00:00.000Z\n");
        }
        return { ok: true, message: "Delegation prompt sent.", claimed: true };
      },
    });

    assert.equal(run.code, 0, run.stderr);
    assert.deepEqual(claims(fixture), [first.id]);
    assert.deepEqual(
      delegated.map(({ changeId }) => changeId),
      [first.id],
    );
    assert.equal(fixture.logbook.changes.find(({ id }) => id === second.id)?.queued, true);
    assert.equal(fixture.logbook.changes.find(({ id }) => id === second.id)?.claimedBy, null);
  });
});

test("an unreadable delegation pause fails closed and logs one warning per reason", async () => {
  await withFixture([queued()], async (fixture) => {
    charted(fixture);
    mkdirSync(join(fixture.state, "delegation-paused"), { recursive: true });
    const delegated: Delegated[] = [];
    const run = await watch(fixture, [], 3, fakeDelegate(delegated));

    assert.equal(run.code, 0, run.stderr);
    assert.deepEqual(claims(fixture), []);
    assert.deepEqual(delegated, []);
    assert.equal(run.lines.filter((line) => line.includes("warning: cannot read delegation pause state")).length, 1);
  });
});

test("only queued, approved, unclaimed, unblocked changes with a branch and a harness type are delegated", async () => {
  const changes = [
    queued({ id: "NBR-0006" }),
    queued({ id: "NBR-0007", prerequisites: [{ id: "NLO-0011", status: "approved" }] }),
    change({ id: "NBR-0008" }),
    queued({ id: "NBR-0009", claimedBy: "laptop-2" }),
    queued({ id: "NBR-0010", harnessType: null }),
    queued({ id: "NBR-0011", documents: { spec: "approved", plan: "approved", tasks: "draft" } }),
    queued({ id: "NBR-0012", branch: null }),
    queued({ id: "NBR-0013", documents: { spec: "done", plan: "approved", tasks: "approved" } }),
  ];
  await withFixture(changes, async (fixture) => {
    const path = charted(fixture, { default_branch: "develop" });
    const delegated: Delegated[] = [];
    const run = await watch(fixture, [], 1, fakeDelegate(delegated));
    assert.equal(run.code, 0, run.stderr);
    assert.deepEqual(claims(fixture), ["NBR-0006"]);
    assert.deepEqual(delegated, [
      {
        changeId: "NBR-0006",
        branch: "feat/NBR-0006-sample",
        base: "develop",
        harnessType: "pi",
        repoPath: path,
        harnessChecked: true,
        harnessProgram: "/usr/local/bin/pi",
      },
    ]);
    assert.deepEqual(changeLines(run, "NBR-0006"), ["delegated feat/NBR-0006-sample with harness type pi"]);
    assert.equal(fixture.logbook.changes[0].claimedBy, "laptop-1");
    const claim = fixture.logbook.calls.find(({ operation }) => operation === "claim");
    assert.deepEqual(claim?.claim, { machine: "laptop-1", remote: GITHUB, branch: "feat/NBR-0006-sample" });
  });
});

test("the watcher passes a recorded model and review request to delegate", async () => {
  const requested = queued({ harnessType: "claude", harnessModel: "sonnet", reviewRequest: true });
  await withFixture([requested], async (fixture) => {
    charted(fixture);
    const delegated: Delegated[] = [];
    const run = await watch(fixture, [], 1, fakeDelegate(delegated));

    assert.equal(run.code, 0, run.stderr);
    assert.deepEqual(delegated, [
      {
        changeId: requested.id,
        branch: requested.branch!,
        base: "main",
        harnessType: "claude",
        repoPath: join(fixture.root, "demo"),
        model: "sonnet",
        review: true,
        harnessChecked: true,
        harnessProgram: "/usr/local/bin/claude",
      },
    ]);
    assert.equal(fixture.logbook.changes[0].claimedBy, "laptop-1");
  });
});

test("an unknown model is skipped without using an agent slot", async () => {
  const unknown = queued({ id: "NBR-0006", harnessModel: "x/y" });
  const ready = queued({ id: "NBR-0007", branch: "feat/NBR-0007-ready" });
  await withFixture([unknown, ready], async (fixture) => {
    charted(fixture);
    const delegated: Delegated[] = [];
    const run = await withPiDefaultOnly(fixture.root, () =>
      watch(fixture, ["--max-agents", "1"], 1, fakeDelegate(delegated)),
    );

    assert.equal(run.code, 0, run.stderr);
    assert.deepEqual(changeLines(run, unknown.id), ["skipped: unknown harness model x/y for pi"]);
    assert.deepEqual(
      delegated.map(({ changeId }) => changeId),
      [ready.id],
    );
    assert.deepEqual(claims(fixture), [ready.id]);
    assert.equal(fixture.logbook.changes.find(({ id }) => id === unknown.id)?.queued, true);
    assert.equal(fixture.logbook.changes.find(({ id }) => id === unknown.id)?.claimedBy, null);
  });
});

test("the watcher logs one unknown-model skip over repeated polls", async () => {
  const unknown = queued({ id: "NBR-0006", harnessModel: "x/y" });
  await withFixture([unknown], async (fixture) => {
    charted(fixture);
    const delegated: Delegated[] = [];
    const run = await withPiDefaultOnly(fixture.root, () =>
      watch(fixture, ["--max-agents", "1"], 3, fakeDelegate(delegated)),
    );

    assert.equal(run.code, 0, run.stderr);
    assert.deepEqual(changeLines(run, unknown.id), ["skipped: unknown harness model x/y for pi"]);
    assert.deepEqual(delegated, []);
    assert.deepEqual(claims(fixture), []);
    assert.equal(fixture.logbook.changes[0].queued, true);
    assert.equal(fixture.logbook.changes[0].claimedBy, null);
  });
});

test("only the target machine delegates a pinned change and other watchers skip once", async () => {
  const pinned = queued({ targetMachine: "laptop-1" });
  await withFixture([pinned], async (fixture) => {
    charted(fixture);
    const delegated: Delegated[] = [];
    const other = await watch(fixture, [], 2, {
      ...fakeDelegate(delegated),
      environment: { NAUTILUS_MACHINE: "laptop-2" },
    });

    assert.equal(other.code, 0, other.stderr);
    assert.deepEqual(claims(fixture), []);
    assert.deepEqual(delegated, []);
    assert.deepEqual(changeLines(other, pinned.id), ["skipped: queued for laptop-1"]);
    assert.equal(fixture.logbook.changes[0].queued, true);
    assert.equal(fixture.logbook.changes[0].claimedBy, null);

    const target = await watch(fixture, [], 1, fakeDelegate(delegated));
    assert.equal(target.code, 0, target.stderr);
    assert.deepEqual(claims(fixture), [pinned.id]);
    assert.deepEqual(
      delegated.map(({ changeId }) => changeId),
      [pinned.id],
    );
    assert.equal(fixture.logbook.changes[0].claimedBy, "laptop-1");
  });
});

test("with delegate_untargeted off a watcher neither claims nor delegates an untargeted change", async () => {
  const untargeted = queued({ targetMachine: null });
  await withFixture([untargeted], async (fixture) => {
    charted(fixture);
    const delegated: Delegated[] = [];
    const run = await watch(fixture, [], 2, {
      ...fakeDelegate(delegated),
      readSettings: delegateUntargetedSettings(false),
    });

    assert.equal(run.code, 0, run.stderr);
    assert.deepEqual(claims(fixture), []);
    assert.deepEqual(delegated, []);
    assert.deepEqual(changeLines(run, untargeted.id), ["skipped: no target machine; delegate_untargeted is off"]);
    assert.equal(fixture.logbook.changes[0].queued, true);
    assert.equal(fixture.logbook.changes[0].claimedBy, null);
  });
});

test("with delegate_untargeted on any machine claims and delegates an untargeted change", async () => {
  const untargeted = queued({ targetMachine: null });
  await withFixture([untargeted], async (fixture) => {
    charted(fixture);
    const delegated: Delegated[] = [];
    const other = await watch(fixture, [], 1, {
      ...fakeDelegate(delegated, undefined, "laptop-2"),
      environment: { NAUTILUS_MACHINE: "laptop-2" },
      readSettings: delegateUntargetedSettings(true),
    });

    assert.equal(other.code, 0, other.stderr);
    assert.deepEqual(claims(fixture), [untargeted.id]);
    assert.deepEqual(
      delegated.map(({ changeId }) => changeId),
      [untargeted.id],
    );
    assert.equal(fixture.logbook.changes[0].claimedBy, "laptop-2");
  });
});

test("delegate_untargeted changes nothing for targeted changes", async () => {
  for (const on of [false, true]) {
    const pinned = queued({ targetMachine: "laptop-2" });
    await withFixture([pinned], async (fixture) => {
      charted(fixture);
      const delegated: Delegated[] = [];
      const other = await watch(fixture, [], 1, {
        ...fakeDelegate(delegated),
        readSettings: delegateUntargetedSettings(on),
      });
      assert.equal(other.code, 0, other.stderr);
      assert.deepEqual(claims(fixture), [], `on: ${on}`);
      assert.deepEqual(delegated, [], `on: ${on}`);
      assert.deepEqual(changeLines(other, pinned.id), ["skipped: queued for laptop-2"], `on: ${on}`);
    });
    const mine = queued({ targetMachine: "laptop-1" });
    await withFixture([mine], async (fixture) => {
      charted(fixture);
      const delegated: Delegated[] = [];
      const target = await watch(fixture, [], 1, {
        ...fakeDelegate(delegated),
        readSettings: delegateUntargetedSettings(on),
      });
      assert.equal(target.code, 0, target.stderr);
      assert.deepEqual(claims(fixture), [mine.id], `on: ${on}`);
      assert.deepEqual(
        delegated.map(({ changeId }) => changeId),
        [mine.id],
        `on: ${on}`,
      );
    });
  }
});

test("a paused target watcher leaves its pinned change queued on every machine", async () => {
  const pinned = queued({ targetMachine: "laptop-1" });
  await withFixture([pinned], async (fixture) => {
    charted(fixture);
    mkdirSync(fixture.state, { recursive: true });
    writeFileSync(join(fixture.state, "delegation-paused"), "2026-11-17T10:00:00.000Z\n");
    const delegated: Delegated[] = [];
    const target = await watch(fixture, [], 1, fakeDelegate(delegated));

    assert.equal(target.code, 0, target.stderr);
    assert.deepEqual(claims(fixture), []);
    assert.deepEqual(delegated, []);

    const other = await watch(fixture, [], 1, {
      ...fakeDelegate(delegated),
      environment: {
        NAUTILUS_MACHINE: "laptop-2",
        XDG_STATE_HOME: join(fixture.root, "other-state"),
      },
    });
    assert.equal(other.code, 0, other.stderr);
    assert.deepEqual(claims(fixture), []);
    assert.deepEqual(delegated, []);
    assert.deepEqual(changeLines(other, pinned.id), ["skipped: queued for laptop-1"]);
    assert.equal(fixture.logbook.changes[0].queued, true);
    assert.equal(fixture.logbook.changes[0].claimedBy, null);
  });
});

test("logs a default-branch warning before a successful delegation", async () => {
  await withFixture([queued()], async (fixture) => {
    const path = charted(fixture, { default_branch: "develop" });
    const delegated: Delegated[] = [];
    const warning = "kept local develop: the main checkout has uncommitted changes";
    const run = await watch(
      fixture,
      [],
      1,
      fakeDelegate(delegated, {
        ok: true,
        message: "Delegation prompt sent.",
        default_branch_warning: warning,
      }),
    );

    assert.equal(run.code, 0, run.stderr);
    assert.deepEqual(delegated, [
      {
        changeId: "NBR-0006",
        branch: "feat/NBR-0006-sample",
        base: "develop",
        harnessType: "pi",
        repoPath: path,
        harnessChecked: true,
        harnessProgram: "/usr/local/bin/pi",
      },
    ]);
    assert.deepEqual(changeLines(run, "NBR-0006"), [warning, "delegated feat/NBR-0006-sample with harness type pi"]);
  });
});

test("logs a repeated default-branch warning for each successful delegation", async () => {
  const changes = [queued(), queued({ id: "NBR-0007", branch: "feat/NBR-0007-sample" })];
  await withFixture(changes, async (fixture) => {
    charted(fixture, { default_branch: "develop" });
    const delegated: Delegated[] = [];
    const warning = "kept local develop: the main checkout has uncommitted changes";
    const run = await watch(
      fixture,
      [],
      2,
      fakeDelegate(delegated, {
        ok: true,
        message: "Delegation prompt sent.",
        default_branch_warning: warning,
      }),
    );

    assert.equal(run.code, 0, run.stderr);
    assert.equal(delegated.length, 2);
    for (const change of changes) {
      assert.deepEqual(changeLines(run, change.id), [warning, `delegated ${change.branch} with harness type pi`]);
    }
  });
});

test("logs every delegate report warning before a successful delegation", async () => {
  await withFixture([queued()], async (fixture) => {
    charted(fixture);
    const run = await watch(
      fixture,
      [],
      1,
      fakeDelegate([], { ok: true, message: "Delegation prompt sent.", warnings: ["A", "B"] }),
    );

    assert.equal(run.code, 0, run.stderr);
    assert.deepEqual(changeLines(run, "NBR-0006"), [
      "warning: A",
      "warning: B",
      "delegated feat/NBR-0006-sample with harness type pi",
    ]);
  });
});

test("logs the repository whose Claude trust a delegation recorded, and a trust warning once", async () => {
  await withFixture([queued()], async (fixture) => {
    charted(fixture);
    const trustWarning = "could not record Claude's trust for /work/repository: EACCES";
    const run = await watch(
      fixture,
      [],
      1,
      fakeDelegate([], {
        ok: true,
        message: "Delegation prompt sent.",
        trusted_repository: "/work/repository",
        warnings: [trustWarning, "A"],
        trust_warning: trustWarning,
      }),
    );

    assert.equal(run.code, 0, run.stderr);
    assert.deepEqual(changeLines(run, "NBR-0006"), [
      "recorded Claude's trust for /work/repository",
      `warning: ${trustWarning}`,
      "warning: A",
      "delegated feat/NBR-0006-sample with harness type pi",
    ]);
  });
});

test("logs the report warnings of a delegation that fails after the claim", async () => {
  await withFixture([queued()], async (fixture) => {
    charted(fixture);
    const run = await watch(
      fixture,
      [],
      1,
      fakeDelegate([], { ok: false, message: "Could not send the prompt.", warnings: ["A"] }),
    );

    assert.equal(run.code, 0, run.stderr);
    const lines = changeLines(run, "NBR-0006");
    assert.equal(lines.length, 2);
    assert.equal(lines[0], "warning: A");
    assert.match(lines[1], /^error: delegation failed after the claim, which is kept: Could not send the prompt\./);
  });
});

test("logs the report warnings of a delegation that fails before the claim", async () => {
  await withFixture([queued()], async (fixture) => {
    charted(fixture);
    const run = await watch(
      fixture,
      [],
      1,
      fakeDelegate([], {
        ok: false,
        message: "herdr failed",
        code: "external",
        claimed: false,
        warnings: ["A"],
      }),
    );

    assert.equal(run.code, 0, run.stderr);
    const lines = changeLines(run, "NBR-0006");
    assert.equal(lines[0], "warning: A");
    assert.match(lines[1], /^retrying: herdr failed/);
  });
});

test("logs the default branch warning once, even when the report lists it", async () => {
  await withFixture([queued()], async (fixture) => {
    charted(fixture);
    const warning = "kept local main: the main checkout has uncommitted changes";
    const run = await watch(
      fixture,
      [],
      1,
      fakeDelegate([], {
        ok: true,
        message: "Delegation prompt sent.",
        default_branch_warning: warning,
        warnings: [warning],
      }),
    );

    assert.equal(run.code, 0, run.stderr);
    assert.deepEqual(changeLines(run, "NBR-0006"), [warning, "delegated feat/NBR-0006-sample with harness type pi"]);
  });
});

test("logs the harness model config warning for a change with a model", async () => {
  await withFixture([queued({ harnessModel: "x/y" })], async (fixture) => {
    charted(fixture);
    const configHome = join(fixture.root, "invalid-config");
    mkdirSync(join(configHome, "nautilus-bridge"), { recursive: true });
    writeFileSync(join(configHome, "nautilus-bridge", "harness-models.json"), "not json");
    const previous = process.env.XDG_CONFIG_HOME;
    process.env.XDG_CONFIG_HOME = configHome;
    try {
      const run = await watch(fixture, [], 2, fakeDelegate([]));
      assert.equal(run.code, 0, run.stderr);
      const lines = changeLines(run, "NBR-0006");
      assert.equal(lines.length, 2, lines.join("\n"));
      assert.match(lines[0], /^warning: Harness model config .*harness-models\.json is invalid/);
      assert.equal(lines[1], "skipped: unknown harness model x/y for pi");
    } finally {
      if (previous === undefined) delete process.env.XDG_CONFIG_HOME;
      else process.env.XDG_CONFIG_HOME = previous;
    }
  });
});

test("logs a task list read warning once over polls, and again after a poll without it", async () => {
  await withFixture([queued({ harnessModel: "x/y" })], async (fixture) => {
    charted(fixture);
    approvedTasks(fixture, "NBR-0006", "2026-11-01");
    fixture.logbook.readWarnings.document = ["sync is slow"];
    let sleeps = 0;
    const run = await withPiDefaultOnly(fixture.root, () =>
      watch(
        fixture,
        [],
        7,
        fakeDelegate([]),
        clock("2026-11-17T10:00:00Z", () => {
          sleeps += 1;
          // The sixth poll reads without the warning; the seventh with it again.
          fixture.logbook.readWarnings.document = sleeps === 5 ? [] : ["sync is slow"];
        }),
      ),
    );

    assert.equal(run.code, 0, run.stderr);
    assert.equal(changeLines(run, "NBR-0006").filter((line) => line === "warning: sync is slow").length, 2);
  });
});

test("the base falls back to origin/HEAD, then main", async () => {
  for (const [head, base] of [
    ["origin/trunk", "trunk"],
    [undefined, "main"],
  ] as const) {
    await withFixture([queued()], async (fixture) => {
      charted(fixture);
      fixture.runner.override = (command, args) =>
        command === "git" && args[2] === "symbolic-ref"
          ? head
            ? ok(`${head}\n`)
            : failed("fatal: ref refs/remotes/origin/HEAD is not a symbolic ref")
          : undefined;
      const delegated: Delegated[] = [];
      const run = await watch(fixture, [], 1, fakeDelegate(delegated));
      assert.equal(run.code, 0, run.stderr);
      assert.equal(delegated[0]?.base, base);
    });
  }
});

test("the change with the older tasks approval goes first", async () => {
  await withFixture(
    [queued({ id: "NBR-0007", branch: "feat/b" }), queued({ id: "NBR-0008", branch: "feat/a" })],
    async (fixture) => {
      charted(fixture);
      approvedTasks(fixture, "NBR-0007", "2026-11-12");
      approvedTasks(fixture, "NBR-0008", "2026-11-10");
      const delegated: Delegated[] = [];
      const run = await watch(fixture, [], 1, fakeDelegate(delegated));
      assert.equal(run.code, 0, run.stderr);
      assert.deepEqual(
        delegated.map(({ changeId }) => changeId),
        ["NBR-0008", "NBR-0007"],
      );
    },
  );
  await withFixture(
    [queued({ id: "NBR-0007", branch: "feat/b" }), queued({ id: "NBR-0008", branch: "feat/a" })],
    async (fixture) => {
      charted(fixture);
      approvedTasks(fixture, "NBR-0007", "2026-11-12");
      approvedTasks(fixture, "NBR-0008", "2026-11-10");
      const delegated: Delegated[] = [];
      const run = await watch(fixture, ["--max-agents", "1"], 1, fakeDelegate(delegated));
      assert.equal(run.code, 0, run.stderr);
      assert.deepEqual(
        delegated.map(({ changeId }) => changeId),
        ["NBR-0008"],
      );
      assert.deepEqual(claims(fixture), ["NBR-0008"]);
    },
  );
});

test("invalid settings keep last good values, warn once per reason, and recover", async () => {
  await withFixture([], async (fixture) => {
    const configHome = join(fixture.root, "config");
    const settingsFile = join(configHome, "nautilus-bridge", "settings.json");
    mkdirSync(join(settingsFile, ".."), { recursive: true });
    const save = (value: object | string): void =>
      writeFileSync(settingsFile, typeof value === "string" ? value : JSON.stringify(value));
    save({ version: 1, maxAgents: 4, maxReviews: 2, interval: 600 });
    const readSettings = (): SettingsRead => readBridgeSettings({ XDG_CONFIG_HOME: configHome }, fixture.root);
    let sleepCount = 0;
    const time = clock("2026-11-17T10:00:00Z", () => {
      sleepCount += 1;
      if (sleepCount === 1) save("{broken");
      if (sleepCount === 2) save({ version: 1, maxAgents: 0, maxReviews: 3, interval: 600 });
      if (sleepCount === 3) save({ version: 1, maxAgents: 2, maxReviews: 3, interval: 60 });
    });
    const run = await watch(fixture, [], 4, { readSettings }, time);

    assert.equal(run.code, 0, run.stderr);
    assert.match(run.lines[0] ?? "", /interval 600 seconds.*max agents 4, max reviews 2/);
    const warnings = recordsNamed(fixture, "bridge.watch.startup.warning").map(([, , body]) => body);
    assert.equal(warnings.filter((body) => body.includes("invalid JSON")).length, 1);
    assert.equal(warnings.filter((body) => body.includes('invalid "maxAgents"')).length, 1);
    assert.deepEqual(
      recordsNamed(fixture, "bridge.watch.settings.changed").map(([, , body]) => body),
      ["settings changed: max_reviews 2 → 3", "settings changed: max_agents 4 → 2, interval 600 → 60"],
    );
  });
});

test("a running watcher applies a changed delegate_untargeted at its next poll and keeps it when invalid", async () => {
  const first = queued({ targetMachine: null });
  await withFixture([first], async (fixture) => {
    charted(fixture);
    const configHome = join(fixture.root, "config");
    const settingsFile = join(configHome, "nautilus-bridge", "settings.json");
    mkdirSync(join(settingsFile, ".."), { recursive: true });
    const save = (value: object): void => writeFileSync(settingsFile, JSON.stringify(value));
    save({ version: 1, delegateUntargeted: false });
    const readSettings = (): SettingsRead => readBridgeSettings({ XDG_CONFIG_HOME: configHome }, fixture.root);
    const list = fixture.logbook.list.bind(fixture.logbook);
    let lists = 0;
    fixture.logbook.list = async (options) => {
      lists += 1;
      return list(options);
    };
    const time = clock("2026-11-17T10:00:00Z");
    let turnedOn = false;
    let broken = false;
    const sleep = async (milliseconds: number): Promise<void> => {
      time.advance(milliseconds);
      if (lists === 1 && !turnedOn) {
        turnedOn = true;
        save({ version: 1, delegateUntargeted: true });
        time.emitSignal?.("SIGHUP");
      } else if (lists === 2 && !broken) {
        broken = true;
        save({ version: 1, delegateUntargeted: "yes" });
        fixture.logbook.changes.push(queued({ id: "NBR-0007", branch: "feat/NBR-0007-other", targetMachine: null }));
      } else if (lists >= 3) time.emitSignal?.("SIGINT");
    };
    const delegated: Delegated[] = [];
    const run = await watch(fixture, [], 100, { ...fakeDelegate(delegated), readSettings, sleep }, time);

    assert.equal(run.code, 0, run.stderr);
    const started = logRecords(fixture).find((record) => record.Attributes["event.name"] === "bridge.watch.started");
    assert.equal(started?.Attributes.delegate_untargeted, false);
    assert.deepEqual(changeLines(run, first.id).slice(0, 1), [
      "skipped: no target machine; delegate_untargeted is off",
    ]);
    assert.deepEqual(
      recordsNamed(fixture, "bridge.watch.settings.changed").map(([, , body]) => body),
      ["settings changed: delegate_untargeted off → on"],
    );
    const warnings = recordsNamed(fixture, "bridge.watch.startup.warning").map(([, , body]) => body);
    assert.ok(warnings.some((body) => body.includes('invalid "delegateUntargeted"')));
    assert.deepEqual(
      delegated.map(({ changeId }) => changeId),
      [first.id, "NBR-0007"],
    );
    assert.deepEqual(claims(fixture), [first.id, "NBR-0007"]);
  });
});

test("SIGUSR1 wakes a waiting watcher to poll at once", async () => {
  await withFixture([], async (fixture) => {
    const list = fixture.logbook.list.bind(fixture.logbook);
    let lists = 0;
    fixture.logbook.list = async (options) => {
      lists += 1;
      return list(options);
    };
    const time = clock("2026-11-17T10:00:00Z");
    let sleeps = 0;
    const sleep = async (): Promise<void> => {
      sleeps += 1;
      if (sleeps === 1) time.emitSignal?.("SIGUSR1");
      else time.emitSignal?.("SIGINT");
    };
    const run = await watch(fixture, [], 1, { sleep }, time);

    assert.equal(run.code, 0, run.stderr);
    assert.equal(lists, 2);
    assert.equal(sleeps, 2);
    assert.equal(time.now().toISOString(), "2026-11-17T10:00:00.000Z");
  });
});

test("several SIGUSR1 requests during one poll start one extra poll", async () => {
  await withFixture([], async (fixture) => {
    const list = fixture.logbook.list.bind(fixture.logbook);
    let lists = 0;
    const time = clock("2026-11-17T10:00:00Z");
    fixture.logbook.list = async (options) => {
      lists += 1;
      if (lists === 1) {
        time.emitSignal?.("SIGUSR1");
        time.emitSignal?.("SIGUSR1");
        time.emitSignal?.("SIGUSR1");
      }
      return list(options);
    };
    const run = await watch(fixture, [], 1, {}, time);

    assert.equal(run.code, 0, run.stderr);
    assert.equal(lists, 2);
  });
});

test("SIGHUP during a delegation does not cancel its claim", async () => {
  const candidate = queued({ id: "NBR-0007", branch: "feat/NBR-0007-sample" });
  await withFixture([candidate], async (fixture) => {
    charted(fixture);
    const delegated: Delegated[] = [];
    const original = fakeDelegate(delegated).delegate!;
    let handler: ((signal: string) => void) | undefined;
    const run = await watch(fixture, [], 1, {
      onSignal: (listener) => {
        handler = listener;
        return () => {};
      },
      sleep: async () => handler?.("SIGINT"),
      delegate: async (request, logbook) => {
        handler?.("SIGHUP");
        return original(request, logbook);
      },
    });

    assert.equal(run.code, 0, run.stderr);
    assert.deepEqual(claims(fixture), [candidate.id]);
    assert.deepEqual(
      delegated.map(({ changeId }) => changeId),
      [candidate.id],
    );
    assert.equal(fixture.logbook.calls.filter(({ operation }) => operation === "list").length, 1);
  });
});

test("lowering max_agents between polls stops new claims and logs one change", async () => {
  const first = queued({ id: "NBR-0007", branch: "feat/NBR-0007-sample" });
  await withFixture([first], async (fixture) => {
    charted(fixture);
    let lowered = false;
    const readSettings = (): SettingsRead => ({
      path: "settings.json",
      settings: {
        trustRepository: false,
        maxAgents: lowered ? 1 : 3,
        maxReviews: 1,
        interval: 300,
        harnessType: "pi",
        harnessModel: "default",
        delegateUntargeted: false,
      },
      defaults: {
        maxAgents: false,
        maxReviews: false,
        interval: false,
        harnessType: false,
        harnessModel: false,
        delegateUntargeted: false,
      },
      warnings: [],
    });
    const time = clock("2026-11-17T10:00:00Z", () => {
      if (!lowered) {
        lowered = true;
        fixture.logbook.changes.push(queued({ id: "NBR-0008", branch: "feat/NBR-0008-sample" }));
      }
    });
    const delegated: Delegated[] = [];
    const run = await watch(fixture, [], 3, { ...fakeDelegate(delegated), readSettings }, time);

    assert.equal(run.code, 0, run.stderr);
    assert.deepEqual(claims(fixture), [first.id]);
    assert.deepEqual(
      delegated.map(({ changeId }) => changeId),
      [first.id],
    );
    assert.deepEqual(
      recordsNamed(fixture, "bridge.watch.settings.changed").map(([, , body]) => body),
      ["settings changed: max_agents 3 → 1"],
    );
  });
});

test("four held changes are kept when max_agents is lowered to two", async () => {
  const held = [1, 2, 3, 4].map((number) =>
    change({ id: `NBR-000${number}`, branch: `feat/held-${number}`, claimedBy: "laptop-1" }),
  );
  await withFixture([...held, queued()], async (fixture) => {
    charted(fixture);
    const readSettings = (): SettingsRead => ({
      path: "settings.json",
      settings: {
        trustRepository: false,
        maxAgents: 2,
        maxReviews: 1,
        interval: 300,
        harnessType: "pi",
        harnessModel: "default",
        delegateUntargeted: false,
      },
      defaults: {
        maxAgents: false,
        maxReviews: false,
        interval: false,
        harnessType: false,
        harnessModel: false,
        delegateUntargeted: false,
      },
      warnings: [],
    });
    const delegated: Delegated[] = [];
    let stateAfterPoll: WatcherState | undefined;
    const time = clock("2026-11-17T10:00:00Z", () => {
      stateAfterPoll = readState(fixture);
    });
    const run = await watch(fixture, [], 1, { ...fakeDelegate(delegated), readSettings }, time);
    assert.equal(run.code, 0, run.stderr);
    assert.deepEqual(
      [
        stateAfterPoll?.agents_held,
        stateAfterPoll?.max_agents,
        stateAfterPoll?.reviews_running,
        stateAfterPoll?.max_reviews,
      ],
      [4, 2, 0, 1],
    );
    assert.deepEqual(delegated, []);
    assert.deepEqual(claims(fixture), []);
    assert.deepEqual(
      fixture.logbook.changes.filter((change) => change.claimedBy === "laptop-1").map(({ id }) => id),
      held.map(({ id }) => id),
    );
  });
});

test("with --max-agents 1 and one held change, no claim is made", async () => {
  const held = change({ id: "NBR-0005", branch: "feat/held", claimedBy: "laptop-1" });
  await withFixture([held, queued()], async (fixture) => {
    charted(fixture);
    const delegated: Delegated[] = [];
    const run = await watch(fixture, ["--max-agents", "1"], 1, fakeDelegate(delegated));
    assert.equal(run.code, 0, run.stderr);
    assert.deepEqual(claims(fixture), []);
    assert.deepEqual(delegated, []);
  });
});

test("changes with a merged or closed merge request, or done, are not held", async () => {
  const changes = [
    change({
      id: "NBR-0003",
      branch: "feat/one",
      claimedBy: "laptop-1",
      mergeRequest: URL_ONE,
      mergeRequestStatus: "closed",
    }),
    change({
      id: "NBR-0004",
      branch: "feat/two",
      claimedBy: "laptop-1",
      documents: { spec: "done", plan: "approved", tasks: "approved" },
    }),
    change({ id: "NBR-0005", branch: "feat/three", claimedBy: "laptop-2" }),
    queued(),
  ];
  await withFixture(changes, async (fixture) => {
    charted(fixture);
    fixture.runner.host.set("feat/one", [gh("CLOSED")]);
    const delegated: Delegated[] = [];
    const run = await watch(fixture, ["--max-agents", "1"], 1, fakeDelegate(delegated));
    assert.equal(run.code, 0, run.stderr);
    assert.deepEqual(
      delegated.map(({ changeId }) => changeId),
      ["NBR-0006"],
    );
  });
});

test("max-agents flags are removed regardless of their value", async () => {
  await withFixture([], async (fixture) => {
    for (const args of [["--max-agents", "0"], ["--max-agents", "x"], ["--max-agents"], ["--max-agents", "1.5"]]) {
      const run = await watch(fixture, args, 1, { rawArgs: true });
      assert.equal(run.code, 1, args.join(" "));
      assert.match(run.stderr, /bridge settings/);
    }
    assert.equal(fixture.runner.calls.length, 0);
  });
});

test("the start line names the machine and the agent limit", async () => {
  await withFixture([], async (fixture) => {
    const run = await watch(fixture, ["--max-agents", "2"]);
    assert.match(
      run.lines[0],
      / watch started, interval 300 seconds, machine laptop-1, max agents 2, max reviews 1, process ID 1000, backend Herdr TUI$/,
    );
    const standard = await watch(fixture);
    assert.match(standard.lines[0], /, max agents 3, max reviews 1, .*backend Herdr TUI$/);
  });
});

test("--max-reviews defaults to 1 and accepts 2", async () => {
  await withFixture([], async (fixture) => {
    const standard = await watch(fixture);
    assert.equal(standard.code, 0, standard.stderr);
    assert.match(standard.lines[0], /, max reviews 1, /);
    const two = await watch(fixture, ["--max-reviews", "2"]);
    assert.equal(two.code, 0, two.stderr);
    assert.match(two.lines[0], /, max agents 3, max reviews 2, /);
  });
});

test("max-reviews flags are removed regardless of their value", async () => {
  await withFixture([], async (fixture) => {
    for (const args of [
      ["--max-reviews", "0"],
      ["--max-reviews", "-1"],
      ["--max-reviews", "1.5"],
      ["--max-reviews", "abc"],
      ["--max-reviews"],
    ]) {
      const run = await watch(fixture, args, 1, { rawArgs: true });
      assert.equal(run.code, 1, args.join(" "));
      assert.match(run.stderr, /bridge settings/, args.join(" "));
    }
    assert.equal(fixture.runner.calls.length, 0);
  });
});

test("a paused watcher adds the pause to its start line and --once stays unchanged", async () => {
  await withFixture([queued()], async (fixture) => {
    charted(fixture);
    mkdirSync(fixture.state, { recursive: true });
    writeFileSync(join(fixture.state, "delegation-paused"), "2026-11-17T10:00:00.000Z\n");
    const delegated: Delegated[] = [];

    const paused = await watch(fixture, [], 1, fakeDelegate(delegated));
    assert.equal(paused.code, 0, paused.stderr);
    assert.match(paused.lines[0], /, delegation paused, backend Herdr TUI$/);
    assert.deepEqual(claims(fixture), []);
    assert.deepEqual(delegated, []);

    const once = await watch(fixture, ["--once"]);
    assert.equal(once.code, 0, once.stderr);
    assert.match(once.lines[0], / watch started once,/);
    assert.match(once.lines[0], /backend Herdr TUI$/);
    assert.doesNotMatch(once.lines[0], /delegation paused/);
    assert.deepEqual(claims(fixture), []);

    const resumed = await watch(fixture, ["--resume"]);
    assert.equal(resumed.code, 0, resumed.stderr);
    const afterResume = await watch(fixture, [], 1, fakeDelegate(delegated));
    assert.equal(afterResume.code, 0, afterResume.stderr);
    assert.deepEqual(claims(fixture), ["NBR-0006"]);
    assert.deepEqual(
      delegated.map(({ changeId }) => changeId),
      ["NBR-0006"],
    );
  });
});

test("an invalid machine name refuses the start", async () => {
  await withFixture([queued()], async (fixture) => {
    const run = await watch(fixture, [], 1, { environment: { NAUTILUS_MACHINE: "My_Box" } });
    assert.equal(run.code, 1);
    assert.match(run.stderr, /'My_Box'.*NAUTILUS_MACHINE/s);
    assert.equal(run.stdout, "");
    assert.equal(fixture.runner.calls.length, 0);
    const host = await watch(fixture, [], 1, {
      environment: { NAUTILUS_MACHINE: undefined },
      hostname: () => "My_Box",
    });
    assert.equal(host.code, 1);
    assert.match(host.stderr, /'my_box'.*NAUTILUS_MACHINE/s);
  });
});

test("a refused claim starts nothing, is logged once over two polls, and the next change is still tried", async () => {
  for (const refusal of [
    "cannot claim NBR-0006: it is claimed by laptop-2",
    "cannot reach the remote of changes/ (and the repository exists.)",
  ]) {
    await withFixture([queued(), queued({ id: "NBR-0007", branch: "feat/NBR-0007" })], async (fixture) => {
      charted(fixture);
      const claim = fixture.logbook.claim.bind(fixture.logbook);
      fixture.logbook.claim = async (id, fields) =>
        id === "NBR-0006" ? { ok: false, error: refusal, refused: true, warnings: [] } : claim(id, fields);
      const delegated: Delegated[] = [];
      const run = await watch(fixture, ["--max-agents", "1"], 2, fakeDelegate(delegated));
      assert.equal(run.code, 0, run.stderr);
      assert.deepEqual(changeLines(run, "NBR-0006"), [`not claimed: ${refusal}`]);
      assert.deepEqual(
        delegated.map(({ changeId }) => changeId),
        ["NBR-0006", "NBR-0007"],
      );
      assert.equal(fixture.logbook.changes[0].claimedBy, null);
      assert.deepEqual(Object.keys(readState(fixture)?.needsOwner ?? {}), []);
    });
  }
});

test("a claim that fails for another reason is retried for the change", async () => {
  await withFixture([queued()], async (fixture) => {
    charted(fixture);
    fixture.logbook.failures.claim = "Logbook claim failed: npm ERR! missing script: logbook";
    const delegated: Delegated[] = [];
    const run = await watch(fixture, [], 1, fakeDelegate(delegated));
    assert.equal(run.code, 0, run.stderr);
    assert.deepEqual(changeLines(run, "NBR-0006"), [
      "retrying: Logbook claim failed: npm ERR! missing script: logbook (attempt 1, next in 5m)",
    ]);
    assert.deepEqual(
      delegated.map(({ changeId }) => changeId),
      ["NBR-0006"],
    );
    assert.equal(existsSync(lockPath(fixture)), false);
  });
});

test("a ticket mismatch is logged once, stays unclaimed, and does not block the next change", async () => {
  const mismatching = queued({ id: "ABC-0049", branch: "feat/ABC-0049-sample", ticket: "XYZ-77" });
  const matching = queued({ id: "ABC-0050", ticket: "ABC-1234", branch: "feat/ABC-0050-sample" });
  await withFixture([mismatching, matching], async (fixture) => {
    charted(fixture, { resolved_ticket_key: "ABC" });
    const delegated: Delegated[] = [];

    const run = await watch(fixture, [], 2, fakeDelegate(delegated));

    assert.equal(run.code, 0, run.stderr);
    assert.deepEqual(changeLines(run, "ABC-0049"), [
      "skipped: ticket XYZ-77 does not match ticket key ABC; expected ABC-<number>",
    ]);
    assert.deepEqual(claims(fixture), ["ABC-0050"]);
    assert.equal(fixture.logbook.changes[0].queued, true);
    assert.equal(fixture.logbook.changes[0].claimedBy, null);
    assert.deepEqual(
      delegated.map(({ changeId }) => changeId),
      ["ABC-0050"],
    );
  });
});

test("a ticket key added in Charts applies to a queued change on the next poll", async () => {
  const mismatching = queued({ id: "ABC-0049", branch: "feat/ABC-0049-sample", ticket: "XYZ-77" });
  await withFixture([mismatching], async (fixture) => {
    const path = charted(fixture);
    fixture.runner.missingHarnesses.add("pi");
    fixture.runner.override = (command) => {
      if (command !== "sh") return undefined;
      fixture.runner.charts.set("demo", {
        local_path: path,
        local_path_status: "ok",
        resolved_ticket_key: "ABC",
      });
      return failed("");
    };
    const delegated: Delegated[] = [];

    const run = await watch(fixture, [], 2, fakeDelegate(delegated));

    assert.equal(run.code, 0, run.stderr);
    assert.deepEqual(changeLines(run, "ABC-0049"), [
      "skipped: Pi is not on this machine's PATH (command -v pi finds nothing). Install it or add it to PATH, then try again.",
      "skipped: ticket XYZ-77 does not match ticket key ABC; expected ABC-<number>",
    ]);
    assert.deepEqual(claims(fixture), []);
    assert.equal(fixture.logbook.changes[0].queued, true);
    assert.equal(fixture.logbook.changes[0].claimedBy, null);
    assert.deepEqual(delegated, []);
  });
});

test("a repository without an ok local path is not claimed and is logged once", async () => {
  await withFixture([queued()], async (fixture) => {
    makeChartsAvailable(fixture);
    fixture.runner.charts.set("demo", { local_path: "/nowhere", local_path_status: "missing" });
    const delegated: Delegated[] = [];
    const run = await watch(fixture, [], 2, fakeDelegate(delegated));
    assert.equal(run.code, 0, run.stderr);
    assert.deepEqual(claims(fixture), []);
    assert.deepEqual(changeLines(run, "NBR-0006"), ["skipped: the repository demo has no local path on this machine"]);
  });
});

test("on herdr-core with Charts outside its range a queued change notes the reason, not a missing local path", async () => {
  await withFixture([queued()], async (fixture) => {
    const repository = charted(fixture);
    const hc = new InMemoryHc(() => 0);
    fixture.runner.override = (command, args) => {
      if (command === "hc") {
        if (args[0] === "--version") return ok("hc 0.1.22\n");
        if (args[0] === "server" && args[1] === "status") return ok(JSON.stringify({ version: "0.1.22" }));
        return hc.run(command, args);
      }
      if (command === "git" && args[2] === "rev-parse") return ok(`${repository}\n`);
      return undefined;
    };
    chartsReports(fixture, "3.1.0");
    const delegated: Delegated[] = [];
    const run = await watch(fixture, ["--backend", "hc"], 2, {
      environment: { HC_TERMINAL_ID: undefined, HERDR_ENV: undefined },
      ...fakeDelegate(delegated),
    });
    assert.equal(run.code, 0, run.stderr);
    const lines = changeLines(run, "NBR-0006");
    assert.deepEqual(lines, ["skipped: Charts was skipped because version 3.1.0 is outside supported range ^0.1."]);
    assert.ok(lines.every((line) => !/no local path/.test(line)));
    assert.deepEqual(claims(fixture), []);
    assert.deepEqual(delegated, []);
    assertNoHerdrCall(fixture.runner.calls);
  });
});

test("an unlisted repository is skipped once over two polls without a claim", async () => {
  await withFixture([queued({ repository: "unlisted" })], async (fixture) => {
    makeChartsAvailable(fixture);
    fixture.runner.override = (command, args) =>
      chartsCommand(command, args)
        ? { code: 2, stdout: JSON.stringify({ error: { code: "entry-not-found", message: "not listed" } }), stderr: "" }
        : undefined;
    const delegated: Delegated[] = [];
    const run = await watch(fixture, [], 2, fakeDelegate(delegated));
    assert.equal(run.code, 0, run.stderr);
    assert.deepEqual(changeLines(run, "NBR-0006"), ["skipped: Charts does not list unlisted"]);
    assert.deepEqual(claims(fixture), []);
    assert.deepEqual(delegated, []);
  });
});

test("an unlisted repository does not block a listed change in the same poll", async () => {
  const unlisted = queued({ repository: "unlisted" });
  const listed = queued({ id: "NBR-0007", branch: "feat/NBR-0007" });
  await withFixture([unlisted, listed], async (fixture) => {
    const path = charted(fixture);
    fixture.runner.override = (command, args) =>
      chartsCommand(command, args) && args.includes("unlisted")
        ? { code: 2, stdout: JSON.stringify({ error: { code: "entry-not-found", message: "not listed" } }), stderr: "" }
        : undefined;
    const delegated: Delegated[] = [];
    const run = await watch(fixture, [], 1, fakeDelegate(delegated));
    assert.equal(run.code, 0, run.stderr);
    assert.deepEqual(changeLines(run, "NBR-0006"), ["skipped: Charts does not list unlisted"]);
    assert.deepEqual(claims(fixture), ["NBR-0007"]);
    assert.deepEqual(
      delegated.map(({ changeId, repoPath }) => ({ changeId, repoPath })),
      [{ changeId: "NBR-0007", repoPath: path }],
    );
  });
});

test("a change whose harness is not on PATH is skipped once over two polls without a claim", async () => {
  await withFixture([queued({ harnessType: "claude" })], async (fixture) => {
    charted(fixture);
    fixture.runner.missingHarnesses.add("claude");
    const delegated: Delegated[] = [];
    const run = await watch(fixture, [], 2, fakeDelegate(delegated));
    assert.equal(run.code, 0, run.stderr);
    assert.deepEqual(changeLines(run, "NBR-0006"), [
      "skipped: Claude is not on this machine's PATH (command -v claude finds nothing). Install it or add it to PATH, then try again.",
    ]);
    assert.deepEqual(claims(fixture), []);
    assert.deepEqual(delegated, []);
    assert.equal(fixture.runner.commands("sh", "-c", 'command -v "$1"', "sh", "claude").length, 2);
    assert.match(run.lines.at(-1)!, / watch stopped$/);
  });
});

test("a missing harness does not block a later change, or count toward --max-agents", async () => {
  for (const args of [[], ["--max-agents", "1"]]) {
    const missing = queued({ harnessType: "claude" });
    const installed = queued({ id: "NBR-0007", branch: "feat/NBR-0007" });
    await withFixture([missing, installed], async (fixture) => {
      charted(fixture);
      approvedTasks(fixture, "NBR-0006", "2026-11-10");
      approvedTasks(fixture, "NBR-0007", "2026-11-12");
      fixture.runner.missingHarnesses.add("claude");
      const delegated: Delegated[] = [];
      const run = await watch(fixture, args, 1, fakeDelegate(delegated));
      assert.equal(run.code, 0, run.stderr);
      assert.deepEqual(changeLines(run, "NBR-0006"), [
        "skipped: Claude is not on this machine's PATH (command -v claude finds nothing). Install it or add it to PATH, then try again.",
      ]);
      assert.deepEqual(claims(fixture), ["NBR-0007"]);
      assert.deepEqual(
        delegated.map(({ changeId, harnessType }) => ({ changeId, harnessType })),
        [{ changeId: "NBR-0007", harnessType: "pi" }],
      );
    });
  }
});

test("a harness installed while the watcher runs is used from the next poll", async () => {
  await withFixture([queued({ harnessType: "claude" })], async (fixture) => {
    charted(fixture);
    let checks = 0;
    fixture.runner.override = (command) => (command === "sh" && ++checks === 1 ? failed("") : undefined);
    const delegated: Delegated[] = [];
    const run = await watch(fixture, [], 2, fakeDelegate(delegated));
    assert.equal(run.code, 0, run.stderr);
    assert.deepEqual(changeLines(run, "NBR-0006"), [
      "skipped: Claude is not on this machine's PATH (command -v claude finds nothing). Install it or add it to PATH, then try again.",
      "delegated feat/NBR-0006-sample with harness type claude",
    ]);
    assert.deepEqual(claims(fixture), ["NBR-0006"]);
    assert.deepEqual(
      delegated.map(({ changeId }) => changeId),
      ["NBR-0006"],
    );
  });
});

test("a failed harness check is skipped once over three polls, and the change is delegated once it passes", async () => {
  await withFixture([queued()], async (fixture) => {
    charted(fixture);
    let checks = 0;
    fixture.runner.override = (command, args) =>
      command === "/usr/local/bin/pi" && args[0] === "--list-models" && ++checks <= 3
        ? ok("No models available\n")
        : undefined;
    const delegated: Delegated[] = [];
    const run = await watch(fixture, [], 4, fakeDelegate(delegated));
    assert.equal(run.code, 0, run.stderr);
    const lines = changeLines(run, "NBR-0006");
    assert.equal(lines.length, 2);
    assert.match(lines[0], /^skipped: Pi has no model on this machine .*\/login/);
    assert.equal(lines[1], "delegated feat/NBR-0006-sample with harness type pi");
    assert.equal(checks, 4);
    assert.deepEqual(claims(fixture), ["NBR-0006"]);
    assert.deepEqual(
      delegated.map(({ changeId, harnessChecked }) => ({ changeId, harnessChecked })),
      [{ changeId: "NBR-0006", harnessChecked: true }],
    );
    assert.deepEqual(Object.keys(readState(fixture)?.needsOwner ?? {}), []);
  });
});

test("other Charts failures before a claim are retried for the change", async () => {
  const failures = [
    { stdout: "", stderr: "charts broke" },
    {
      stdout: JSON.stringify({ error: { code: "charts-error", message: "unknown entry ID: demo-other" } }),
      stderr: "",
    },
  ];
  for (const failure of failures) {
    await withFixture([queued()], async (fixture) => {
      makeChartsAvailable(fixture);
      fixture.runner.override = (command, args) => (chartsCommand(command, args) ? { code: 2, ...failure } : undefined);
      const delegated: Delegated[] = [];
      const run = await watch(fixture, [], 1, fakeDelegate(delegated));
      assert.equal(run.code, 0, run.stderr);
      assert.match(changeLines(run, "NBR-0006").join("\n"), /^retrying: charts show failed/);
      assert.deepEqual(claims(fixture), []);
      assert.deepEqual(delegated, []);
    });
  }
});

test("the watcher passes a detected backend to delegation after its environment changes", async () => {
  await withFixture([queued({ branch: "bad..name" })], async (fixture) => {
    const repository = charted(fixture);
    const environment: Environment = {
      HERDR_ENV: "1",
      NAUTILUS_HOME: fixture.root,
      NAUTILUS_LOGBOOK: fixture.logbookPath,
      NAUTILUS_CHARTS: fixture.chartsPath,
      XDG_STATE_HOME: join(fixture.root, "state"),
      NAUTILUS_MACHINE: "laptop-1",
    };
    fixture.runner.override = (command, args) => {
      if (command === "herdr" && args[0] === "workspace" && args[1] === "list") {
        delete environment.HERDR_ENV;
        return ok(JSON.stringify({ result: { workspaces: [] } }));
      }
      if (command === "git" && args[0] === "check-ref-format") return failed("invalid branch");
      if (command === "git" && args[2] === "rev-parse") return ok(`${repository}\n`);
      return undefined;
    };
    let handler: ((signal: string) => void) | undefined;
    let stdout = "";
    let stderr = "";
    const code = await runWatch([], {
      runner: fixture.runner,
      environment,
      homeDirectory: fixture.root,
      logbook: fixture.logbook,
      now: () => new Date("2026-11-17T10:05:00.123Z"),
      sleep: async () => handler?.("SIGINT"),
      onSignal: (listener) => {
        handler = listener;
        return () => undefined;
      },
      processId: 1000,
      isAlive: () => false,
      temporaryDirectory: fixture.root,
      stdout: (text) => {
        stdout += text;
      },
      stderr: (text) => {
        stderr += text;
      },
    });
    assert.equal(code, 0, stdout);
    assert.equal(environment.HERDR_ENV, undefined);
    assert.deepEqual(claims(fixture), []);
    assert.match(stdout, /NBR-0006 skipped: 'bad\.\.name' is not a valid Git branch name/);
    assert.doesNotMatch(stdout, /not-in-herdr/);
    assert.deepEqual(fixture.runner.commands("herdr", "worktree", "create"), []);
  });
});

test("the watcher claims and delegates a queued change through hc outside both terminals", async () => {
  await withFixture([queued()], async (fixture) => {
    const repository = charted(fixture);
    const hc = new InMemoryHc(() => 0);
    fixture.runner.override = (command, args) => {
      if (command === "hc") {
        if (args[0] === "--version") return ok("hc 0.1.22\n");
        if (args[0] === "server" && args[1] === "status") return ok(JSON.stringify({ version: "0.1.22" }));
        return hc.run(command, args);
      }
      if (command === "git" && args[2] === "rev-parse") return ok(`${repository}\n`);
      return undefined;
    };
    const run = await watch(fixture, ["--backend", "hc"], 1, {
      environment: { HC_TERMINAL_ID: undefined, HERDR_ENV: undefined },
    });
    assert.equal(run.code, 0, run.stderr);
    assert.deepEqual(claims(fixture), ["NBR-0006"]);
    assert.deepEqual(changeLines(run, "NBR-0006"), ["delegated feat/NBR-0006-sample with harness type pi"]);
    const agents = hc.terminals.filter((terminal) => terminal.labels["nautilus.role"] === "implementation");
    assert.equal(agents.length, 1);
    assert.equal(agents[0].sent.length, 1);
    assertNoHerdrCall(fixture.runner.calls);
  });
});

test("delegate claims after its checks and before creating a Herdr worktree", async () => {
  const { delegateQueued } = await import("../../../src/stations/helm/delegate-queued.ts");
  await withFixture([queued()], async (fixture) => {
    const path = charted(fixture);
    const herdrBeforeClaim: number[] = [];
    const creationsBeforeClaim: number[] = [];
    const callsAtClaim: number[] = [];
    const logbookCallsAtClaim: string[][] = [];
    const claim = fixture.logbook.claim.bind(fixture.logbook);
    fixture.logbook.claim = async (id, fields) => {
      callsAtClaim.push(fixture.runner.calls.length);
      logbookCallsAtClaim.push(fixture.logbook.calls.map(({ operation }) => operation));
      herdrBeforeClaim.push(
        fixture.runner.calls.filter(
          ({ command, args }) => command === "herdr" && args[0] === "worktree" && args[1] === "list",
        ).length,
      );
      creationsBeforeClaim.push(
        fixture.runner.calls.filter(
          ({ command, args }) => command === "herdr" && args[0] === "worktree" && args[1] === "create",
        ).length,
      );
      return claim(id, fields);
    };
    const runner = fixture.runner;
    runner.override = (command, args) => {
      if (command === "git" && args[2] === "rev-parse") return ok(`${path}\n`);
      if (command === "git" && args[2] === "remote") return ok(`${GITHUB}\n`);
      if (command === "herdr" && args[0] === "worktree" && args[1] === "create")
        return failed("cannot create the worktree");
      return undefined;
    };
    const environment = {
      HERDR_ENV: "1",
      NAUTILUS_HOME: fixture.root,
      NAUTILUS_LOGBOOK: fixture.logbookPath,
      NAUTILUS_CHARTS: fixture.chartsPath,
      NAUTILUS_MACHINE: "laptop-1",
    };
    const run = await watch(fixture, [], 1, {
      environment,
      delegate: (request, logbook) =>
        delegateQueued(request, logbook, {
          runner,
          environment,
          homeDirectory: fixture.root,
          runtime: { now: () => 0, sleep: async () => {} },
        }),
    });
    assert.equal(run.code, 0, run.stderr);
    assert.deepEqual(herdrBeforeClaim, [1]);
    assert.deepEqual(creationsBeforeClaim, [0]);
    assert.equal(callsAtClaim.length, 1);
    assert.ok(
      fixture.runner.calls.findIndex(({ command, args }) => command === "git" && args[2] === "fetch") < callsAtClaim[0],
    );
    assert.ok(logbookCallsAtClaim[0].includes("document"));
    assert.deepEqual(claims(fixture), ["NBR-0006"]);
    const lines = changeLines(run, "NBR-0006");
    assert.equal(lines.length, 1);
    assert.match(
      lines[0],
      /^error: delegation failed after the claim, which is kept: Could not create the Herdr worktree: cannot create the worktree\. Resume with bridge delegate NBR-0006 --resume --branch feat\/NBR-0006-sample --base main --harness-type pi, or release/,
    );
    assert.equal(fixture.logbook.changes[0].claimedBy, "laptop-1");
    assert.equal(
      fixture.logbook.calls.some(({ operation }) => (operation as string) === "release"),
      false,
    );
    assert.equal(existsSync(lockPath(fixture)), false);
    assert.match(run.lines.at(-1)!, / watch stopped$/);
  });
});

test("a delegation failing after the claim on unparsable Herdr output logs its excerpt", async () => {
  const { delegateQueued } = await import("../../../src/stations/helm/delegate-queued.ts");
  await withFixture([queued()], async (fixture) => {
    const path = charted(fixture);
    fixture.runner.override = (command, args) => {
      if (command === "git" && args[2] === "rev-parse") return ok(`${path}\n`);
      if (command === "git" && args[2] === "remote") return ok(`${GITHUB}\n`);
      if (command === "herdr" && args[0] === "worktree" && args[1] === "create")
        return ok("not json at all\nsecond line");
      return undefined;
    };
    const environment = {
      HERDR_ENV: "1",
      NAUTILUS_HOME: fixture.root,
      NAUTILUS_LOGBOOK: fixture.logbookPath,
      NAUTILUS_CHARTS: fixture.chartsPath,
      NAUTILUS_MACHINE: "laptop-1",
    };
    const run = await watch(fixture, [], 1, {
      environment,
      delegate: (request, logbook) =>
        delegateQueued(request, logbook, {
          runner: fixture.runner,
          environment,
          homeDirectory: fixture.root,
          runtime: { now: () => 0, sleep: async () => {} },
        }),
    });
    assert.equal(run.code, 0, run.stderr);
    const lines = changeLines(run, "NBR-0006");
    assert.equal(lines.length, 1);
    assert.match(
      lines[0],
      /^error: delegation failed after the claim, which is kept: .*returned invalid JSON: not json at all second line/,
    );
  });
});

test("a failed base fetch stays unclaimed and is retried", async () => {
  const { delegateQueued } = await import("../../../src/stations/helm/delegate-queued.ts");
  await withFixture([queued()], async (fixture) => {
    const path = charted(fixture);
    fixture.runner.fetchFails = true;
    fixture.runner.override = (command, args) => {
      if (command === "git" && args[2] === "rev-parse") return ok(`${path}\n`);
      if (command === "git" && args[2] === "remote") return ok(`${GITHUB}\n`);
      return undefined;
    };
    const environment = {
      HERDR_ENV: "1",
      NAUTILUS_HOME: fixture.root,
      NAUTILUS_LOGBOOK: fixture.logbookPath,
      NAUTILUS_CHARTS: fixture.chartsPath,
      NAUTILUS_MACHINE: "laptop-1",
    };
    const run = await watch(fixture, [], 1, {
      environment,
      delegate: (request, logbook) =>
        delegateQueued(request, logbook, {
          runner: fixture.runner,
          environment,
          homeDirectory: fixture.root,
          runtime: { now: () => 0, sleep: async () => {} },
        }),
    });

    assert.equal(run.code, 0, run.stderr);
    const lines = changeLines(run, "NBR-0006");
    assert.equal(lines.length, 1);
    assert.ok(
      lines[0].startsWith(
        `retrying: Could not fetch main from origin in ${path}: fatal: couldn't find remote ref. Nothing was delegated.`,
      ),
      lines[0],
    );
    assert.equal(fixture.logbook.changes[0].claimedBy, null);
    assert.equal(fixture.logbook.calls.filter(({ operation }) => operation === "claim").length, 0);
    assert.deepEqual(Object.keys(readState(fixture)?.needsOwner ?? {}), []);
    assert.equal(
      fixture.runner.calls.some(({ command, args }) => command === "herdr" && args[0] === "worktree"),
      false,
    );
    assert.equal(existsSync(lockPath(fixture)), false);
  });
});

test("approval, prerequisites, and ticket changes stop delegate before claiming", async () => {
  const { delegateQueued } = await import("../../../src/stations/helm/delegate-queued.ts");
  for (const reason of ["prerequisites", "approval", "ticket"] as const) {
    await withFixture([queued()], async (fixture) => {
      charted(fixture, { resolved_ticket_key: "ABC" });
      const environment = {
        HERDR_ENV: "1",
        NAUTILUS_HOME: fixture.root,
        NAUTILUS_LOGBOOK: fixture.logbookPath,
        NAUTILUS_CHARTS: fixture.chartsPath,
        NAUTILUS_MACHINE: "laptop-1",
      };
      const calls: string[] = [];
      const run = await watch(fixture, [], 1, {
        environment,
        delegate: async (request, logbook) => {
          calls.push(reason);
          const change = fixture.logbook.changes[0];
          if (reason === "prerequisites") change.prerequisites = [{ id: "NLO-0011", status: "approved" }];
          if (reason === "approval") change.documents.spec = "draft";
          if (reason === "ticket") change.ticket = "XYZ-77";
          return delegateQueued(request, logbook, {
            runner: fixture.runner,
            environment,
            homeDirectory: fixture.root,
            runtime: { now: () => 0, sleep: async () => {} },
          });
        },
      });

      assert.equal(run.code, 0, run.stderr);
      assert.deepEqual(calls, [reason]);
      assert.match(changeLines(run, "NBR-0006")[0], /^retrying: /);
      assert.deepEqual(claims(fixture), []);
      assert.equal(fixture.logbook.changes[0].claimedBy, null);
      assert.deepEqual(Object.keys(readState(fixture)?.needsOwner ?? {}), []);
    });
  }
});

test("a recorded remote mismatch is retried before the claim", async () => {
  const { delegateQueued } = await import("../../../src/stations/helm/delegate-queued.ts");
  await withFixture([queued({ remote: "git@gitlab.example:group/demo.git" })], async (fixture) => {
    charted(fixture);
    const environment = {
      HERDR_ENV: "1",
      NAUTILUS_HOME: fixture.root,
      NAUTILUS_LOGBOOK: fixture.logbookPath,
      NAUTILUS_CHARTS: fixture.chartsPath,
      NAUTILUS_MACHINE: "laptop-1",
    };
    const run = await watch(fixture, [], 1, {
      environment,
      delegate: (request, logbook) =>
        delegateQueued(request, logbook, {
          runner: fixture.runner,
          environment,
          homeDirectory: fixture.root,
          runtime: { now: () => 0, sleep: async () => {} },
        }),
    });

    assert.equal(run.code, 0, run.stderr);
    assert.match(
      changeLines(run, "NBR-0006")[0],
      /^retrying: the Logbook records remote .* but this delegation uses remote /,
    );
    assert.deepEqual(claims(fixture), []);
    assert.equal(fixture.logbook.changes[0].claimedBy, null);
    assert.deepEqual(Object.keys(readState(fixture)?.needsOwner ?? {}), []);
  });
});

test("a released claim with an existing worktree is skipped once over later polls", async () => {
  await withFixture([queued()], async (fixture) => {
    charted(fixture);
    const resumeCommand =
      "bridge delegate NBR-0006 --resume --branch feat/NBR-0006-sample --base main --harness-type pi";
    let calls = 0;
    const run = await watch(
      fixture,
      [],
      3,
      {
        delegate: async (request, logbook) => {
          calls += 1;
          if (calls === 1) {
            const claim = await logbook.claim(request.changeId, {
              machine: "laptop-1",
              remote: GITHUB,
              branch: request.branch,
            });
            assert.equal(claim.ok, true);
            return { ok: false, message: "Could not send the prompt.", claimed: true };
          }
          return {
            ok: false,
            message: "worktree already exists",
            code: "worktree-exists",
            claimed: false,
            worktree: WORKTREE,
            resume_command: resumeCommand,
          };
        },
      },
      clock("2026-11-17T10:00:00Z", () => {
        if (fixture.logbook.changes[0].claimedBy === "laptop-1") fixture.logbook.changes[0].claimedBy = null;
      }),
    );

    assert.equal(run.code, 0, run.stderr);
    assert.equal(calls, 3);
    assert.deepEqual(claims(fixture), ["NBR-0006"]);
    assert.deepEqual(changeLines(run, "NBR-0006"), [
      `error: delegation failed after the claim, which is kept: Could not send the prompt. Resume with ${resumeCommand}, or release the claim with the Logbook.`,
      `skipped: a worktree for feat/NBR-0006-sample exists at ${WORKTREE}; resume with ${resumeCommand}, or unqueue the change`,
    ]);
    assert.equal(fixture.logbook.changes[0].claimedBy, null);
    assert.deepEqual(Object.keys(readState(fixture)?.needsOwner ?? {}), []);
  });
});

test("a worktree-exists skip does not take a --max-agents slot", async () => {
  const first = queued();
  const second = queued({ id: "NBR-0007", branch: "feat/NBR-0007-sample" });
  await withFixture([first, second], async (fixture) => {
    charted(fixture);
    const resumeCommand =
      "bridge delegate NBR-0006 --resume --branch feat/NBR-0006-sample --base main --harness-type pi";
    const delegated: string[] = [];
    const run = await watch(fixture, ["--max-agents", "1"], 1, {
      delegate: async (request, logbook) => {
        delegated.push(request.changeId);
        if (request.changeId === first.id) {
          return {
            ok: false,
            message: "worktree already exists",
            code: "worktree-exists",
            claimed: false,
            worktree: WORKTREE,
            resume_command: resumeCommand,
          };
        }
        const claim = await logbook.claim(request.changeId, {
          machine: "laptop-1",
          remote: GITHUB,
          branch: request.branch,
        });
        assert.equal(claim.ok, true);
        return { ok: true, message: "Delegation prompt sent.", claimed: true };
      },
    });

    assert.equal(run.code, 0, run.stderr);
    assert.deepEqual(delegated, [first.id, second.id]);
    assert.deepEqual(claims(fixture), [second.id]);
    assert.deepEqual(changeLines(run, first.id), [
      `skipped: a worktree for ${first.branch} exists at ${WORKTREE}; resume with ${resumeCommand}, or unqueue the change`,
    ]);
    assert.deepEqual(changeLines(run, second.id), [`delegated ${second.branch} with harness type pi`]);
  });
});

test("a usage error from delegate before the claim skips only that change, once, and does not stop the watcher", async () => {
  const first = queued();
  const second = queued({ id: "NBR-0007", branch: "feat/NBR-0007-sample" });
  const message =
    "/repos/demo has no commits yet, so base main names no commit. Make a first commit on main and delegate again. Nothing was delegated.";
  const emptyRepository = {
    ok: false,
    message,
    code: "usage",
    claimed: false,
    error: bridgeError("usage", message),
  } as const;
  const claimAndSucceed = async (
    request: { changeId: string; branch: string },
    logbook: WatchDependencies["logbook"],
  ) => {
    const claim = await logbook!.claim(request.changeId, {
      machine: "laptop-1",
      remote: GITHUB,
      branch: request.branch,
    });
    assert.equal(claim.ok, true);
    return { ok: true, message: "Delegation prompt sent.", claimed: true } as const;
  };

  // The skip does not take the only --max-agents slot.
  await withFixture([first, second], async (fixture) => {
    charted(fixture);
    const run = await watch(fixture, ["--max-agents", "1"], 1, {
      delegate: async (request, logbook) =>
        request.changeId === first.id ? emptyRepository : claimAndSucceed(request, logbook),
    });
    assert.equal(run.code, 0, run.stderr);
    assert.deepEqual(changeLines(run, first.id), [`skipped: ${message}`]);
    assert.deepEqual(changeLines(run, second.id), [`delegated ${second.branch} with harness type pi`]);
  });

  await withFixture([first, second], async (fixture) => {
    charted(fixture);
    let firstCalls = 0;
    let stateBeforeSuccess: WatcherState | undefined;
    const run = await watch(fixture, ["--max-agents", "2"], 3, {
      delegate: async (request, logbook) => {
        if (request.changeId !== first.id) return claimAndSucceed(request, logbook);
        firstCalls += 1;
        if (firstCalls < 3) return emptyRepository;
        stateBeforeSuccess = readState(fixture);
        return claimAndSucceed(request, logbook);
      },
    });

    assert.equal(run.code, 0, run.stderr);
    assert.equal(firstCalls, 3);
    assert.deepEqual(changeLines(run, first.id), [
      `skipped: ${message}`,
      `delegated ${first.branch} with harness type pi`,
    ]);
    assert.deepEqual(changeLines(run, second.id), [`delegated ${second.branch} with harness type pi`]);
    assert.equal(
      run.lines.some((line) => line.endsWith("stopped on an error")),
      false,
    );
    assert.equal(stateBeforeSuccess?.changes[first.id], undefined);
    assert.equal(stateBeforeSuccess?.needsOwner[first.id], undefined);
    assert.equal(fixture.logbook.changes[0].claimedBy, "laptop-1");
  });
});

test("a delegation that fails after its claim is not tried again, keeps the claim, and needs the change owner", async () => {
  await withFixture([queued(), queued({ id: "NBR-0007", branch: "feat/NBR-0007" })], async (fixture) => {
    charted(fixture);
    const delegated: string[] = [];
    const snapshots: Array<WatcherState | undefined> = [];
    const run = await watch(
      fixture,
      [],
      3,
      {
        delegate: async (request, logbook) => {
          delegated.push(request.changeId);
          const claim = await logbook.claim(request.changeId, {
            machine: "laptop-1",
            remote: GITHUB,
            branch: request.branch,
          });
          assert.equal(claim.ok, true);
          return request.changeId === "NBR-0006"
            ? { ok: false, message: "Could not create the Herdr worktree: no space left.", claimed: true }
            : { ok: true, message: "Delegation prompt sent.", claimed: true };
        },
      },
      clock("2026-11-17T10:00:00Z", () => snapshots.push(readState(fixture))),
    );
    assert.equal(run.code, 0, run.stderr);
    assert.deepEqual(delegated, ["NBR-0006", "NBR-0007"]);
    assert.deepEqual(claims(fixture), ["NBR-0006", "NBR-0007"]);
    assert.equal(fixture.logbook.changes[0].claimedBy, "laptop-1");
    const lines = changeLines(run, "NBR-0006");
    assert.equal(lines.length, 1);
    assert.match(
      lines[0],
      /^error: delegation failed after the claim, which is kept: Could not create the Herdr worktree: no space left\. Resume with bridge delegate NBR-0006 --resume --branch feat\/NBR-0006-sample --base main --harness-type pi, or release/,
    );
    assert.deepEqual(changeLines(run, "NBR-0007"), ["delegated feat/NBR-0007 with harness type pi"]);
    for (const snapshot of snapshots) {
      assert.deepEqual(snapshot?.needsOwner, {
        "NBR-0006": {
          reason:
            "Could not create the Herdr worktree: no space left. Resume with bridge delegate NBR-0006 --resume --branch feat/NBR-0006-sample --base main --harness-type pi, or release the claim with the Logbook.",
          since: "2026-11-17T10:00:00.000Z",
        },
      });
    }
  });
});

test("the logged and stored resume command names the recorded harness type", async () => {
  await withFixture([queued({ harnessType: "claude" })], async (fixture) => {
    charted(fixture);
    const snapshots: Array<WatcherState | undefined> = [];
    const run = await watch(
      fixture,
      [],
      1,
      {
        delegate: async (request, logbook) => {
          const claim = await logbook.claim(request.changeId, {
            machine: "laptop-1",
            remote: GITHUB,
            branch: request.branch,
          });
          assert.equal(claim.ok, true);
          return { ok: false, message: "Could not send the prompt.", claimed: true };
        },
      },
      clock("2026-11-17T10:00:00Z", () => snapshots.push(readState(fixture))),
    );
    assert.equal(run.code, 0, run.stderr);
    const resumeCommand =
      "bridge delegate NBR-0006 --resume --branch feat/NBR-0006-sample --base main --harness-type claude";
    assert.deepEqual(changeLines(run, "NBR-0006"), [
      `error: delegation failed after the claim, which is kept: Could not send the prompt. Resume with ${resumeCommand}, or release the claim with the Logbook.`,
    ]);
    assert.equal(
      snapshots.at(-1)?.needsOwner["NBR-0006"]?.reason,
      `Could not send the prompt. Resume with ${resumeCommand}, or release the claim with the Logbook.`,
    );
  });
});

test("the needs-owner mark is dropped once the claim is released", async () => {
  await withFixture([queued()], async (fixture) => {
    charted(fixture);
    const snapshots: Array<WatcherState | undefined> = [];
    const run = await watch(
      fixture,
      [],
      2,
      {
        delegate: async (request, logbook) => {
          const claim = await logbook.claim(request.changeId, {
            machine: "laptop-1",
            remote: GITHUB,
            branch: request.branch,
          });
          assert.equal(claim.ok, true);
          return { ok: false, message: "Could not send the prompt.", claimed: true };
        },
      },
      clock("2026-11-17T10:00:00Z", () => {
        snapshots.push(readState(fixture));
        // The change owner releases the claim and takes the change off the queue.
        fixture.logbook.changes[0].claimedBy = null;
        fixture.logbook.changes[0].queued = false;
      }),
    );
    assert.equal(run.code, 0, run.stderr);
    assert.deepEqual(Object.keys(snapshots[0]?.needsOwner ?? {}), ["NBR-0006"]);
    assert.deepEqual(snapshots[1]?.needsOwner, {});
  });
});

test("a clean stop keeps the needs-owner marks, and the next watcher keeps them", async () => {
  await withFixture([queued(), change({ id: "NBR-0007", branch: "feat/NBR-0007-other" })], async (fixture) => {
    charted(fixture);
    fixture.runner.host.set("feat/NBR-0007-other", { error: "HTTP 502: Bad Gateway" });
    const first = await watch(
      fixture,
      [],
      1,
      {
        delegate: async (request, logbook) => {
          const claim = await logbook.claim(request.changeId, {
            machine: "laptop-1",
            remote: GITHUB,
            branch: request.branch,
          });
          assert.equal(claim.ok, true);
          return { ok: false, message: "Could not send the prompt.", claimed: true };
        },
      },
      clock(),
    );
    assert.equal(first.code, 0, first.stderr);
    const kept = readState(fixture);
    assert.deepEqual(Object.keys(kept?.needsOwner ?? {}), ["NBR-0006"]);
    assert.deepEqual(kept?.hosts, {});
    assert.deepEqual(kept?.changes, {});

    const snapshots: Array<WatcherState | undefined> = [];
    const second = await watch(
      fixture,
      [],
      1,
      fakeDelegate([]),
      clock("2026-11-17T11:00:00Z", () => snapshots.push(readState(fixture))),
    );
    assert.equal(second.code, 0, second.stderr);
    assert.deepEqual(Object.keys(snapshots[0]?.needsOwner ?? {}), ["NBR-0006"]);
    assert.deepEqual(claims(fixture), ["NBR-0006"]);
  });
});

// Stale claims

function at(hours: number): () => Date {
  return () => new Date(Date.parse("2026-11-17T10:00:00Z") + hours * 60 * 60 * 1000);
}

function seen(fixture: Fixture): Record<string, string> {
  const path = join(fixture.state, "claims-seen.json");
  return existsSync(path) ? (JSON.parse(readFileSync(path, "utf8")) as Record<string, string>) : {};
}

test("a claim without a merge request is logged once at 24 hours, and the first-seen time survives a restart", async () => {
  const claimed = change({ claimedBy: "laptop-1" });
  await withFixture([claimed], async (fixture) => {
    const first = await watch(fixture, [], 1, { now: at(0) });
    assert.equal(first.code, 0, first.stderr);
    assert.deepEqual(changeLines(first, "NBR-0006"), []);
    assert.deepEqual(seen(fixture), { "NBR-0006": "2026-11-17T10:00:00.000Z" });

    const early = await watch(fixture, [], 2, { now: at(23) });
    assert.deepEqual(changeLines(early, "NBR-0006"), []);
    assert.deepEqual(seen(fixture), { "NBR-0006": "2026-11-17T10:00:00.000Z" });

    const late = await watch(fixture, [], 3, { now: at(24) });
    assert.equal(late.code, 0, late.stderr);
    assert.deepEqual(changeLines(late, "NBR-0006"), ["claimed for 24 h without a merge request"]);
  });
});

test("another machine's claim is never logged as stale", async () => {
  await withFixture([change({ claimedBy: "laptop-2" })], async (fixture) => {
    await watch(fixture, [], 1, { now: at(0) });
    const late = await watch(fixture, [], 1, { now: at(48) });
    assert.deepEqual(changeLines(late, "NBR-0006"), []);
    assert.deepEqual(seen(fixture), {});
  });
});

test("a change that gets a merge request link is dropped from the first-seen file", async () => {
  await withFixture([change({ claimedBy: "laptop-1" })], async (fixture) => {
    await watch(fixture, [], 1, { now: at(0) });
    assert.deepEqual(Object.keys(seen(fixture)), ["NBR-0006"]);
    fixture.runner.host.set("feat/NBR-0006-sample", [gh("OPEN")]);
    const later = await watch(fixture, [], 1, { now: at(30) });
    assert.equal(later.code, 0, later.stderr);
    assert.deepEqual(changeLines(later, "NBR-0006"), [`open ${URL_ONE}`]);
    assert.deepEqual(seen(fixture), {});
  });
});

// Once

async function once(fixture: Fixture, extra: Partial<WatchDependencies> = {}): Promise<Run> {
  return watch(fixture, ["--once"], 1, {
    ...extra,
    sleep: async () => assert.fail("a once run does not sleep"),
  });
}

test("--once does not log prerequisite wait lines", async () => {
  const blocked = queued({ id: "NBR-0007", prerequisites: [{ id: "NLO-0011", status: "approved" }] });
  await withFixture([blocked], async (fixture) => {
    const run = await once(fixture);

    assert.equal(run.code, 0, run.stderr);
    assert.deepEqual(changeLines(run, blocked.id), []);
    assert.equal(
      run.lines.some((line) => line.includes("waiting: blocked by")),
      false,
    );
    assert.deepEqual(claims(fixture), []);
    assert.equal(fixture.logbook.changes[0].queued, true);
    assert.equal(fixture.logbook.changes[0].claimedBy, null);
  });
});

test("--once refreshes a change claimed by another machine", async () => {
  const claimed = change({ claimedBy: "laptop-2" });
  await withFixture([claimed], async (fixture) => {
    fixture.runner.host.set(claimed.branch!, [gh("OPEN")]);

    const run = await once(fixture);

    assert.equal(run.code, 0, run.stderr);
    assert.deepEqual(writes(fixture), ["record"]);
    assert.deepEqual(changeLines(run, claimed.id), [`open ${URL_ONE}`]);
    assert.equal(fixture.runner.commands("gh", "pr").length, 1);
  });
});

test("--once marks a merged change done in one poll and delegates nothing", async () => {
  const changes = [
    change(),
    queued({ id: "NBR-0007", branch: "feat/NBR-0007-sample" }),
    change({ id: "NBR-0008", branch: "feat/NBR-0008-sample", claimedBy: "laptop-1" }),
  ];
  await withFixture(changes, async (fixture) => {
    charted(fixture);
    fixture.runner.host.set("feat/NBR-0006-sample", [gh("MERGED")]);
    const delegated: Delegated[] = [];
    const run = await once(fixture, { ...fakeDelegate(delegated), now: at(48) });
    assert.equal(run.code, 0, run.stderr);
    assert.deepEqual(writes(fixture), ["record", "done"]);
    assert.deepEqual(changeLines(run, "NBR-0006"), [`merged ${URL_ONE}, marked done`]);
    assert.equal(
      run.lines[0].split(" ").slice(1).join(" "),
      "watch started once, machine laptop-1, process ID 1000, backend Herdr TUI",
    );
    assert.match(run.lines.at(-1)!, / watch stopped$/);
    assert.equal(run.lines.length, 3);
    assert.deepEqual(delegated, []);
    assert.deepEqual(claims(fixture), []);
    assert.deepEqual(seen(fixture), {});
    assert.equal(fixture.runner.commands("gh", "pr").length, 3);
    assert.deepEqual(readableLog(fixture, "2026-11-19"), run.lines);
    assert.equal(existsSync(lockPath(fixture)), false);
  });
});

test("--once next to a running watcher refreshes, skips cleanup, and leaves the lock", async () => {
  await withFixture([change()], async (fixture) => {
    local(fixture);
    mkdirSync(fixture.state, { recursive: true });
    writeFileSync(lockPath(fixture), "4242\n");
    fixture.alive.add(4242);
    const run = await once(fixture);
    assert.equal(run.code, 0, run.stderr);
    assert.deepEqual(writes(fixture), ["record", "done"]);
    assert.deepEqual(changeLines(run, "NBR-0006"), [`merged ${URL_ONE}, marked done`]);
    assert.deepEqual(
      run.lines.filter((line) => line.includes("cleanup")).map((line) => line.split(" ").slice(1).join(" ")),
      ["watch cleanup skipped: the running watcher with process ID 4242 does the cleanup"],
    );
    assertKept(fixture);
    assert.equal(fixture.runner.commands("herdr", "worktree").length, 0);
    assert.equal(readFileSync(lockPath(fixture), "utf8"), "4242\n");
  });
});

test("--once with a free lock logs a default-branch warning and releases the lock", async () => {
  await withFixture([change()], async (fixture) => {
    local(fixture);
    fixture.runner.charts.set("demo", {
      id: "demo",
      local_path: REPO,
      local_path_status: "ok",
      default_branch: "main",
    });
    fixture.runner.localDefaultSha = "local-main";
    fixture.runner.remoteDefaultSha = "remote-main";
    fixture.runner.mergeBaseCode = 1;
    const held: Array<[string, boolean]> = [];
    fixture.runner.override = (command, args) => {
      if ((command === "gh" && args[0] === "pr") || (command === "herdr" && args[1] === "remove")) {
        held.push([
          `${command} ${args[0]}`,
          existsSync(lockPath(fixture)) && readFileSync(lockPath(fixture), "utf8") === "1000\n",
        ]);
      }
      return undefined;
    };
    const run = await once(fixture);
    // The lock is held only while the run cleans up.
    assert.deepEqual(held.slice(0, 1), [["gh pr", false]]);
    assert.deepEqual(
      held.filter(([call]) => call === "herdr worktree"),
      [["herdr worktree", true]],
    );
    assert.equal(run.code, 0, run.stderr);
    assert.deepEqual(changeLines(run, "NBR-0006"), [
      `merged ${URL_ONE}, marked done`,
      `cleaned up ${WORKTREE}`,
      "kept local main: it has commits that origin/main does not contain",
    ]);
    const git = fixture.runner.commands("git");
    const baseFetch = git.findIndex(
      (args) => args[2] === "fetch" && args[4] === "refs/heads/main:refs/remotes/origin/main",
    );
    const defaultBranchCheck = git.findIndex((args) => args[2] === "rev-parse" && args[5] === "refs/heads/main");
    assert.ok(baseFetch >= 0 && defaultBranchCheck > baseFetch);
    assert.deepEqual(removals(fixture), [["worktree", "remove", "--workspace", "wK"]]);
    assert.equal(
      run.lines.some((line) => line.includes("cleanup skipped")),
      false,
    );
    assert.equal(existsSync(lockPath(fixture)), false);
  });
});

test("--once without Herdr refreshes, skips cleanup with one line, and exits 0", async () => {
  await withFixture([change()], async (fixture) => {
    local(fixture);
    fixture.runner.override = (command) =>
      command === "herdr" ? failed("cannot connect to the herdr socket") : undefined;
    const run = await once(fixture);
    assert.equal(run.code, 0, run.stderr);
    assert.deepEqual(writes(fixture), ["record", "done"]);
    assert.deepEqual(changeLines(run, "NBR-0006"), [`merged ${URL_ONE}, marked done`]);
    assert.deepEqual(
      run.lines.filter((line) => line.includes("cleanup")).map((line) => line.split(" ").slice(1).join(" ")),
      ["watch cleanup skipped: herdr does not answer: cannot connect to the herdr socket"],
    );
    assertKept(fixture);
    assert.deepEqual(
      fixture.runner.commands("herdr").map((args) => args.join(" ")),
      ["workspace list"],
    );
    assert.equal(existsSync(lockPath(fixture)), false);
  });
});

test("--once uses the external exit code without the Logbook or without gh and glab", async () => {
  await withFixture([change()], async (fixture) => {
    fixture.runner.override = (command, args) =>
      (command === "gh" || command === "glab") && args[0] === "auth" ? failed("not logged in") : undefined;
    const run = await once(fixture);
    assert.equal(run.code, 4);
    assert.match(
      run.stderr,
      /^bridge watch: neither gh nor glab is available \(gh: not logged in; glab: not logged in\)\. The watcher needs at least one of them logged in\./,
    );
    assert.equal(run.stdout, "");
    assert.deepEqual(fixture.logbook.calls, []);
  });
  await withFixture([change()], async (fixture) => {
    await rm(fixture.logbookPath, { recursive: true });
    const run = await once(fixture);
    assert.equal(run.code, 4);
    assert.match(run.stderr, /^bridge watch: Logbook is required but was not found/);
    assert.equal(run.stdout, "");
    assert.equal(fixture.runner.calls.length, 0);
  });
});

test("--once exits 4 when a refresh fails, and 0 when it only notes a data problem", async () => {
  await withFixture([change()], async (fixture) => {
    fixture.runner.host.set("feat/NBR-0006-sample", { error: "HTTP 401: Bad credentials" });
    const run = await once(fixture);
    assert.equal(run.code, 4);
    assert.deepEqual(changeLines(run, "NBR-0006"), ["error: gh pr list failed: HTTP 401: Bad credentials"]);
    assert.match(run.lines.at(-1)!, / watch stopped on an error$/);
    assert.equal(existsSync(lockPath(fixture)), false);
  });
  await withFixture([change({ remote: "not a remote" })], async (fixture) => {
    const run = await once(fixture);
    assert.equal(run.code, 0, run.stderr);
    assert.deepEqual(changeLines(run, "NBR-0006"), ["skipped: the recorded remote has an unknown form: not a remote"]);
    assert.match(run.lines.at(-1)!, / watch stopped$/);
  });
});

test("--once finishes a healthy change after a failing one and exits 4", async () => {
  const healthy = change({ id: "NBR-0007", branch: "feat/NBR-0007-other" });
  await withFixture([change(), healthy], async (fixture) => {
    fixture.runner.host.set(BRANCH, [gh("OPEN")]);
    fixture.runner.host.set("feat/NBR-0007-other", [gh("OPEN")]);
    failRecord(fixture, "NBR-0006", { error: "Logbook record failed: push failed" });
    const run = await once(fixture);
    assert.equal(run.code, 4);
    assert.deepEqual(changeLines(run, "NBR-0006"), ["error: Logbook record failed: push failed"]);
    assert.deepEqual(changeLines(run, "NBR-0007"), [`open ${URL_ONE}`]);
    assert.equal(fixture.logbook.changes.find((item) => item.id === "NBR-0007")?.mergeRequestStatus, "open");
    assert.match(run.lines.at(-1)!, / watch stopped on an error$/);
    assert.equal(existsSync(statePath(fixture)), false);
  });
});

test("--once skips the other changes of a failing host and refreshes other hosts", async () => {
  const second = change({ id: "NBR-0007", branch: "feat/NBR-0007-other" });
  const gitlab = change({ id: "NBR-0008", branch: "feat/NBR-0008-lab", remote: GITLAB });
  await withFixture([change(), second, gitlab], async (fixture) => {
    fixture.runner.host.set(BRANCH, { error: "HTTP 502: Bad Gateway" });
    fixture.runner.host.set("feat/NBR-0008-lab", [glab("opened")]);
    const run = await once(fixture);
    assert.equal(run.code, 4);
    assert.deepEqual(changeLines(run, "NBR-0006"), ["error: gh pr list failed: HTTP 502: Bad Gateway"]);
    assert.deepEqual(changeLines(run, "NBR-0007"), [
      "skipped: github.com is failing: gh pr list failed: HTTP 502: Bad Gateway",
    ]);
    assert.deepEqual(changeLines(run, "NBR-0008"), [`open ${URL_GITLAB}`]);
    assert.equal(fixture.runner.commands("gh", "pr").length, 1);
  });
});

test("--once stops on an unauthenticated failure with code 4 and logs the error", async () => {
  const other = change({ id: "NBR-0007", branch: "feat/NBR-0007-other" });
  await withFixture([change({ remote: GITLAB }), other], async (fixture) => {
    fixture.runner.override = (command, args) =>
      command === "glab" && args[0] === "mr" ? failed("To authenticate, run `glab auth login`.") : undefined;
    fixture.runner.host.set("feat/NBR-0007-other", [gh("OPEN")]);
    const run = await once(fixture);
    assert.equal(run.code, 4);
    assert.deepEqual(changeLines(run, "NBR-0006"), [
      "error: glab mr list failed: To authenticate, run `glab auth login`.",
    ]);
    assert.deepEqual(changeLines(run, "NBR-0007"), []);
    assert.match(run.lines.at(-1)!, / watch stopped on an error$/);
  });
});

test("--once with a removed watcher setting uses the usage exit code", async () => {
  await withFixture([change()], async (fixture) => {
    for (const args of [
      ["--once", "--interval", "60"],
      ["--once", "--max-agents", "2"],
      ["--interval", "60", "--once"],
      ["--once", "--max-reviews", "2"],
    ]) {
      const run = await watch(fixture, args);
      assert.equal(run.code, 1, args.join(" "));
      assert.match(run.stderr, /was removed; set it with bridge settings/);
    }
    assert.equal(fixture.runner.calls.length, 0);
    assert.equal(existsSync(fixture.state), false);
  });
});

test("--help describes --once", async () => {
  await withFixture([], async (fixture) => {
    const run = await watch(fixture, ["--help"]);
    assert.equal(run.code, 0);
    assert.match(run.stdout, /bridge watch --once\n/);
    assert.match(run.stdout, /--once {16}Run one poll without delegation, then stop\./);
    assert.match(run.stdout, /--backend <hc\|herdr> {3}Run the watcher with this backend\./);
  });
});

function recorded(fixture: Fixture): {
  mergeRequest: string | null;
  mergeRequestStatus: string | null;
  spec?: string | undefined;
} {
  const { mergeRequest, mergeRequestStatus, documents } = fixture.logbook.changes[0];
  return { mergeRequest, mergeRequestStatus, spec: documents.spec };
}

test("--once records draft, open, and closed from gh and glab, with locked as closed", async () => {
  const cases: Array<[string, Record<string, unknown>, string, string]> = [
    [GITHUB, { ...gh("OPEN"), isDraft: true }, "draft", URL_ONE],
    [GITHUB, gh("OPEN"), "open", URL_ONE],
    [GITHUB, gh("CLOSED"), "closed", URL_ONE],
    [GITLAB, glab("opened", true), "draft", URL_GITLAB],
    [GITLAB, glab("opened"), "open", URL_GITLAB],
    [GITLAB, glab("closed"), "closed", URL_GITLAB],
    [GITLAB, glab("locked"), "closed", URL_GITLAB],
  ];
  for (const [remote, host, status, url] of cases) {
    await withFixture([change({ remote })], async (fixture) => {
      fixture.runner.host.set(BRANCH, [host]);
      const run = await once(fixture);
      assert.equal(run.code, 0, run.stderr);
      assert.deepEqual(writes(fixture), ["record"]);
      assert.deepEqual(recorded(fixture), { mergeRequest: url, mergeRequestStatus: status, spec: "approved" });
      assert.deepEqual(changeLines(run, "NBR-0006"), [`${status} ${url}`]);
    });
  }
});

test("--once reads a GitLab draft from work_in_progress when draft is missing", async () => {
  await withFixture([change({ remote: GITLAB })], async (fixture) => {
    const { draft: _draft, ...older } = glab("opened");
    fixture.runner.host.set(BRANCH, [{ ...older, work_in_progress: true }]);
    const run = await once(fixture);
    assert.equal(run.code, 0, run.stderr);
    assert.equal(recorded(fixture).mergeRequestStatus, "draft");
  });
});

test("--once keeps a merged change approved while its task list is not approved", async () => {
  await withFixture(
    [change({ documents: { spec: "approved", plan: "approved", tasks: "draft" } })],
    async (fixture) => {
      fixture.runner.host.set(BRANCH, [gh("MERGED")]);
      const run = await once(fixture);
      assert.equal(run.code, 0, run.stderr);
      assert.deepEqual(writes(fixture), ["record"]);
      assert.deepEqual(recorded(fixture), { mergeRequest: URL_ONE, mergeRequestStatus: "merged", spec: "approved" });
    },
  );
});

test("--once marks a change with an unchanged merged link done without another record", async () => {
  await withFixture([change({ mergeRequest: URL_ONE, mergeRequestStatus: "merged" })], async (fixture) => {
    fixture.runner.host.set(BRANCH, [gh("MERGED")]);
    const run = await once(fixture);
    assert.equal(run.code, 0, run.stderr);
    assert.deepEqual(writes(fixture), ["done"]);
    assert.equal(recorded(fixture).spec, "done");
    assert.deepEqual(changeLines(run, "NBR-0006"), [`merged ${URL_ONE}, marked done`]);
  });
});

test("--once makes no write for unchanged values or without a merge request", async () => {
  for (const [item, host] of [
    [change({ mergeRequest: URL_ONE, mergeRequestStatus: "open" }), [gh("OPEN")]],
    [change(), []],
  ] as const) {
    await withFixture([item], async (fixture) => {
      fixture.runner.host.set(BRANCH, [...host]);
      const run = await once(fixture);
      assert.equal(run.code, 0, run.stderr);
      assert.deepEqual(writes(fixture), []);
      assert.deepEqual(changeLines(run, "NBR-0006"), []);
    });
  }
});

test("--once takes the newest merge request and ignores a fork's branch of the same name", async () => {
  const newest = "https://github.com/example/demo/pull/9";
  const fork = "https://example.test/fork/1";
  await withFixture([change()], async (fixture) => {
    fixture.runner.host.set(BRANCH, [
      { ...gh("CLOSED"), createdAt: "2026-11-10T10:00:00Z" },
      { ...gh("OPEN"), url: newest, createdAt: "2026-11-12T09:00:00Z" },
      { ...gh("MERGED"), url: fork, createdAt: "2026-11-13T10:00:00Z", isCrossRepository: true },
    ]);
    const run = await once(fixture);
    assert.equal(run.code, 0, run.stderr);
    assert.deepEqual(recorded(fixture), { mergeRequest: newest, mergeRequestStatus: "open", spec: "approved" });
  });
  await withFixture([change({ remote: GITLAB })], async (fixture) => {
    fixture.runner.host.set(BRANCH, [
      glab("opened"),
      { ...glab("merged"), web_url: fork, created_at: "2026-11-13T10:00:00Z", source_project_id: 9 },
    ]);
    const run = await once(fixture);
    assert.equal(run.code, 0, run.stderr);
    assert.deepEqual(recorded(fixture), { mergeRequest: URL_GITLAB, mergeRequestStatus: "open", spec: "approved" });
  });
});

test("--once asks gh for github.com and glab for every other host", async () => {
  for (const [remote, command, repo] of [
    ["https://github.com/example/demo.git", "gh", "github.com/example/demo"],
    [GITHUB, "gh", "github.com/example/demo"],
    ["https://gitlab.example/group/demo.git", "glab", "https://gitlab.example/group/demo"],
    ["ssh://git@gitlab.example:2222/group/demo.git", "glab", "https://gitlab.example/group/demo"],
    [GITLAB, "glab", "https://gitlab.example/group/demo"],
  ] as const) {
    await withFixture([change({ remote })], async (fixture) => {
      const run = await once(fixture);
      assert.equal(run.code, 0, run.stderr);
      const expected =
        command === "gh"
          ? [
              "pr",
              "list",
              "--repo",
              repo,
              "--head",
              BRANCH,
              "--state",
              "all",
              "--json",
              "url,state,isDraft,createdAt,isCrossRepository,labels",
            ]
          : ["mr", "list", "--repo", repo, "--source-branch", BRANCH, "--all", "--output", "json"];
      assert.deepEqual(fixture.runner.commands(command, command === "gh" ? "pr" : "mr"), [expected]);
    });
  }
});

test("--once after a failing done call uses the external exit code and can run again", async () => {
  await withFixture([change()], async (fixture) => {
    fixture.runner.host.set(BRANCH, [gh("MERGED")]);
    fixture.logbook.failures.done = "Logbook done failed: cannot mark NBR-0006 done";
    const failedRun = await once(fixture);
    assert.equal(failedRun.code, 4);
    assert.deepEqual(changeLines(failedRun, "NBR-0006"), ["error: Logbook done failed: cannot mark NBR-0006 done"]);
    assert.deepEqual(writes(fixture), ["record", "done"]);

    delete fixture.logbook.failures.done;
    const retry = await once(fixture);
    assert.equal(retry.code, 0, retry.stderr);
    assert.deepEqual(writes(fixture), ["record", "done", "done"]);
    assert.equal(recorded(fixture).spec, "done");
  });
});

test("--once exits 4 when a Logbook record fails", async () => {
  await withFixture([change()], async (fixture) => {
    fixture.runner.host.set(BRANCH, [gh("OPEN")]);
    fixture.logbook.failures.record = "Logbook record failed: Logbook record refused the write";
    const run = await once(fixture);
    assert.equal(run.code, 4);
    assert.deepEqual(changeLines(run, "NBR-0006"), ["error: Logbook record failed: Logbook record refused the write"]);
    assert.match(run.lines.at(-1)!, / watch stopped on an error$/);
  });
});

test("--once interrupted before its poll ends logs it and exits 4", async () => {
  const first = change();
  const second = change({ id: "NBR-0007", branch: "feat/NBR-0007-other" });
  await withFixture([first, second], async (fixture) => {
    let handler: ((signal: string) => void) | undefined;
    fixture.runner.override = (command, args) => {
      if (command === "gh" && args[0] === "pr") handler?.("SIGINT");
      return undefined;
    };
    const run = await once(fixture, {
      onSignal: (listener) => {
        handler = listener;
        return () => undefined;
      },
    });
    assert.equal(run.code, 4);
    assert.equal(fixture.runner.commands("gh", "pr").length, 1);
    assert.match(run.lines.at(-1)!, / watch stopped before the poll ended$/);
    assert.equal(existsSync(lockPath(fixture)), false);
  });
});

test("--once warns about a missing tool without promising a restart", async () => {
  await withFixture([], async (fixture) => {
    fixture.runner.override = (command, args) =>
      command === "glab" && args[0] === "auth" ? failed("spawnSync glab ENOENT") : undefined;
    const run = await once(fixture);
    assert.equal(run.code, 0, run.stderr);
    assert.equal(
      run.lines[1].split(" ").slice(1).join(" "),
      "watch warning: glab is not available: spawnSync glab ENOENT. Changes on hosts other than github.com are skipped.",
    );
  });
});

test("--once takes no lock without a change to clean up, and stops when the lock cannot be read", async () => {
  await withFixture([change()], async (fixture) => {
    fixture.runner.host.set(BRANCH, [gh("OPEN")]);
    mkdirSync(lockPath(fixture), { recursive: true });
    const run = await once(fixture);
    assert.equal(run.code, 0, run.stderr);
    assert.deepEqual(changeLines(run, "NBR-0006"), [`open ${URL_ONE}`]);
  });
  await withFixture([change()], async (fixture) => {
    local(fixture);
    mkdirSync(lockPath(fixture), { recursive: true });
    const run = await once(fixture);
    assert.equal(run.code, 4);
    assert.deepEqual(changeLines(run, "NBR-0006"), [`merged ${URL_ONE}, marked done`]);
    assert.match(run.lines.at(-2)!, / watch error: cannot read the lock /);
    assert.match(run.lines.at(-1)!, / watch stopped on an error$/);
    assertKept(fixture);
  });
});

// Watcher reviews (NBR-0073)

const OTHER_SHA = "89abcdef0123456789abcdef0123456789abcdef";

// A change this machine holds with a draft merge request in the Logbook.
function heldForReview(overrides: Partial<Change> = {}): Change {
  return change({ claimedBy: "laptop-1", mergeRequest: URL_ONE, mergeRequestStatus: "draft", ...overrides });
}

// The host shows the branch's merge request with these labels and head.
function hostShows(
  fixture: Fixture,
  branch: string,
  options: { sha?: string; labels?: string[]; state?: string } = {},
): void {
  const state = options.state ?? "OPEN";
  fixture.runner.host.set(branch, [
    {
      ...gh(state, options.sha ?? SHA),
      isDraft: state === "OPEN",
      labels: (options.labels ?? ["nautilus", "nautilus-review"]).map((name) => ({ name })),
    },
  ]);
}

// The branch's worktree is on this machine, in the repository at its Charts
// path.
function worktreeHere(fixture: Fixture, branch = BRANCH): void {
  makeChartsAvailable(fixture);
  fixture.runner.charts.set("demo", { id: "demo", local_path: REPO, local_path_status: "ok" });
  const list = fixture.runner.worktrees.get(REPO) ?? [{ branch: "main", path: REPO, linked: false, workspace: "w1" }];
  list.push({ branch, path: `/wt/${branch.replaceAll("/", "-")}`, linked: true, workspace: `w-${branch}` });
  fixture.runner.worktrees.set(REPO, list);
}

type Reviews = {
  requests: WatchReviewRequest[];
  panes: Map<string, PaneState>;
  failures: Map<string, string>;
  dependencies: Partial<WatchDependencies>;
};

// A review that prepares the report folder as `bridge review` would, with one
// pane per axis named <change>-<commit>-<axis>. Panes work until a test says
// otherwise.
function fakeReviews(fixture: Fixture): Reviews {
  const requests: WatchReviewRequest[] = [];
  const panes = new Map<string, PaneState>();
  const failures = new Map<string, string>();
  return {
    requests,
    panes,
    failures,
    dependencies: {
      review: async (request) => {
        requests.push({ ...request });
        const failure = failures.get(request.changeId);
        if (failure) return { ok: false, message: failure };
        const prepared = prepareReviewFolder(fixture.root, {
          repository: "demo",
          change: request.changeId,
          commit: request.commit,
          merge_base: "c".repeat(40),
          base: "origin/main",
          axes: ["spec", "standards"],
          started_at: "2026-11-17T10:05:00.000Z",
          uncommitted_changes: false,
          started_by: "watcher",
          panes: Object.fromEntries(
            ["spec", "standards"].map((axis) => [axis, paneName(request.changeId, request.commit, axis)]),
          ),
        });
        assert.equal(prepared.ok, true);
        return { ok: true, message: "Review started in 2 tabs.", report: (prepared as { folder: string }).folder };
      },
      paneState: (pane) => panes.get(pane) ?? "working",
    },
  };
}

function paneName(changeId: string, commit: string, axis: string): string {
  return `${changeId}-${commit.slice(0, 7)}-${axis}`;
}

function reportFolder(fixture: Fixture, changeId: string, commit = SHA): string {
  return reviewFolder(fixture.root, "demo", changeId, commit);
}

// Writes an axis file as the axis's review agent would.
function axisDone(fixture: Fixture, changeId: string, axis: string, verdict: "clean" | "findings", commit = SHA): void {
  const findings = verdict === "findings" ? "- A finding." : "None.";
  writeFileSync(
    axisFile(reportFolder(fixture, changeId, commit), axis),
    `---\naxis: ${axis}\ncommit: ${commit}\nverdict: ${verdict}\n---\n\n## Findings\n\n${findings}\n\n## Notes\n\nNone.\n`,
  );
}

function reviewLines(run: Run, id: string): string[] {
  return changeLines(run, id).filter((line) => line.startsWith("review ") || line.includes("review"));
}

test("watcher state records a running review after it starts", async () => {
  await withFixture([heldForReview()], async (fixture) => {
    worktreeHere(fixture);
    hostShows(fixture, BRANCH);
    const reviews = fakeReviews(fixture);
    let stateAfterPoll: WatcherState | undefined;
    const time = clock("2026-11-17T10:00:00Z", () => {
      stateAfterPoll = readState(fixture);
    });
    const run = await watch(fixture, [], 1, reviews.dependencies, time);

    assert.equal(run.code, 0, run.stderr);
    assert.deepEqual(
      {
        agents_held: stateAfterPoll?.agents_held,
        max_agents: stateAfterPoll?.max_agents,
        reviews_running: stateAfterPoll?.reviews_running,
        max_reviews: stateAfterPoll?.max_reviews,
      },
      { agents_held: 1, max_agents: 3, reviews_running: 1, max_reviews: 1 },
    );
  });
});

test("a labelled held change gets one review per head commit", async () => {
  await withFixture([heldForReview()], async (fixture) => {
    worktreeHere(fixture);
    hostShows(fixture, BRANCH);
    const reviews = fakeReviews(fixture);
    const first = await watch(fixture, [], 2, reviews.dependencies);
    assert.equal(first.code, 0, first.stderr);
    assert.deepEqual(reviews.requests, [{ changeId: "NBR-0006", repoPath: REPO, commit: SHA }]);
    assert.deepEqual(reviewLines(first, "NBR-0006"), ["review started 0123456"]);
    assert.equal(readReviewRecord(reportFolder(fixture, "NBR-0006"))?.started_by, "watcher");

    // The first review ends; a new head commit gets a new review.
    axisDone(fixture, "NBR-0006", "spec", "clean");
    axisDone(fixture, "NBR-0006", "standards", "clean");
    hostShows(fixture, BRANCH, { sha: OTHER_SHA });
    const second = await watch(fixture, [], 2, reviews.dependencies);
    assert.equal(second.code, 0, second.stderr);
    assert.deepEqual(
      reviews.requests.map(({ commit }) => commit),
      [SHA, OTHER_SHA],
    );
    assert.deepEqual(reviewLines(second, "NBR-0006"), ["review clean 0123456", "review started 89abcde"]);
    assert.deepEqual(recordsNamed(fixture, "bridge.watch.review.clean"), [["INFO", 9, "review clean 0123456"]]);
    assert.deepEqual(
      recordsNamed(fixture, "bridge.watch.review.started").map(([severity]) => severity),
      ["INFO", "INFO"],
    );
  });
});

test("the watcher review closure uses the review template it read at start", async () => {
  await withFixture([heldForReview({ harnessType: "claude" })], async (fixture) => {
    const repository = charted(fixture);
    const worktreePath = join(fixture.root, "review-worktree");
    const hc = new InMemoryHc(() => 0);
    hostShows(fixture, BRANCH);
    const environment: Environment = {
      HC_TERMINAL_ID: "t0",
      HERDR_ENV: "1",
      NAUTILUS_HOME: fixture.root,
      NAUTILUS_LOGBOOK: fixture.logbookPath,
      NAUTILUS_CHARTS: fixture.chartsPath,
      XDG_STATE_HOME: join(fixture.root, "state"),
      NAUTILUS_MACHINE: "laptop-1",
    };
    fixture.runner.override = (command, args) => {
      if (command === "hc") {
        if (args[0] === "--version") return ok("hc 0.1.22\n");
        if (args[0] === "server" && args[1] === "status") {
          delete environment.HC_TERMINAL_ID;
          delete environment.HERDR_ENV;
          return ok(JSON.stringify({ version: "0.1.22" }));
        }
        return hc.run(command, args);
      }
      if (command === "git" && args[2] === "worktree" && args[3] === "list") {
        return ok(
          `worktree ${repository}\nHEAD ${SHA}\nbranch refs/heads/main\n\nworktree ${worktreePath}\nHEAD ${SHA}\nbranch refs/heads/${BRANCH}\n`,
        );
      }
      if (command === "git" && args[2] === "rev-parse") return ok(`${SHA}\n`);
      if (command === "git" && args[2] === "merge-base") return ok(`${"c".repeat(40)}\n`);
      return undefined;
    };
    let handler: ((signal: string) => void) | undefined;
    let stderr = "";
    const code = await runWatch([], {
      runner: fixture.runner,
      environment,
      homeDirectory: fixture.root,
      logbook: fixture.logbook,
      now: () => new Date("2026-11-17T10:05:00.123Z"),
      sleep: async () => handler?.("SIGINT"),
      onSignal: (listener) => {
        handler = listener;
        return () => undefined;
      },
      processId: 1000,
      isAlive: () => false,
      temporaryDirectory: fixture.root,
      readTemplates: () => ({
        delegate: readDelegateTemplate(),
        review: readReviewTemplate().replace("# Prompt", "# Prompt\nPinned watcher review template"),
      }),
      stdout: () => undefined,
      stderr: (text) => {
        stderr += text;
      },
    });

    assert.equal(code, 0, stderr);
    assert.equal(environment.HC_TERMINAL_ID, undefined);
    const reviews = hc.terminals.filter((terminal) => terminal.labels["nautilus.role"] === "review");
    assert.equal(reviews.length, 2);
    assertNoHerdrCall(fixture.runner.calls);
    for (const review of reviews) {
      assert.equal(review.sent.length, 1);
      assert.ok(review.sent[0].includes("Pinned watcher review template"));
      assert.doesNotMatch(review.sent[0], /unknown value/);
    }
  });
});

test("no watcher review for a reviewed commit, another machine's claim, a missing worktree, no label, or a finished merge request", async () => {
  const cases: Array<{ name: string; change: Change; setup(fixture: Fixture): void }> = [
    {
      name: "a report folder from bridge review",
      change: heldForReview(),
      setup: (fixture) => {
        worktreeHere(fixture);
        hostShows(fixture, BRANCH);
        const record: ReviewRecord = {
          repository: "demo",
          change: "NBR-0006",
          commit: SHA,
          merge_base: "c".repeat(40),
          base: "origin/main",
          axes: ["spec", "standards"],
          started_at: "2026-11-17T09:00:00.000Z",
          uncommitted_changes: false,
        };
        assert.equal(prepareReviewFolder(fixture.root, record).ok, true);
      },
    },
    {
      name: "another machine's claim",
      change: heldForReview({ claimedBy: "laptop-2" }),
      setup: (fixture) => {
        worktreeHere(fixture);
        hostShows(fixture, BRANCH);
      },
    },
    { name: "a missing worktree", change: heldForReview(), setup: (fixture) => hostShows(fixture, BRANCH) },
    {
      name: "no label",
      change: heldForReview(),
      setup: (fixture) => {
        worktreeHere(fixture);
        hostShows(fixture, BRANCH, { labels: ["nautilus"] });
      },
    },
    {
      name: "a missing labels field",
      change: heldForReview(),
      setup: (fixture) => {
        worktreeHere(fixture);
        fixture.runner.host.set(BRANCH, [{ ...gh("OPEN"), isDraft: true }]);
      },
    },
    {
      name: "a merged merge request",
      change: heldForReview(),
      setup: (fixture) => {
        worktreeHere(fixture);
        hostShows(fixture, BRANCH, { state: "MERGED" });
      },
    },
    {
      name: "a closed merge request",
      change: heldForReview(),
      setup: (fixture) => {
        worktreeHere(fixture);
        hostShows(fixture, BRANCH, { state: "CLOSED" });
      },
    },
  ];
  for (const item of cases) {
    await withFixture([item.change], async (fixture) => {
      item.setup(fixture);
      const reviews = fakeReviews(fixture);
      const run = await watch(fixture, [], 1, reviews.dependencies);
      assert.equal(run.code, 0, `${item.name}: ${run.stderr}`);
      assert.deepEqual(reviews.requests, [], item.name);
      assert.deepEqual(reviewLines(run, "NBR-0006"), [], item.name);
    });
  }
});

test("bridge watch --once starts and ends no review", async () => {
  await withFixture([heldForReview()], async (fixture) => {
    worktreeHere(fixture);
    hostShows(fixture, BRANCH);
    const reviews = fakeReviews(fixture);
    const run = await once(fixture, reviews.dependencies);
    assert.equal(run.code, 0, run.stderr);
    assert.deepEqual(reviews.requests, []);

    // A running watcher review stays running through a once run.
    await watch(fixture, [], 1, reviews.dependencies);
    reviews.panes.set(paneName("NBR-0006", SHA, "spec"), "idle");
    const again = await once(fixture, reviews.dependencies);
    assert.deepEqual(reviewLines(again, "NBR-0006"), []);
    assert.equal(readReviewRecord(reportFolder(fixture, "NBR-0006"))?.ended, undefined);
  });
});

test("lowering max_reviews keeps two running reviews and starts no third", async () => {
  const first = heldForReview();
  const second = heldForReview({ id: "NBR-0007", branch: "feat/NBR-0007-other" });
  await withFixture([first, second], async (fixture) => {
    worktreeHere(fixture);
    worktreeHere(fixture, second.branch!);
    hostShows(fixture, BRANCH);
    hostShows(fixture, second.branch!);
    const reviews = fakeReviews(fixture);
    let lowered = false;
    const readSettings = (): SettingsRead => ({
      path: "settings.json",
      settings: {
        trustRepository: false,
        maxAgents: 3,
        maxReviews: lowered ? 1 : 2,
        interval: 300,
        harnessType: "pi",
        harnessModel: "default",
        delegateUntargeted: false,
      },
      defaults: {
        maxAgents: false,
        maxReviews: false,
        interval: false,
        harnessType: false,
        harnessModel: false,
        delegateUntargeted: false,
      },
      warnings: [],
    });
    const time = clock("2026-11-17T10:00:00Z", () => {
      if (!lowered) {
        lowered = true;
        fixture.logbook.changes.push(heldForReview({ id: "NBR-0008", branch: "feat/NBR-0008-other" }));
        worktreeHere(fixture, "feat/NBR-0008-other");
        hostShows(fixture, "feat/NBR-0008-other");
      }
    });
    const run = await watch(fixture, [], 2, { ...reviews.dependencies, readSettings }, time);
    assert.equal(run.code, 0, run.stderr);
    assert.deepEqual(
      reviews.requests.map(({ changeId }) => changeId),
      [first.id, second.id],
    );
    assert.equal(readReviewRecord(reportFolder(fixture, first.id))?.ended, undefined);
    assert.equal(readReviewRecord(reportFolder(fixture, second.id))?.ended, undefined);
    assert.deepEqual(
      recordsNamed(fixture, "bridge.watch.settings.changed").map(([, , body]) => body),
      ["settings changed: max_reviews 2 → 1"],
    );
  });
});

test("with --max-reviews 1 a second change waits until the first review ends", async () => {
  const other = heldForReview({ id: "NBR-0007", branch: "feat/NBR-0007-other" });
  await withFixture([heldForReview(), other], async (fixture) => {
    worktreeHere(fixture);
    worktreeHere(fixture, other.branch!);
    hostShows(fixture, BRANCH);
    hostShows(fixture, other.branch!);
    const reviews = fakeReviews(fixture);
    const first = await watch(fixture, ["--max-reviews", "1"], 2, reviews.dependencies);
    assert.equal(first.code, 0, first.stderr);
    assert.deepEqual(
      reviews.requests.map(({ changeId }) => changeId),
      ["NBR-0006"],
    );

    axisDone(fixture, "NBR-0006", "spec", "clean");
    axisDone(fixture, "NBR-0006", "standards", "findings");
    const second = await watch(fixture, ["--max-reviews", "1"], 1, reviews.dependencies);
    assert.deepEqual(
      reviews.requests.map(({ changeId }) => changeId),
      ["NBR-0006", "NBR-0007"],
    );
    assert.deepEqual(reviewLines(second, "NBR-0006"), ["review findings 0123456"]);
    assert.deepEqual(recordsNamed(fixture, "bridge.watch.review.findings"), [["WARN", 13, "review findings 0123456"]]);
    assert.deepEqual(reviewLines(second, "NBR-0007"), ["review started 0123456"]);
  });
});

test("with --max-reviews 2 two changes are reviewed in the same poll", async () => {
  const other = heldForReview({ id: "NBR-0007", branch: "feat/NBR-0007-other" });
  await withFixture([heldForReview(), other], async (fixture) => {
    worktreeHere(fixture);
    worktreeHere(fixture, other.branch!);
    hostShows(fixture, BRANCH);
    hostShows(fixture, other.branch!);
    const reviews = fakeReviews(fixture);
    const run = await watch(fixture, ["--max-reviews", "2"], 1, reviews.dependencies);
    assert.equal(run.code, 0, run.stderr);
    assert.deepEqual(
      reviews.requests.map(({ changeId }) => changeId),
      ["NBR-0006", "NBR-0007"],
    );
  });
});

test("a running review does not count toward --max-agents", async () => {
  await withFixture(
    [heldForReview({ id: "NBR-0005", branch: BRANCH }), queued({ branch: "feat/queued" })],
    async (fixture) => {
      const path = charted(fixture);
      fixture.runner.worktrees.set(path, [{ branch: BRANCH, path: "/wt/held", linked: true, workspace: "wH" }]);
      hostShows(fixture, BRANCH);
      const reviews = fakeReviews(fixture);
      const delegated: Delegated[] = [];
      const run = await watch(fixture, ["--max-agents", "2"], 2, {
        ...fakeDelegate(delegated),
        ...reviews.dependencies,
      });
      assert.equal(run.code, 0, run.stderr);
      assert.deepEqual(
        reviews.requests.map(({ changeId }) => changeId),
        ["NBR-0005"],
      );
      assert.deepEqual(
        delegated.map(({ changeId }) => changeId),
        ["NBR-0006"],
      );
    },
  );
});

test("a failed start is logged once and the next change still starts", async () => {
  const other = heldForReview({ id: "NBR-0007", branch: "feat/NBR-0007-other" });
  await withFixture([heldForReview(), other], async (fixture) => {
    worktreeHere(fixture);
    worktreeHere(fixture, other.branch!);
    hostShows(fixture, BRANCH);
    hostShows(fixture, other.branch!);
    const reviews = fakeReviews(fixture);
    reviews.failures.set("NBR-0006", "The worktree's head commit is not the merge request's head commit.");
    const run = await watch(fixture, ["--max-reviews", "2"], 2, reviews.dependencies);
    assert.equal(run.code, 0, run.stderr);
    assert.deepEqual(reviewLines(run, "NBR-0006"), [
      "error: review of 0123456 not started: The worktree's head commit is not the merge request's head commit.",
    ]);
    assert.deepEqual(reviewLines(run, "NBR-0007"), ["review started 0123456"]);
    assert.deepEqual(
      reviews.requests.map(({ changeId }) => changeId),
      ["NBR-0006", "NBR-0007", "NBR-0006"],
    );
  });
});

test("a review report warning is logged whether the review started or not", async () => {
  await withFixture([heldForReview()], async (fixture) => {
    worktreeHere(fixture);
    hostShows(fixture, BRANCH);
    const reviews = fakeReviews(fixture);
    const review = reviews.dependencies.review!;
    reviews.dependencies.review = async (request, logbook) => ({
      ...(await review(request, logbook)),
      warnings: ["A"],
    });
    const started = await watch(fixture, [], 1, reviews.dependencies);
    assert.equal(started.code, 0, started.stderr);
    assert.deepEqual(changeLines(started, "NBR-0006"), ["warning: A", "review started 0123456"]);
    assert.deepEqual(recordsNamed(fixture, "bridge.watch.review.warning"), [["WARN", 13, "A"]]);
  });
  await withFixture([heldForReview()], async (fixture) => {
    worktreeHere(fixture);
    hostShows(fixture, BRANCH);
    const run = await watch(fixture, [], 1, {
      review: async () => ({ ok: false, message: "no tabs", warnings: ["A"] }),
    });
    assert.equal(run.code, 0, run.stderr);
    assert.deepEqual(changeLines(run, "NBR-0006"), ["warning: A", "error: review of 0123456 not started: no tabs"]);
  });
});

test("removing the label keeps the running review and starts none for a later commit", async () => {
  await withFixture([heldForReview()], async (fixture) => {
    worktreeHere(fixture);
    hostShows(fixture, BRANCH);
    const reviews = fakeReviews(fixture);
    await watch(fixture, ["--max-reviews", "2"], 1, reviews.dependencies);
    hostShows(fixture, BRANCH, { sha: OTHER_SHA, labels: ["nautilus"] });
    const run = await watch(fixture, ["--max-reviews", "2"], 2, reviews.dependencies);
    assert.equal(run.code, 0, run.stderr);
    assert.deepEqual(
      reviews.requests.map(({ commit }) => commit),
      [SHA],
    );
    assert.deepEqual(reviewLines(run, "NBR-0006"), []);
    assert.equal(readReviewRecord(reportFolder(fixture, "NBR-0006"))?.ended, undefined);
  });
});

test("a watcher review ends once, incomplete when an axis agent stops without its file, and is not restarted", async () => {
  await withFixture([heldForReview()], async (fixture) => {
    worktreeHere(fixture);
    hostShows(fixture, BRANCH);
    const reviews = fakeReviews(fixture);
    const started = await watch(fixture, [], 1, reviews.dependencies);
    assert.deepEqual(reviewLines(started, "NBR-0006"), ["review started 0123456"]);

    // One axis file is there; the other agent still works.
    axisDone(fixture, "NBR-0006", "spec", "clean");
    const working = await watch(fixture, [], 1, reviews.dependencies);
    assert.deepEqual(reviewLines(working, "NBR-0006"), []);

    // The agent stops without its file; a new watcher ends the review.
    reviews.panes.set(paneName("NBR-0006", SHA, "standards"), "idle");
    const ended = await watch(fixture, [], 2, reviews.dependencies);
    assert.deepEqual(reviewLines(ended, "NBR-0006"), ["review incomplete 0123456"]);
    assert.deepEqual(recordsNamed(fixture, "bridge.watch.review.incomplete"), [
      ["WARN", 13, "review incomplete 0123456"],
    ]);
    assert.equal(readReviewRecord(reportFolder(fixture, "NBR-0006"))?.ended?.verdict, "incomplete");

    const later = await watch(fixture, [], 2, reviews.dependencies);
    assert.deepEqual(reviewLines(later, "NBR-0006"), []);
    assert.equal(reviews.requests.length, 1);
  });
});

test("a gone review pane ends the review as incomplete", async () => {
  await withFixture([heldForReview()], async (fixture) => {
    worktreeHere(fixture);
    hostShows(fixture, BRANCH);
    const reviews = fakeReviews(fixture);
    await watch(fixture, [], 1, reviews.dependencies);
    reviews.panes.set(paneName("NBR-0006", SHA, "spec"), "gone");
    const run = await watch(fixture, [], 1, reviews.dependencies);
    assert.deepEqual(reviewLines(run, "NBR-0006"), ["review incomplete 0123456"]);
    for (const line of run.lines) assert.match(line, LINE);
  });
});

// herdr-core

const HC_ENVIRONMENT = { HC_TERMINAL_ID: "t0", HERDR_ENV: "1" };

// hc answers its version and status; tests add the rest.
function hcAnswers(fixture: Fixture, more: (args: string[]) => CommandResult | undefined = () => undefined): void {
  fixture.runner.override = (command, args) => {
    if (command !== "hc") return undefined;
    const answer = more(args);
    if (answer) return answer;
    if (args[0] === "--version") return ok("hc 0.1.22\n");
    if (args[0] === "server" && args[1] === "status") return ok(JSON.stringify({ version: "0.1.22" }));
    if (args[0] === "ls") return ok(JSON.stringify({ terminals: [] }));
    return undefined;
  };
}

test("with HC_TERMINAL_ID and HERDR_ENV both set, the watcher checks hc before it starts and asks no herdr", async () => {
  await withFixture([], async (fixture) => {
    hcAnswers(fixture);
    const run = await watch(fixture, [], 1, { environment: HC_ENVIRONMENT });
    assert.equal(run.code, 0, run.stderr);
    assert.deepEqual(fixture.runner.commands("hc", "server", "status"), [["server", "status", "--json"]]);
    assert.match(run.lines[0], /backend herdr-core$/);
    assertNoHerdrCall(fixture.runner.calls);
    const onceRun = await watch(fixture, ["--once"], 1, { environment: HC_ENVIRONMENT });
    assert.equal(onceRun.code, 0, onceRun.stderr);
    assert.match(onceRun.lines[0], /backend herdr-core$/);
  });
});

test("--backend hc starts outside both when hc answers and holds the watcher lock", async () => {
  await withFixture([], async (fixture) => {
    hcAnswers(fixture);
    let stop: ((signal: string) => void) | undefined;
    const run = await watch(fixture, ["--backend", "hc"], 1, {
      environment: { HC_TERMINAL_ID: undefined, HERDR_ENV: undefined },
      onSignal: (listener) => {
        stop = listener;
        return () => undefined;
      },
      sleep: async () => {
        assert.equal(existsSync(lockPath(fixture)), true);
        stop?.("SIGINT");
      },
    });
    assert.equal(run.code, 0, run.stderr);
    assert.match(run.lines[0], /backend herdr-core \(from --backend\)$/);
    assert.deepEqual(fixture.runner.commands("hc", "server", "status"), [["server", "status", "--json"]]);
    assertNoHerdrCall(fixture.runner.calls);
    assert.equal(existsSync(lockPath(fixture)), false);
  });
});

test("--backend hc refuses a failed check before it takes a lock or calls the Logbook", async () => {
  await withFixture([change()], async (fixture) => {
    hcAnswers(fixture, (args) => (args[0] === "server" ? failed("cannot connect to the core") : undefined));
    const run = await watch(fixture, ["--backend", "hc"], 1, {
      environment: { HC_TERMINAL_ID: undefined, HERDR_ENV: undefined },
    });
    assert.equal(run.code, 4);
    assert.match(run.stderr, /hc does not answer: cannot connect to the core/);
    assert.equal(existsSync(lockPath(fixture)), false);
    assert.equal(existsSync(fixture.state), false);
    assert.deepEqual(fixture.logbook.calls, []);
    assertNoHerdrCall(fixture.runner.calls);
  });
});

test("--backend herdr checks Herdr outside both and never calls hc", async () => {
  await withFixture([], async (fixture) => {
    const run = await watch(fixture, ["--backend", "herdr", "--once"], 1, {
      environment: { HC_TERMINAL_ID: undefined, HERDR_ENV: undefined },
    });
    assert.equal(run.code, 0, run.stderr);
    assert.match(run.lines[0], /backend Herdr TUI \(from --backend\)$/);
    assert.deepEqual(fixture.runner.commands("herdr", "workspace", "list"), [["workspace", "list"]]);
    assert.deepEqual(fixture.runner.commands("hc"), []);
  });
});

test("--once --backend hc uses hc without the Herdr fallback", async () => {
  await withFixture([], async (fixture) => {
    hcAnswers(fixture);
    const run = await watch(fixture, ["--once", "--backend", "hc"], 1, {
      environment: { HC_TERMINAL_ID: undefined, HERDR_ENV: undefined },
    });
    assert.equal(run.code, 0, run.stderr);
    assert.match(run.lines[0], /backend herdr-core \(from --backend\)$/);
    assert.deepEqual(fixture.runner.commands("hc", "server", "status"), [["server", "status", "--json"]]);
    assertNoHerdrCall(fixture.runner.calls);
  });
});

test("inside herdr-core the watcher refuses to start when hc does not answer", async () => {
  await withFixture([change()], async (fixture) => {
    hcAnswers(fixture, (args) => (args[0] === "server" ? failed("cannot connect to the core") : undefined));
    const run = await watch(fixture, [], 1, { environment: HC_ENVIRONMENT });
    assert.equal(run.code, 4);
    assert.match(run.stderr, /hc does not answer: cannot connect to the core/);
    assert.deepEqual(fixture.logbook.calls, []);
  });
});

test("outside both backends the watcher refuses with --backend guidance, and --once still runs", async () => {
  await withFixture([change()], async (fixture) => {
    const run = await watch(fixture, [], 1, { environment: { HERDR_ENV: undefined } });
    assert.equal(run.code, 4);
    assert.match(run.stderr, /Herdr TUI.*herdr-core/);
    assert.match(run.stderr, /Outside both, start it with --backend hc or --backend herdr\./);
    assert.deepEqual([...fixture.runner.commands("herdr"), ...fixture.runner.commands("hc")], []);
    assert.deepEqual(fixture.logbook.calls, []);
  });
  await withFixture([change()], async (fixture) => {
    local(fixture);
    fixture.runner.override = (command) =>
      command === "herdr" ? failed("cannot connect to the herdr socket") : undefined;
    const run = await once(fixture, { environment: { HERDR_ENV: undefined } });
    assert.equal(run.code, 0, run.stderr);
    assert.deepEqual(writes(fixture), ["record", "done"]);
    assertKept(fixture);
  });
});

// Cleanup on herdr-core: Git lists the worktrees, and hc holds the terminals.
function gitWorktrees(args: string[]): CommandResult | undefined {
  if (args[2] !== "worktree") return undefined;
  if (args[3] === "list") {
    return ok(
      `worktree ${REPO}\nHEAD ${SHA}\nbranch refs/heads/main\n\nworktree ${WORKTREE}\nHEAD ${SHA}\nbranch refs/heads/${BRANCH}\n\n`,
    );
  }
  return ok();
}

function hcCleanup(fixture: Fixture, hc: InMemoryHc, herdr: "answers" | "down" = "down"): void {
  local(fixture, { workspace: undefined });
  fixture.runner.override = (command, args) => {
    if (command === "hc") {
      if (args[0] === "--version") return ok("hc 0.1.22\n");
      return hc.run(command, args);
    }
    if (command === "git") return gitWorktrees(args);
    if (command === "herdr" && herdr === "down" && args[0] === "worktree")
      return failed("cannot connect to the herdr socket");
    return undefined;
  };
}

const LABELS = { "nautilus.change": "NBR-0006", "nautilus.role": "implementation" };

const REPOSITORY_SPACE = { "herdr.space": "nautilus-repo-demo", "nautilus.role": "repository" };

test("inside herdr-core cleanup ends the change's terminals, removes checkout and branch with Git, and keeps the repository shell", async () => {
  await withFixture([doneChange()], async (fixture) => {
    const hc = new InMemoryHc(() => 0);
    const shell = hc.addTerminal({ cwd: REPO, keep: true, labels: REPOSITORY_SPACE });
    const live = hc.addTerminal({ argv: ["claude"], status: "idle", labels: LABELS });
    const review = hc.addTerminal({
      argv: ["claude"],
      status: "done",
      labels: { "nautilus.change": "NBR-0006", "nautilus.axis": "spec" },
    });
    hcCleanup(fixture, hc, "down");
    const run = await watch(fixture, [], 1, { environment: HC_ENVIRONMENT });
    assert.equal(run.code, 0, run.stderr);
    assert.deepEqual(changeLines(run, "NBR-0006"), [`cleaned up ${WORKTREE}`]);
    assert.deepEqual([live.state, review.state, shell.state], ["finished", "finished", "live"]);
    assert.deepEqual(fixture.runner.commands("git", "-C", REPO, "worktree", "remove"), [
      ["-C", REPO, "worktree", "remove", WORKTREE],
    ]);
    assert.deepEqual(branchDeletions(fixture), [["-C", REPO, "branch", "-D", BRANCH]]);
    assertNoHerdrCall(fixture.runner.calls);
    assertNoForce(fixture);
  });
});

test("inside herdr-core a former Herdr child checkout is removed with Git and its Herdr workspace is left alone", async () => {
  await withFixture([doneChange()], async (fixture) => {
    const hc = new InMemoryHc(() => 0);
    const shell = hc.addTerminal({ cwd: REPO, keep: true, labels: REPOSITORY_SPACE });
    const live = hc.addTerminal({ argv: ["claude"], status: "idle", labels: LABELS });
    hcCleanup(fixture, hc, "answers");
    fixture.runner.worktrees.get(REPO)![1].workspace = "wK";
    fixture.runner.workspaces.push(
      { workspace_id: "wParent", worktree: { repo_root: REPO, is_linked_worktree: false } },
      { workspace_id: "wK", worktree: { repo_root: REPO, is_linked_worktree: true } },
    );
    const run = await watch(fixture, [], 1, { environment: HC_ENVIRONMENT });
    assert.equal(run.code, 0, run.stderr);
    assert.deepEqual(changeLines(run, "NBR-0006"), [`cleaned up ${WORKTREE}`]);
    assert.equal(live.state, "finished");
    assert.equal(shell.state, "live");
    assert.deepEqual(fixture.runner.commands("git", "-C", REPO, "worktree", "remove"), [
      ["-C", REPO, "worktree", "remove", WORKTREE],
    ]);
    assert.deepEqual(branchDeletions(fixture), [["-C", REPO, "branch", "-D", BRANCH]]);
    assertNoHerdrCall(fixture.runner.calls);
    assert.ok(fixture.runner.workspaces.some((value) => (value as Record<string, unknown>).workspace_id === "wK"));
    assertNoForce(fixture);
  });
});

test("inside herdr-core a change without hc terminals is skipped with exactly one line and its checkout is kept", async () => {
  await withFixture([doneChange()], async (fixture) => {
    hcCleanup(fixture, new InMemoryHc(() => 0), "answers");
    fixture.runner.worktrees.get(REPO)![1].workspace = "wK";
    const run = await watch(fixture, [], 3, { environment: HC_ENVIRONMENT });
    assert.equal(run.code, 0, run.stderr);
    const lines = changeLines(run, "NBR-0006");
    assert.deepEqual(lines, [
      "skipped: NBR-0006 has no hc terminal, so herdr-core did not start it; keeping the checkout",
    ]);
    assertKept(fixture);
    assert.deepEqual(fixture.runner.commands("git", "-C", REPO, "worktree", "remove"), []);
    assertNoHerdrCall(fixture.runner.calls);
  });
});

test("inside herdr-core cleanup without a Charts path skips with a note and asks no Herdr", async () => {
  await withFixture([doneChange()], async (fixture) => {
    const hc = new InMemoryHc(() => 0);
    const live = hc.addTerminal({ argv: ["claude"], status: "idle", labels: LABELS });
    hcCleanup(fixture, hc, "answers");
    fixture.runner.charts.set("demo", { id: "demo", local_path_status: "missing" });
    const run = await watch(fixture, [], 1, { environment: HC_ENVIRONMENT });
    assert.equal(run.code, 0, run.stderr);
    assert.deepEqual(changeLines(run, "NBR-0006"), ["skipped: Charts gives no local path for demo on this machine"]);
    assert.equal(live.state, "live");
    assertKept(fixture);
    assert.deepEqual(fixture.runner.commands("git", "-C", REPO, "worktree", "remove"), []);
    assertNoHerdrCall(fixture.runner.calls);
  });
});

// Charts answers its version with the given one; other commands keep the
// fixture's override.
function chartsReports(fixture: Fixture, version: string): void {
  const previous = fixture.runner.override;
  fixture.runner.override = (command, args) =>
    command === process.execPath && args[0]?.endsWith("/charts.js") && args[1] === "--version"
      ? ok(JSON.stringify({ module: "charts", version }))
      : previous?.(command, args);
}

test("inside herdr-core cleanup with Charts outside its range notes the reason, not a missing local path", async () => {
  await withFixture([doneChange()], async (fixture) => {
    const hc = new InMemoryHc(() => 0);
    const live = hc.addTerminal({ argv: ["claude"], status: "idle", labels: LABELS });
    hcCleanup(fixture, hc, "answers");
    chartsReports(fixture, "3.1.0");
    const run = await watch(fixture, ["--backend", "hc"], 1, { environment: HC_ENVIRONMENT });
    assert.equal(run.code, 0, run.stderr);
    const lines = changeLines(run, "NBR-0006");
    assert.deepEqual(lines, ["skipped: Charts was skipped because version 3.1.0 is outside supported range ^0.1."]);
    assert.ok(lines.every((line) => !/no local path/.test(line)));
    assert.equal(live.state, "live");
    assertKept(fixture);
    assert.deepEqual(fixture.runner.commands("git", "-C", REPO, "worktree", "remove"), []);
  });
});

test("the Charts-unavailable note falls back to a missing command when no reason is known", () => {
  assert.equal(chartsSkipped({}), "Charts was skipped because command was not found.");
  assert.equal(
    chartsSkipped({ chartsUnavailableReason: "version 5.0.0 is outside supported range ^0.1" }),
    "Charts was skipped because version 5.0.0 is outside supported range ^0.1.",
  );
});

const NO_BACKEND = { HERDR_ENV: undefined };

function cleanupLines(run: Run): string[] {
  return run.lines.filter((line) => line.includes("cleanup")).map((line) => line.split(" ").slice(1).join(" "));
}

test("--once outside both backends asks hc first and, when hc answers, cleans up with Git and never runs herdr", async () => {
  await withFixture([doneChange()], async (fixture) => {
    const hc = new InMemoryHc(() => 0);
    const live = hc.addTerminal({ argv: ["claude"], status: "idle", labels: LABELS });
    hcCleanup(fixture, hc, "answers");
    const run = await once(fixture, { environment: NO_BACKEND });
    assert.equal(run.code, 0, run.stderr);
    assert.deepEqual(changeLines(run, "NBR-0006"), [`cleaned up ${WORKTREE}`]);
    assert.equal(live.state, "finished");
    assert.deepEqual(fixture.runner.commands("git", "-C", REPO, "worktree", "remove"), [
      ["-C", REPO, "worktree", "remove", WORKTREE],
    ]);
    assertNoHerdrCall(fixture.runner.calls);
    assert.deepEqual(cleanupLines(run), []);
  });
});

test("--once outside both backends falls back to Herdr TUI when hc does not answer", async () => {
  await withFixture([doneChange()], async (fixture) => {
    local(fixture);
    fixture.runner.override = (command) => (command === "hc" ? failed("cannot connect to the core") : undefined);
    const run = await once(fixture, { environment: NO_BACKEND });
    assert.equal(run.code, 0, run.stderr);
    assert.deepEqual(changeLines(run, "NBR-0006"), [`cleaned up ${WORKTREE}`]);
    assert.deepEqual(removals(fixture), [["worktree", "remove", "--workspace", "wK"]]);
    assert.deepEqual(fixture.runner.commands("hc", "server", "status"), [["server", "status", "--json"]]);
  });
});

test("--once outside both backends skips cleanup with one line when neither hc nor herdr answers", async () => {
  await withFixture([change()], async (fixture) => {
    local(fixture);
    fixture.runner.override = (command) =>
      command === "hc" || command === "herdr" ? failed(`cannot connect to ${command}`) : undefined;
    const run = await once(fixture, { environment: NO_BACKEND });
    assert.equal(run.code, 0, run.stderr);
    assert.deepEqual(writes(fixture), ["record", "done"]);
    assert.deepEqual(cleanupLines(run), ["watch cleanup skipped: herdr does not answer: cannot connect to herdr"]);
    assertKept(fixture);
  });
});

test("inside Herdr TUI a merged change that hc holds is cleaned up through hc and Git", async () => {
  await withFixture([doneChange()], async (fixture) => {
    const hc = new InMemoryHc(() => 0);
    const live = hc.addTerminal({ argv: ["pi"], status: "idle", labels: LABELS });
    hcCleanup(fixture, hc, "answers");
    const run = await watch(fixture);
    assert.equal(run.code, 0, run.stderr);
    assert.deepEqual(changeLines(run, "NBR-0006"), [`cleaned up ${WORKTREE}`]);
    assert.equal(live.state, "finished");
    assert.deepEqual(fixture.runner.commands("git", "-C", REPO, "worktree", "remove"), [
      ["-C", REPO, "worktree", "remove", WORKTREE],
    ]);
    assert.deepEqual(removals(fixture), []);
  });
});

test("inside herdr-core the watcher passes the recorded model and review request to the agent", async () => {
  await withFixture(
    [queued({ harnessType: "claude", harnessModel: "sonnet", reviewRequest: true })],
    async (fixture) => {
      const path = charted(fixture);
      const hc = new InMemoryHc(() => 0);
      fixture.runner.override = (command, args) => {
        if (command === "hc") return args[0] === "--version" ? ok("hc 0.1.22\n") : hc.run(command, args);
        if (command === "git" && args[2] === "rev-parse") return ok(`${path}\n`);
        if (command === "git" && args[2] === "remote") return ok(`${GITHUB}\n`);
        if (command === "herdr") return failed("herdr: command not found");
        return undefined;
      };
      let templateReads = 0;
      const run = await watch(fixture, [], 1, {
        environment: { ...HC_ENVIRONMENT, NAUTILUS_CHARTS: fixture.chartsPath },
        readTemplates: () => {
          templateReads += 1;
          return {
            delegate: readDelegateTemplate().replace("# Prompt", "# Prompt\nPinned watcher delegation template"),
            review: readReviewTemplate(),
          };
        },
      });
      assert.equal(run.code, 0, run.stderr);
      assert.equal(templateReads, 1);
      assert.deepEqual(claims(fixture), ["NBR-0006"]);
      const lines = changeLines(run, "NBR-0006");
      assert.ok(
        lines.some((line) => line.startsWith("delegated ")),
        lines.join("\n"),
      );
      assert.equal(
        lines.some((line) => /not grouped|retrying:/.test(line)),
        false,
        lines.join("\n"),
      );
      const implementation = hc.terminals.filter((terminal) => terminal.labels["nautilus.role"] === "implementation");
      assert.equal(implementation.length, 1);
      assert.deepEqual(implementation[0].argv, ["/usr/local/bin/claude", "--model", "sonnet"]);
      assert.equal(implementation[0].labels["nautilus.change"], "NBR-0006");
      assert.equal(implementation[0].labels["nautilus.model"], "sonnet");
      assert.equal(implementation[0].sent.length, 1);
      assert.ok(implementation[0].sent[0].includes("Pinned watcher delegation template"));
      assert.match(implementation[0].sent[0], /nautilus-review/);
      assert.ok(fixture.runner.commands("git").some((args) => args.includes("worktree") && args.includes("add")));
      assertNoHerdrCall(fixture.runner.calls);
      const shells = hc.terminals.filter((terminal) => terminal.labels["nautilus.role"] === "repository");
      assert.equal(shells.length, 1);
      assert.equal(shells[0].cwd, path);
      assert.equal(shells[0].keep, true);
      assert.equal(shells[0].labels["herdr.space"], "nautilus-repo-demo");
      const runs = hc.hcCalls().filter((args) => args[0] === "run");
      assert.ok(runs[0].includes("nautilus.role=repository"));
    },
  );
});

test("inside herdr-core a failed repository shell is logged as a warning and the watcher still delegates", async () => {
  await withFixture([queued({ harnessType: "claude" })], async (fixture) => {
    const path = charted(fixture);
    const hc = new InMemoryHc(() => 0);
    hc.failures.run = { stderr: JSON.stringify({ error: { kind: "spawn", message: "no shell here" } }), times: 1 };
    fixture.runner.override = (command, args) => {
      if (command === "hc") return args[0] === "--version" ? ok("hc 0.1.22\n") : hc.run(command, args);
      if (command === "git" && args[2] === "rev-parse") return ok(`${path}\n`);
      if (command === "git" && args[2] === "remote") return ok(`${GITHUB}\n`);
      return undefined;
    };
    const run = await watch(fixture, [], 1, {
      environment: { ...HC_ENVIRONMENT, NAUTILUS_CHARTS: fixture.chartsPath },
    });
    assert.equal(run.code, 0, run.stderr);
    const lines = changeLines(run, "NBR-0006");
    assert.match(lines.find((line) => line.startsWith("warning:")) ?? "", /repository space: no shell here/);
    assert.ok(
      lines.some((line) => line.startsWith("delegated ")),
      lines.join("\n"),
    );
    assert.equal(
      lines.some((line) => line.startsWith("retrying:")),
      false,
    );
    assert.deepEqual(claims(fixture), ["NBR-0006"]);
    assert.equal(hc.terminals.filter((terminal) => terminal.labels["nautilus.role"] === "repository").length, 0);
    assert.equal(hc.terminals.filter((terminal) => terminal.labels["nautilus.role"] === "implementation").length, 1);
    assertNoHerdrCall(fixture.runner.calls);
  });
});

test("inside herdr-core the watcher refuses to start with an unsupported hc", async () => {
  await withFixture([], async (fixture) => {
    hcAnswers(fixture, (args) => (args[0] === "--version" ? ok("hc 0.2.0\n") : undefined));
    const run = await watch(fixture, [], 1, { environment: HC_ENVIRONMENT });
    assert.equal(run.code, 4);
    assert.match(run.stderr, /hc 0\.2\.0 is not supported/);
  });
});
