import { spawn as nodeSpawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  emptyWatcherState,
  logFileName,
  readWatcherState,
  watcherRunning as lockHasLiveWatcher,
  type WatcherState as WatcherFailures,
} from "../../shared/watcher-files.ts";

export type WatcherChild = {
  stderr: { on(event: "data", listener: (chunk: Buffer | string) => void): unknown } | null;
  once(event: "exit", listener: (code: number | null, signal: NodeJS.Signals | null) => void): unknown;
  once(event: "error", listener: (error: Error) => void): unknown;
  kill(signal: "SIGTERM"): boolean;
};

export type WatcherSpawnOptions = {
  stdio: ["ignore", "ignore", "pipe"];
  detached: true;
};

export type WatcherState =
  | { status: "on"; reason?: string }
  | { status: "off" | "stopping" }
  | { status: "error"; reason: string };

export type WatcherToggle = {
  result: "started" | "stopping" | "elsewhere";
  settled: Promise<void>;
};

export type WatcherController = {
  start(): void;
  toggle(): WatcherToggle;
  state(): WatcherState;
  stop(): Promise<void>;
};

export type WatcherControllerOptions = {
  command: string;
  args: string[];
  directory: string;
  enabled?: boolean;
  spawn?: (command: string, args: string[], options: WatcherSpawnOptions) => WatcherChild;
  watcherRunning?: (directory: string, isAlive: (processId: number) => boolean) => boolean;
  isAlive?: (processId: number) => boolean;
  kill?: (child: WatcherChild, signal: "SIGTERM") => void;
  now?: () => Date;
  lastLogLine?: (directory: string, date: Date) => string | undefined;
};

const MAX_ERROR_OUTPUT = 64 * 1024;

function defaultSpawn(command: string, args: string[], options: WatcherSpawnOptions): WatcherChild {
  return nodeSpawn(command, args, options) as WatcherChild;
}

function processIsAlive(processId: number): boolean {
  try {
    process.kill(processId, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

// The failures of the watcher on this machine, read from its state file only
// while the lock names a live watcher; a stale file of a watcher that was
// killed shows nothing. The viewer only reads the file.
export function liveWatcherFailures(
  directory: string,
  isAlive: (processId: number) => boolean = processIsAlive,
): WatcherFailures {
  try {
    return lockHasLiveWatcher(directory, isAlive) ? readWatcherState(directory) : emptyWatcherState();
  } catch {
    return emptyWatcherState();
  }
}

function readLastLogLine(directory: string, date: Date): string | undefined {
  try {
    return readFileSync(join(directory, logFileName(date)), "utf8").trimEnd().split(/\r?\n/).at(-1) || undefined;
  } catch {
    return undefined;
  }
}

function refusalNamesAnotherWatcher(text: string): boolean {
  return /another watcher (?:runs on this machine|took the lock)/i.test(text);
}

export function createWatcherController(options: WatcherControllerOptions): WatcherController {
  const enabled = options.enabled ?? true;
  const isAlive = options.isAlive ?? processIsAlive;
  const hasLiveWatcher = options.watcherRunning ?? lockHasLiveWatcher;
  const now = options.now ?? (() => new Date());
  const readLastLine = options.lastLogLine ?? readLastLogLine;
  const spawn = options.spawn ?? defaultSpawn;
  const kill = options.kill ?? ((child, signal) => { child.kill(signal); });
  let started = false;
  let reused = false;
  let child: WatcherChild | undefined;
  let exited = false;
  let stopping = false;
  let errorOutput = "";
  let exitState: WatcherState | undefined;
  let stopPromise: Promise<void> | undefined;
  let resolveStop: (() => void) | undefined;

  const live = (): boolean => hasLiveWatcher(options.directory, isAlive);
  const errorReason = (): string => errorOutput.trim() ||
    readLastLine(options.directory, now()) || "watcher exited without a log message";

  const finish = (currentChild: WatcherChild, code: number | null, signal: NodeJS.Signals | null): void => {
    if (child !== currentChild || exited) return;
    exited = true;
    if (refusalNamesAnotherWatcher(errorOutput) && live()) {
      reused = true;
    } else if (stopping && code === 0) {
      exitState = { status: "off" };
    } else {
      exitState = { status: "error", reason: errorReason() || `watcher exited with ${signal ?? `code ${code}`}` };
    }
    resolveStop?.();
    resolveStop = undefined;
  };

  const launch = (): boolean => {
    if (live()) {
      reused = true;
      return false;
    }
    reused = false;
    child = undefined;
    exited = false;
    stopping = false;
    errorOutput = "";
    exitState = undefined;
    stopPromise = undefined;
    resolveStop = undefined;
    let nextChild: WatcherChild;
    try {
      nextChild = spawn(options.command, options.args, {
        stdio: ["ignore", "ignore", "pipe"],
        detached: true,
      });
    } catch (error) {
      exited = true;
      exitState = { status: "error", reason: error instanceof Error ? error.message : String(error) };
      return false;
    }
    child = nextChild;
    nextChild.stderr?.on("data", (chunk) => {
      if (child !== nextChild) return;
      errorOutput = `${errorOutput}${String(chunk)}`.slice(-MAX_ERROR_OUTPUT);
    });
    nextChild.once("exit", (code, signal) => finish(nextChild, code, signal));
    nextChild.once("error", (error) => {
      if (child !== nextChild) return;
      errorOutput = `${errorOutput}${error.message}`.slice(-MAX_ERROR_OUTPUT);
      finish(nextChild, null, null);
    });
    return true;
  };

  const stop = (): Promise<void> => {
    if (stopPromise) return stopPromise;
    if (!child || exited || reused) return Promise.resolve();
    const currentChild = child;
    stopping = true;
    stopPromise = new Promise<void>((resolve) => {
      resolveStop = resolve;
    });
    try {
      kill(currentChild, "SIGTERM");
    } catch (error) {
      errorOutput = `${errorOutput}${error instanceof Error ? error.message : String(error)}`.slice(-MAX_ERROR_OUTPUT);
    }
    return stopPromise;
  };

  return {
    start() {
      if (started || !enabled) return;
      started = true;
      launch();
    },
    toggle() {
      if (stopping && !exited) {
        return { result: "stopping", settled: stopPromise ?? Promise.resolve() };
      }
      if (child && !exited && !reused) {
        return { result: "stopping", settled: stop() };
      }
      if (live()) {
        reused = true;
        return { result: "elsewhere", settled: Promise.resolve() };
      }
      launch();
      return { result: reused ? "elsewhere" : "started", settled: Promise.resolve() };
    },
    state() {
      if (stopping && !exited) return { status: "stopping" };
      if (reused) return { status: live() ? "on" : "off" };
      if (child && !exited) return { status: "on" };
      if (exitState?.status === "error" && live()) return { status: "on", reason: exitState.reason };
      if (exitState) return exitState;
      return { status: live() ? "on" : "off" };
    },
    stop,
  };
}
