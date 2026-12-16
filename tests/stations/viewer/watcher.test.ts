import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  emptyWatcherState,
  watcherStatePath,
  writeWatcherState,
  type WatcherState as WatcherFailures,
} from "../../../src/shared/watcher-files.ts";
import {
  createWatcherController,
  liveWatcherFailures,
  type WatcherChild,
  type WatcherState,
} from "../../../src/stations/viewer/watcher.ts";
import { toRecord, watchEvent, type WatchEvent } from "../../../src/shared/watch-events.ts";

// A daily file of the events at their times.
function writeDay(directory: string, day: string, events: Array<[string, WatchEvent]>): void {
  writeFileSync(
    join(directory, `watch-${day}.jsonl`),
    events.map(([time, event]) => `${JSON.stringify(toRecord(event, new Date(time)))}\n`).join(""),
  );
}

function started(processId: number, once = false): WatchEvent {
  const common = {
    machine: "host",
    processId,
    backend: "hc",
    backendName: "herdr-core",
    backendFromOption: false,
    delegateUntargeted: false,
  };
  return watchEvent.started(
    once
      ? { mode: "once", ...common }
      : { mode: "loop", ...common, interval: 300, maxAgents: 3, maxReviews: 1, delegationPaused: false },
  );
}

class FakeChild extends EventEmitter {
  readonly stderr = new EventEmitter();
  pid?: number;
  killCalls: string[] = [];

  kill(signal: "SIGTERM"): boolean {
    this.killCalls.push(signal);
    return true;
  }

  exit(code: number | null, signal: NodeJS.Signals | null = null): void {
    this.emit("exit", code, signal);
  }
}

function child(): FakeChild {
  return new FakeChild();
}

function asChild(value: FakeChild): WatcherChild {
  return value as unknown as WatcherChild;
}

function assertState(actual: WatcherState, status: WatcherState["status"]): void {
  assert.equal(actual.status, status);
}

const spawnOptions = {
  stdio: ["ignore", "ignore", "pipe"] as ["ignore", "ignore", "pipe"],
  detached: true as const,
};

test("starts one silent, detached watcher with the given command and options", () => {
  const process = child();
  const calls: Array<{ command: string; args: string[]; options: typeof spawnOptions }> = [];
  const controller = createWatcherController({
    command: "/node",
    args: ["--no-warnings", "/bridge.ts", "watch", "--interval", "120", "--max-agents", "2"],
    directory: "/state",
    watcherRunning: () => false,
    spawn: (command, args, options) => {
      calls.push({ command, args, options });
      return asChild(process);
    },
  });

  controller.start();
  controller.start();

  assert.deepEqual(calls, [
    {
      command: "/node",
      args: ["--no-warnings", "/bridge.ts", "watch", "--interval", "120", "--max-agents", "2"],
      options: spawnOptions,
    },
  ]);
  assertState(controller.state(), "on");
});

test("reuses a live watcher and follows its lock without spawning or killing it", async () => {
  let live = true;
  let spawns = 0;
  let kills = 0;
  const controller = createWatcherController({
    command: "node",
    args: [],
    directory: "/state",
    watcherRunning: () => live,
    spawn: () => {
      spawns += 1;
      return asChild(child());
    },
    kill: () => {
      kills += 1;
    },
  });

  controller.start();
  assertState(controller.state(), "on");
  live = false;
  assertState(controller.state(), "off");
  await controller.stop();

  assert.equal(spawns, 0);
  assert.equal(kills, 0);
});

test("uses a child's error output when it exits with an error and does not restart it", () => {
  const process = child();
  let spawns = 0;
  const controller = createWatcherController({
    command: "node",
    args: [],
    directory: "/state",
    watcherRunning: () => false,
    spawn: () => {
      spawns += 1;
      return asChild(process);
    },
  });

  controller.start();
  process.stderr.emit("data", "bridge watch: neither gh nor glab is available\n");
  process.exit(1);
  controller.start();

  assert.deepEqual(controller.state(), {
    status: "error",
    reason: "bridge watch: neither gh nor glab is available",
  });
  assert.equal(spawns, 1);
});

