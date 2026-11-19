import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import test from "node:test";
import { createWatcherController, type WatcherChild, type WatcherState } from "../../../src/stations/viewer/watcher.ts";

class FakeChild extends EventEmitter {
  readonly stderr = new EventEmitter();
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
    args: ["--loader", "tsx", "/bridge.ts", "watch", "--interval", "120", "--max-agents", "2"],
    directory: "/state",
    watcherRunning: () => false,
    spawn: (command, args, options) => {
      calls.push({ command, args, options });
      return asChild(process);
    },
  });

  controller.start();
  controller.start();

  assert.deepEqual(calls, [{
    command: "/node",
    args: ["--loader", "tsx", "/bridge.ts", "watch", "--interval", "120", "--max-agents", "2"],
    options: spawnOptions,
  }]);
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
    spawn: () => { spawns += 1; return asChild(child()); },
    kill: () => { kills += 1; },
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
    spawn: () => { spawns += 1; return asChild(process); },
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

test("uses the last log line when a child exits without error output", () => {
  const process = child();
  const controller = createWatcherController({
    command: "node",
    args: [],
    directory: "/state",
    watcherRunning: () => false,
    spawn: () => asChild(process),
    lastLogLine: () => "2026-11-17T10:05:00Z watch stopped on an error",
  });

  controller.start();
  process.exit(0);

  assert.deepEqual(controller.state(), {
    status: "error",
    reason: "2026-11-17T10:05:00Z watch stopped on an error",
  });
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
    kill: () => { kills += 1; },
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
  void first.then(() => { resolved = true; });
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
    kill: () => { kills += 1; },
  });

  await controller.stop();

  assert.equal(kills, 0);
});
