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
  pid?: number;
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
  lastLogLine?: (directory: string, date: Date, processId: number) => string | undefined;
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

const WATCHER_START_LINE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?Z\s+\S+\s+started(?: once)?\b.*\bprocess ID (\d+)\b/;
const WATCHER_ERROR_LINE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?Z\s+(\S+)\s+(error:\s+.+)$/;

function readLogLines(directory: string, date: Date): string[] {
  try {
    return readFileSync(join(directory, logFileName(date)), "utf8").split(/\r?\n/);
  } catch {
    return [];
  }
}

function lastStartLine(lines: string[], processId: number): number {
  for (let index = lines.length - 1; index >= 0; index -= 1) {
    if (WATCHER_START_LINE.exec(lines[index])?.[1] === String(processId)) return index;
  }
  return -1;
}

function errorAfterStart(lines: string[], start: number): string | undefined {
  let reason: string | undefined;
  for (let index = start + 1; index < lines.length; index += 1) {
    if (WATCHER_START_LINE.test(lines[index])) break;
    const match = WATCHER_ERROR_LINE.exec(lines[index]);
    if (match) reason = `${match[1]} ${match[2]}`;
  }
  return reason;
}

function readOwnErrorLine(directory: string, date: Date, processId: number): string | undefined {
  const today = readLogLines(directory, date);
  const todayStart = lastStartLine(today, processId);
  if (todayStart >= 0) return errorAfterStart(today, todayStart);

  const previousDate = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate() - 1));
  const previous = readLogLines(directory, previousDate);
  const previousStart = lastStartLine(previous, processId);
  if (previousStart < 0) return undefined;
  return errorAfterStart([...previous.slice(previousStart), ...today], 0);
}

function refusalNamesAnotherWatcher(text: string): boolean {
  return /another watcher (?:runs on this machine|took the lock)/i.test(text);
}

export function createWatcherController(options: WatcherControllerOptions): WatcherController {
  const enabled = options.enabled ?? true;
  const isAlive = options.isAlive ?? processIsAlive;
  const hasLiveWatcher = options.watcherRunning ?? lockHasLiveWatcher;
  const now = options.now ?? (() => new Date());
  const readOwnError = options.lastLogLine ?? readOwnErrorLine;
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
  const errorReason = (code: number | null, signal: NodeJS.Signals | null, processId?: number): string =>
    errorOutput.trim() ||
    (processId === undefined ? undefined : readOwnError(options.directory, now(), processId)) ||
    (signal ? `watcher exited with ${signal}` : `watcher exited with code ${code ?? "unknown"}`);

  const finish = (currentChild: WatcherChild, code: number | null, signal: NodeJS.Signals | null): void => {
    if (child !== currentChild || exited) return;
    exited = true;
    if (refusalNamesAnotherWatcher(errorOutput) && live()) {
      reused = true;
    } else if (stopping && code === 0) {
      exitState = { status: "off" };
    } else {
      exitState = { status: "error", reason: errorReason(code, signal, currentChild.pid) };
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
