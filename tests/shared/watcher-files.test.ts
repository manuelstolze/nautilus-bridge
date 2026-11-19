import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { expiredLogFiles, legacyLogDate, logFileName, stateDirectory, watcherLockPath, watcherRunning } from "../../src/shared/watcher-files.ts";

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

test("logFileName uses the UTC date on both sides of midnight", () => {
  assert.equal(logFileName(new Date("2026-11-17T23:59:59Z")), "watch-2026-11-17.log");
  assert.equal(logFileName(new Date("2026-11-18T00:00:00Z")), "watch-2026-11-18.log");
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
