import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { errorMessage } from "./watch-support.ts";

// The watcher's lock: one watcher per machine.

export type Lock = { path: string; processId: number; takenOver?: number | undefined };
// `owner` is set only when a live watcher holds the lock.
export type LockRefusal = { refused: string; code: "refused" | "external"; owner?: number };

function readLock(path: string): string {
  return readFileSync(path, "utf8").trim();
}

// Takes the lock with an exclusive create. A lock whose process is gone is
// replaced; a lock of a live process refuses. When two watchers replace the
// same stale lock at once, the one that finds the lock changed before it
// removes it, or not its own after writing it, refuses.
export function takeLock(path: string, processId: number, isAlive: (processId: number) => boolean): Lock | LockRefusal {
  let takenOver: number | undefined;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      writeFileSync(path, `${processId}\n`, { flag: "wx" });
      if (readLock(path) !== String(processId))
        return { refused: `another watcher took the lock ${path} at the same time`, code: "refused" };
      return { path, processId, takenOver };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST")
        return { refused: `cannot take the lock ${path}: ${errorMessage(error)}`, code: "external" };
    }
    let owner: number | undefined;
    let text: string;
    try {
      text = readLock(path);
      owner = /^\d+$/.test(text) ? Number(text) : undefined;
    } catch (error) {
      return { refused: `cannot read the lock ${path}: ${errorMessage(error)}`, code: "external" };
    }
    if (owner !== undefined && owner !== processId && isAlive(owner)) {
      return {
        refused: `another watcher runs on this machine with process ID ${owner} (lock ${path})`,
        code: "refused",
        owner,
      };
    }
    takenOver = owner ?? 0;
    try {
      if (readLock(path) !== text)
        return { refused: `another watcher took the lock ${path} at the same time`, code: "refused" };
      rmSync(path, { force: true });
    } catch (error) {
      return { refused: `cannot replace the lock ${path}: ${errorMessage(error)}`, code: "external" };
    }
  }
  return { refused: `cannot take the lock ${path}`, code: "external" };
}

export function releaseLock(lock: Lock): void {
  try {
    if (readFileSync(lock.path, "utf8").trim() === String(lock.processId)) rmSync(lock.path, { force: true });
  } catch {
    // The lock is already gone.
  }
}
