import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import {
  delegationPausePath,
  emptyWatcherState,
  expiredLogFiles,
  legacyLogDate,
  listLogDays,
  logFileName,
  pauseDelegation,
  processIsAlive,
  readDelegationPause,
  readWatcherState,
  resumeDelegation,
  stateDirectory,
  watcherLockOwner,
  watcherLockPath,
  watcherRunning,
  watcherStatePath,
  writeWatcherState,
  type WatcherState,
} from "../../src/shared/watcher-files.ts";

async function withDirectory(run: (directory: string) => Promise<void>): Promise<void> {
  const root = await mkdtemp(join(tmpdir(), "bridge-watcher-files-"));
  try {
    await run(root);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

test("stateDirectory uses XDG_STATE_HOME or the home state folder", () => {
  assert.equal(stateDirectory({ XDG_STATE_HOME: "/state" }, "/home/user"), "/state/nautilus-bridge");
  assert.equal(stateDirectory({ XDG_STATE_HOME: "  " }, "/home/user"), "/home/user/.local/state/nautilus-bridge");
});

test("delegation pause state is missing by default, can be paused once, and can be resumed", async () => {
  await withDirectory(async (directory) => {
    await mkdir(directory, { recursive: true });
    const path = delegationPausePath(directory);
    assert.deepEqual(readDelegationPause(directory), { paused: false });
    assert.equal(pauseDelegation(directory, new Date("2026-11-17T10:05:00.000Z")), true);
    assert.deepEqual(readDelegationPause(directory), { paused: true, since: "2026-11-17T10:05:00.000Z" });
    assert.equal(readFileSync(path, "utf8"), "2026-11-17T10:05:00.000Z\n");
    assert.equal(pauseDelegation(directory, new Date("2026-11-18T10:05:00.000Z")), false);
    assert.equal(readFileSync(path, "utf8"), "2026-11-17T10:05:00.000Z\n");
    assert.equal(resumeDelegation(directory), true);
    assert.deepEqual(readDelegationPause(directory), { paused: false });
    assert.equal(resumeDelegation(directory), false);
    assert.deepEqual(readdirSync(directory), []);
  });
});

test("an unreadable or invalid delegation pause state fails closed with a warning", async () => {
  await withDirectory(async (directory) => {
    await mkdir(directory, { recursive: true });
    const path = delegationPausePath(directory);
    await mkdir(path);
    const unreadable = readDelegationPause(directory);
    assert.equal(unreadable.paused, true);
    assert.ok("warning" in unreadable);
    assert.match(unreadable.warning, /cannot read delegation pause state/);
    await rm(path, { recursive: true });
    for (const value of ["", "not a time", "2026-02-30T10:05:00.000Z", " 2026-11-17T10:05:00.000Z"]) {
      await writeFile(path, value);
      const state = readDelegationPause(directory);
      assert.equal(state.paused, true, value);
      assert.ok("warning" in state, value);
      assert.match(state.warning, /valid ISO time/, value);
    }
  });
});

test("watcherRunning checks the process ID in the machine lock", async () => {
  await withDirectory(async (directory) => {
    await mkdir(directory, { recursive: true });
    const path = watcherLockPath(directory);
    await writeFile(path, "4242\n");
    assert.equal(watcherRunning(directory, (processId) => processId === 4242), true);
    assert.equal(watcherRunning(directory, (processId) => processId !== 4242), false);
    await writeFile(path, "\n");
    assert.equal(watcherRunning(directory, () => assert.fail("empty lock has no process ID")), false);
    await rm(path);
    assert.equal(watcherRunning(directory, () => assert.fail("missing lock has no process ID")), false);
  });
});

test("watcherLockOwner returns the live process ID in the lock, and no owner otherwise", async () => {
  await withDirectory(async (directory) => {
    await mkdir(directory, { recursive: true });
    const path = watcherLockPath(directory);
    await writeFile(path, "4242\n");
    assert.equal(watcherLockOwner(directory, (processId) => processId === 4242), 4242);
    assert.equal(watcherLockOwner(directory, () => false), undefined);
    await writeFile(path, "watcher\n");
    assert.equal(watcherLockOwner(directory, () => assert.fail("non-numeric lock has no process ID")), undefined);
    await writeFile(path, "");
    assert.equal(watcherLockOwner(directory, () => assert.fail("empty lock has no process ID")), undefined);
    await rm(path);
    assert.equal(watcherLockOwner(directory, () => assert.fail("missing lock has no process ID")), undefined);
  });
});

test("processIsAlive finds this process and not a process that has exited", () => {
  assert.equal(processIsAlive(process.pid), true);
  assert.equal(processIsAlive(2 ** 22 + 1), false);
});

test("logFileName uses the UTC date on both sides of midnight", () => {
  assert.equal(logFileName(new Date("2026-11-17T23:59:59Z")), "watch-2026-11-17.log");
  assert.equal(logFileName(new Date("2026-11-18T00:00:00Z")), "watch-2026-11-18.log");
});

test("listLogDays returns sorted valid daily logs and ignores other files", async () => {
  await withDirectory(async (directory) => {
    assert.deepEqual(listLogDays(join(directory, "missing")), []);
    await writeFile(join(directory, "watch-2026-11-24.log"), "");
    await writeFile(join(directory, "watch-2026-11-18.log"), "");
    await writeFile(join(directory, "watch-2026-11-20.log"), "");
    await writeFile(join(directory, "watch-2026-02-30.log"), "");
    await writeFile(join(directory, "watch-2026-1-1.log"), "");
    await writeFile(join(directory, "watch.log"), "");
    await writeFile(join(directory, "notes.log"), "");
    assert.deepEqual(listLogDays(directory), ["2026-11-18", "2026-11-20", "2026-11-24"]);
  });
});

test("expiredLogFiles keeps 14 UTC days and ignores other names", () => {
  const today = new Date("2026-11-20T12:00:00Z");
  const files = Array.from({ length: 20 }, (_, index) => {
    const date = new Date(Date.UTC(2026, 10, 20 - index)).toISOString().slice(0, 10);
    return `watch-${date}.log`;
  });
  const names = [
    ...files,
    "watch.log",
    "watch.lock",
    "watch-2026-1-1.log",
    "watch-2026-02-30.log",
    "notes.log",
  ];
  assert.deepEqual(expiredLogFiles(names, today), files.slice(14));
});

test("legacyLogDate uses the last timestamped line or the modification date", () => {
  const modified = new Date("2026-11-21T02:00:00Z");
  assert.equal(legacyLogDate([
    "2026-11-10T23:59:59Z watch started",
    "plain warning without a timestamp",
    "2026-11-11T00:00:00.123Z NBR-0001 update",
    "trailing text",
  ].join("\n"), modified), "2026-11-11");
  assert.equal(legacyLogDate("", modified), "2026-11-21");
  assert.equal(legacyLogDate("2026-02-30T12:00:00Z invalid date", modified), "2026-11-21");
});

const STATE: WatcherState = {
  updatedAt: "2026-11-17T10:05:00.000Z",
  watcher: {
    class: "retry", reason: "Logbook list failed: broken", since: "2026-11-17T10:00:00.000Z",
    attempts: 2, nextTry: "2026-11-17T10:15:00.000Z",
  },
  hosts: {
    "github.com": {
      class: "retry", reason: "gh pr list failed: HTTP 502", since: "2026-11-17T09:55:00.000Z",
      attempts: 1, nextTry: "2026-11-17T10:10:00.000Z",
    },
  },
  changes: {
    "NBR-0006": {
      class: "retry", reason: "Logbook record failed: push failed", since: "2026-11-17T10:05:00.000Z",
      attempts: 1, nextTry: "2026-11-17T10:10:00.000Z",
    },
  },
  needsOwner: { "NBR-0007": { reason: "Could not create the Herdr worktree", since: "2026-11-17T10:05:00.000Z" } },
};

test("the watcher state round-trips through its file and leaves no temporary file", async () => {
  await withDirectory(async (directory) => {
    writeWatcherState(directory, STATE);
    assert.equal(watcherStatePath(directory), join(directory, "watcher-state.json"));
    assert.deepEqual(readWatcherState(directory), STATE);
    assert.deepEqual(readdirSync(directory), ["watcher-state.json"]);
    const { watcher: _watcher, ...withoutWatcher } = STATE;
    writeWatcherState(directory, withoutWatcher);
    assert.deepEqual(readWatcherState(directory), withoutWatcher);
  });
});

test("a missing watcher state file means no failures", async () => {
  await withDirectory(async (directory) => {
    assert.equal(existsSync(watcherStatePath(directory)), false);
    assert.deepEqual(readWatcherState(directory), emptyWatcherState());
    assert.deepEqual(readWatcherState(join(directory, "missing")), emptyWatcherState());
  });
});

test("a corrupt or invalid watcher state file means no failures", async () => {
  await withDirectory(async (directory) => {
    const path = watcherStatePath(directory);
    const invalid = [
      "{not json",
      "[]",
      JSON.stringify({ ...STATE, updatedAt: "yesterday" }),
      JSON.stringify({ ...STATE, hosts: [] }),
      JSON.stringify({ ...STATE, changes: { "NBR-0006": { ...STATE.changes["NBR-0006"], attempts: 0 } } }),
      JSON.stringify({ ...STATE, watcher: { ...STATE.watcher, class: "stop" } }),
      JSON.stringify({ ...STATE, needsOwner: { "NBR-0007": { reason: 7 } } }),
    ];
    for (const text of invalid) {
      await writeFile(path, text);
      assert.deepEqual(readWatcherState(directory), emptyWatcherState(), text);
    }
    await rm(path);
    await mkdir(path);
    assert.deepEqual(readWatcherState(directory), emptyWatcherState());
  });
});