test("shows a new live watcher after the viewer's child fails", () => {
  const process = child();
  let live = false;
  const controller = createWatcherController({
    command: "node",
    args: [],
    directory: "/state",
    watcherRunning: () => live,
    spawn: () => asChild(process),
  });

  controller.start();
  process.stderr.emit("data", "bridge watch: missing login\n");
  process.exit(1);
  live = true;

  assert.deepEqual(controller.state(), { status: "on", reason: "bridge watch: missing login" });
});

test("uses the injected own error line when a child exits without stderr", () => {
  const process = child();
  process.pid = 4242;
  const controller = createWatcherController({
    command: "node",
    args: [],
    directory: "/state",
    watcherRunning: () => false,
    spawn: () => asChild(process),
    lastLogLine: (directory, date, processId) => {
      assert.equal(directory, "/state");
      assert.equal(date.toISOString(), "2026-11-17T10:05:00.000Z");
      assert.equal(processId, 4242);
      return "NBR-0047 error: delegation failed after the claim";
    },
    now: () => new Date("2026-11-17T10:05:00.000Z"),
  });

  controller.start();
  process.exit(1);

  assert.deepEqual(controller.state(), {
    status: "error",
    reason: "NBR-0047 error: delegation failed after the claim",
  });
});

test("uses the last error from this watcher before another process starts", () => {
  const directory = mkdtempSync(join(tmpdir(), "bridge-view-own-error-"));
  const process = child();
  process.pid = 4242;
  const date = new Date("2026-11-17T10:05:00.000Z");
  try {
    writeDay(directory, "2026-11-17", [
      ["2026-11-17T09:00:00Z", started(681582, true)],
      ["2026-11-17T09:30:00Z", watchEvent.changeError("NBR-0001", "an earlier process error")],
      ["2026-11-17T09:31:00Z", watchEvent.stoppedError("an earlier process error")],
      ["2026-11-17T10:00:00Z", started(4242)],
      ["2026-11-17T10:01:00Z", started(681583, true)],
      ["2026-11-17T10:01:30Z", watchEvent.changeError("NBR-0047", "another process error")],
      ["2026-11-17T10:02:00Z", watchEvent.stoppedError("another process error")],
    ]);
    const controller = createWatcherController({
      command: "node",
      args: [],
      directory,
      now: () => date,
      watcherRunning: () => false,
      spawn: () => asChild(process),
    });

    controller.start();
    process.exit(1);

    assert.deepEqual(controller.state(), { status: "error", reason: "watcher exited with code 1" });
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("reads the last matching error written after this watcher starts", () => {
  const directory = mkdtempSync(join(tmpdir(), "bridge-view-own-error-"));
  const process = child();
  process.pid = 4242;
  const date = new Date("2026-11-17T10:05:00.000Z");
  try {
    writeDay(directory, "2026-11-17", [
      ["2026-11-17T10:00:00Z", started(4242)],
      ["2026-11-17T10:01:00Z", watchEvent.changeError("NBR-0047", "first failure")],
      ["2026-11-17T10:04:00Z", watchEvent.delegationFailed("NBR-0047", "pane failed")],
      ["2026-11-17T10:04:30Z", watchEvent.stateWriteFailed("/state/watcher-state.json", "EACCES")],
      ["2026-11-17T10:05:00Z", watchEvent.stoppedError("pane failed")],
    ]);
    const controller = createWatcherController({
      command: "node",
      args: [],
      directory,
      now: () => date,
      watcherRunning: () => false,
      spawn: () => asChild(process),
    });

    controller.start();
    process.exit(1);

    assert.deepEqual(controller.state(), {
      status: "error",
      reason: "NBR-0047 error: delegation failed after the claim, which is kept: pane failed",
    });
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("uses the error stop's reason when no error event came before it", () => {
  const directory = mkdtempSync(join(tmpdir(), "bridge-view-own-error-"));
  const process = child();
  process.pid = 4242;
  try {
    writeDay(directory, "2026-11-17", [
      ["2026-11-17T10:00:00Z", started(4242)],
      ["2026-11-17T10:01:00Z", watchEvent.refreshWarning("NBR-0047", "no error occurred")],
      ["2026-11-17T10:05:00Z", watchEvent.stoppedError("cannot write the log /state/watch-2026-11-17.jsonl: EISDIR")],
    ]);
    const controller = createWatcherController({
      command: "node",
      args: [],
      directory,
      now: () => new Date("2026-11-17T10:05:00.000Z"),
      watcherRunning: () => false,
      spawn: () => asChild(process),
    });

    controller.start();
    process.exit(1);

    assert.deepEqual(controller.state(), {
      status: "error",
      reason: "watch error: cannot write the log /state/watch-2026-11-17.jsonl: EISDIR",
    });
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("falls back to the child's exit code when there is no own error stop", () => {
  const directory = mkdtempSync(join(tmpdir(), "bridge-view-own-error-"));
  const process = child();
  process.pid = 4242;
  const date = new Date("2026-11-17T10:05:00.000Z");
  try {
    // An error event without an error stop, and plain-text lines that only
    // read like one, are not the watcher's error stop.
    writeDay(directory, "2026-11-17", [
      ["2026-11-17T10:00:00Z", started(4242)],
      ["2026-11-17T10:01:00Z", watchEvent.changeError("NBR-0047", "a failure the watcher retried")],
    ]);
    writeFileSync(
      join(directory, "watch-2026-11-17.jsonl"),
      [
        "2026-11-17T10:04:00Z NBR-0047 error: a plain-text line",
        "2026-11-17T10:05:00Z watch stopped on an error",
        "",
      ].join("\n"),
      { flag: "a" },
    );
    const controller = createWatcherController({
      command: "node",
      args: [],
      directory,
      now: () => date,
      watcherRunning: () => false,
      spawn: () => asChild(process),
    });

    controller.start();
    process.exit(1);

    assert.deepEqual(controller.state(), { status: "error", reason: "watcher exited with code 1" });
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("reads a watcher error from the previous UTC day when it started before midnight", () => {
  const directory = mkdtempSync(join(tmpdir(), "bridge-view-own-error-"));
  const process = child();
  process.pid = 4242;
  const date = new Date("2026-11-18T00:05:00.000Z");
  try {
    writeDay(directory, "2026-11-17", [["2026-11-17T23:59:00Z", started(4242)]]);
    writeDay(directory, "2026-11-18", [
      ["2026-11-18T00:01:00Z", watchEvent.changeError("NBR-0047", "delegation failed after midnight")],
      ["2026-11-18T00:05:00Z", watchEvent.stoppedError("delegation failed after midnight")],
    ]);
    const controller = createWatcherController({
      command: "node",
      args: [],
      directory,
      now: () => date,
      watcherRunning: () => false,
      spawn: () => asChild(process),
    });

    controller.start();
    process.exit(1);

    assert.deepEqual(controller.state(), {
      status: "error",
      reason: "NBR-0047 error: delegation failed after midnight",
    });
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("uses the child's exit signal when no error output or own error line exists", () => {
  const process = child();
  process.pid = 4242;
  const controller = createWatcherController({
    command: "node",
    args: [],
    directory: "/missing",
    watcherRunning: () => false,
    spawn: () => asChild(process),
  });

  controller.start();
  process.exit(null, "SIGTERM");

  assert.deepEqual(controller.state(), { status: "error", reason: "watcher exited with SIGTERM" });
});

test("treats a lock refusal as a watcher started elsewhere", () => {
  const process = child();
  let live = false;
  let kills = 0;
  const controller = createWatcherController({
    command: "node",
    args: [],
    directory: "/state",
    watcherRunning: () => live,
    spawn: () => asChild(process),
    kill: () => {
      kills += 1;
    },
  });

  controller.start();
  process.stderr.emit("data", "bridge watch: another watcher runs on this machine (lock /state/watch.lock)\n");
  live = true;
  process.exit(1);

  assertState(controller.state(), "on");
  assert.equal(kills, 0);
});

test("stop sends one SIGTERM, keeps stopping until exit, and shares its promise", async () => {
  const process = child();
  const kills: Array<{ child: WatcherChild; signal: "SIGTERM" }> = [];
  const controller = createWatcherController({
    command: "node",
    args: [],
    directory: "/state",
    watcherRunning: () => false,
    spawn: () => asChild(process),
    kill: (watcher, signal) => kills.push({ child: watcher, signal }),
  });
  controller.start();

  const first = controller.stop();
  const second = controller.stop();
  let resolved = false;
  void first.then(() => {
    resolved = true;
  });
  await Promise.resolve();
  assert.equal(resolved, false);
  assert.strictEqual(second, first);
  assert.deepEqual(kills, [{ child: asChild(process), signal: "SIGTERM" }]);
  assertState(controller.state(), "stopping");

  process.exit(0);
  await first;
  assert.equal(resolved, true);
  assertState(controller.state(), "off");
});

test("stop without a watcher started by this viewer resolves at once", async () => {
  let kills = 0;
  const controller = createWatcherController({
    command: "node",
    args: [],
    directory: "/state",
    enabled: false,
    watcherRunning: () => true,
    spawn: () => asChild(child()),
    kill: () => {
      kills += 1;
    },
  });

  await controller.stop();

  assert.equal(kills, 0);
});

test("toggle stops its running child and waits until it exits", async () => {
  const process = child();
  const kills: Array<{ child: WatcherChild; signal: "SIGTERM" }> = [];
  const controller = createWatcherController({
    command: "node",
    args: [],
    directory: "/state",
    watcherRunning: () => false,
    spawn: () => asChild(process),
    kill: (watcher, signal) => kills.push({ child: watcher, signal }),
  });
  controller.start();

  const toggled = controller.toggle();
  assert.equal(toggled.result, "stopping");
  assert.deepEqual(kills, [{ child: asChild(process), signal: "SIGTERM" }]);
  assertState(controller.state(), "stopping");
  let resolved = false;
  void toggled.settled.then(() => {
    resolved = true;
  });
  await Promise.resolve();
  assert.equal(resolved, false);

  process.exit(0);
  await toggled.settled;
  assert.equal(resolved, true);
  assertState(controller.state(), "off");
});

test("toggle can start again after a stop or error and ignores the launch setting", async () => {
  const children = [child(), child(), child()];
  const calls: Array<{ command: string; args: string[] }> = [];
  let index = 0;
  const controller = createWatcherController({
    command: "/node",
    args: ["/bridge.ts", "watch", "--interval", "120", "--max-agents", "2"],
    directory: "/state",
    enabled: false,
    watcherRunning: () => false,
    spawn: (command, args) => {
      calls.push({ command, args });
      return asChild(children[index++]);
    },
  });

  controller.start();
  assert.equal(calls.length, 0);
  assert.equal(controller.toggle().result, "started");
  assertState(controller.state(), "on");
  const stopped = controller.toggle();
  assert.equal(stopped.result, "stopping");
  children[0].exit(0);
  await stopped.settled;

  assert.equal(controller.toggle().result, "started");
  assertState(controller.state(), "on");
  children[1].stderr.emit("data", "earlier watcher error\n");
  children[1].exit(1);
  assert.deepEqual(controller.state(), { status: "error", reason: "earlier watcher error" });

  assert.equal(controller.toggle().result, "started");
  assert.deepEqual(controller.state(), { status: "on" });
  assert.deepEqual(
    calls,
    Array.from({ length: 3 }, () => ({
      command: "/node",
      args: ["/bridge.ts", "watch", "--interval", "120", "--max-agents", "2"],
    })),
  );
});

test("toggle leaves a foreign live watcher alone and reports elsewhere", () => {
  let live = true;
  let spawns = 0;
  let kills = 0;
  const controller = createWatcherController({
    command: "node",
    args: [],
    directory: "/state",
    enabled: false,
    watcherRunning: () => live,
    spawn: () => {
      spawns += 1;
      return asChild(child());
    },
    kill: () => {
      kills += 1;
    },
  });

  const toggled = controller.toggle();
  assert.equal(toggled.result, "elsewhere");
  assertState(controller.state(), "on");
  assert.equal(spawns, 0);
  assert.equal(kills, 0);
  live = false;
  assertState(controller.state(), "off");
});

test("toggle while stopping shares the stop promise without another kill or spawn", () => {
  const process = child();
  let spawns = 0;
  let kills = 0;
  const controller = createWatcherController({
    command: "node",
    args: [],
    directory: "/state",
    watcherRunning: () => false,
    spawn: () => {
      spawns += 1;
      return asChild(process);
    },
    kill: () => {
      kills += 1;
    },
  });
  controller.start();

  const first = controller.toggle();
  const second = controller.toggle();
  assert.equal(first.result, "stopping");
  assert.equal(second.result, "stopping");
  assert.strictEqual(second.settled, first.settled);
  assert.equal(kills, 1);
  assert.equal(spawns, 1);
  process.exit(0);
});

test("late events from an earlier child do not change the new child's state", () => {
  const children = [child(), child()];
  let index = 0;
  const controller = createWatcherController({
    command: "node",
    args: [],
    directory: "/state",
    watcherRunning: () => false,
    spawn: () => asChild(children[index++]),
  });

  controller.start();
  children[0].stderr.emit("data", "first watcher failed\n");
  children[0].exit(1);
  assert.equal(controller.toggle().result, "started");

  children[0].stderr.emit("data", "late earlier error\n");
  children[0].emit("error", new Error("late earlier process error"));
  children[0].emit("exit", 1, null);
  assert.deepEqual(controller.state(), { status: "on" });
});

test("stop after a toggle start sends SIGTERM to the new child and waits for exit", async () => {
  const process = child();
  let killed: WatcherChild | undefined;
  const controller = createWatcherController({
    command: "node",
    args: [],
    directory: "/state",
    enabled: false,
    watcherRunning: () => false,
    spawn: () => asChild(process),
    kill: (watcher) => {
      killed = watcher;
    },
  });

  controller.toggle();
  const stopped = controller.stop();
  assert.strictEqual(killed, asChild(process));
  assertState(controller.state(), "stopping");
  process.exit(0);
  await stopped;
  assertState(controller.state(), "off");
});

test("the viewer reads the watcher's failures only while the lock names a live watcher, and writes nothing", () => {
  const directory = mkdtempSync(join(tmpdir(), "bridge-viewer-failures-"));
  try {
    const live = (processId: number) => processId === 4242;
    assert.deepEqual(liveWatcherFailures(directory, live), emptyWatcherState());
    const state: WatcherFailures = {
      updatedAt: "2026-11-17T10:00:00.000Z",
      hosts: {},
      changes: {
        "NBR-0006": {
          class: "retry",
          reason: "push failed",
          since: "2026-11-17T10:00:00.000Z",
          attempts: 1,
          nextTry: "2026-11-17T10:05:00.000Z",
        },
      },
      needsOwner: {},
    };
    writeWatcherState(directory, state);
    // Without a lock, a stale file shows nothing.
    assert.deepEqual(liveWatcherFailures(directory, live), emptyWatcherState());
    writeFileSync(join(directory, "watch.lock"), "4242\n");
    assert.deepEqual(liveWatcherFailures(directory, live), state);
    // A dead watcher's lock shows nothing.
    assert.deepEqual(
      liveWatcherFailures(directory, () => false),
      emptyWatcherState(),
    );
    writeFileSync(watcherStatePath(directory), "{corrupt");
    assert.deepEqual(liveWatcherFailures(directory, live), emptyWatcherState());
    rmSync(watcherStatePath(directory));
    mkdirSync(watcherStatePath(directory));
    assert.deepEqual(liveWatcherFailures(directory, live), emptyWatcherState());
    assert.deepEqual(readdirSync(directory).sort(), ["watch.lock", "watcher-state.json"]);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
