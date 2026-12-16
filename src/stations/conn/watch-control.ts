import { mkdirSync } from "node:fs";
import type { ErrorCode } from "../../shared/errors.ts";
import {
  delegationPausePath,
  pauseDelegation,
  processIsAlive,
  readDelegationPause,
  readWatcherState,
  resumeDelegation,
  stateDirectory,
  watcherLockOwner,
  watcherStatePath,
} from "../../shared/watcher-files.ts";
import { appendToDailyLog } from "../../shared/daily-log.ts";
import { readSettings } from "../../shared/settings.ts";
import { toRecord, watchEvent, WATCHER_LOG, type WatchEvent } from "../../shared/watch-events.ts";
import type { WatchDependencies } from "./watch.ts";
import { defaultSleep, errorMessage } from "./watch-support.ts";
import type { WatchToggle } from "./watch-arguments.ts";

// Runs --pause, --resume, --status, or --stop, which need no lock, Herdr,
// Logbook, Charts, gh, or glab.
export function signalWatcher(
  signal: NodeJS.Signals,
  directory: string,
  isAlive: (processId: number) => boolean = processIsAlive,
  kill: (processId: number, signal: NodeJS.Signals) => void = (processId, name) => void process.kill(processId, name),
): boolean {
  const owner = watcherLockOwner(directory, isAlive);
  if (owner === undefined) return false;
  try {
    kill(owner, signal);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ESRCH") return false;
    throw error;
  }
  return true;
}

export async function runToggle(
  parsed: WatchToggle,
  dependencies: WatchDependencies,
  stdout: (text: string) => void,
  stderr: (text: string) => void,
  refuse: (code: ErrorCode, message: string, details?: object) => number,
): Promise<number> {
  const directory = dependencies.stateDirectory ?? stateDirectory(dependencies.environment, dependencies.homeDirectory);
  if (parsed.toggle === "status") return reportStatus(directory, parsed.json, dependencies, stdout, stderr);
  if (parsed.toggle === "stop") return await stopWatcher(directory, dependencies, stdout, stderr, refuse);
  if (parsed.toggle === "poll-now") return requestPoll(directory, dependencies, stdout, stderr, refuse);
  const date = (dependencies.now ?? (() => new Date()))();
  let before: ReturnType<typeof readDelegationPause>;
  let changed: boolean;
  try {
    mkdirSync(directory, { recursive: true });
    before = readDelegationPause(directory);
    changed = parsed.toggle === "pause" ? pauseDelegation(directory, date) : resumeDelegation(directory);
  } catch (error) {
    const path = delegationPausePath(directory);
    return refuse("external", `cannot update delegation pause state ${path}: ${errorMessage(error)}`);
  }

  if (changed) {
    const paused = parsed.toggle === "pause";
    appendSideEvent(directory, paused ? watchEvent.delegationPaused() : watchEvent.delegationResumed(), date, stderr);
    stdout(`delegation ${paused ? "paused" : "resumed"}\n`);
    return 0;
  }

  if (parsed.toggle === "pause" && before.paused && "since" in before) {
    stdout(`delegation already paused since ${clockTime(before.since)}\n`);
  } else {
    stdout(parsed.toggle === "pause" ? "delegation already paused\n" : "delegation is not paused\n");
  }
  return 0;
}

// Prints this machine's watcher and delegation state. An unreadable or
// invalid pause file counts as paused, as it does for the watcher, and its
// reason is a warning.
function reportStatus(
  directory: string,
  json: boolean,
  dependencies: WatchDependencies,
  stdout: (text: string) => void,
  stderr: (text: string) => void,
): number {
  const owner = watcherLockOwner(directory, dependencies.isAlive ?? processIsAlive);
  const running = owner !== undefined;
  const pause = readDelegationPause(directory);
  const since = pause.paused && "since" in pause ? pause.since : null;
  const settings = readSettings(dependencies.environment, dependencies.homeDirectory).settings;
  const warnings = pause.paused && "warning" in pause ? [pause.warning] : [];
  let agentsHeld: number | null = null;
  let reviewsRunning: number | null = null;
  if (running) {
    try {
      const state = readWatcherState(directory);
      agentsHeld = state.agents_held ?? null;
      reviewsRunning = state.reviews_running ?? null;
    } catch (error) {
      warnings.push(`cannot read watcher state ${watcherStatePath(directory)}: ${errorMessage(error)}`);
    }
  }
  if (json) {
    stdout(
      `${JSON.stringify({
        watcher_running: running,
        delegation_paused: pause.paused,
        delegation_paused_since: since,
        agents_held: agentsHeld,
        max_agents: settings.maxAgents,
        reviews_running: reviewsRunning,
        max_reviews: settings.maxReviews,
        interval: settings.interval,
        delegate_untargeted: settings.delegateUntargeted,
        warnings,
      })}\n`,
    );
    return 0;
  }
  for (const warning of warnings) stderr(`bridge watch: warning: ${warning}\n`);
  const delegation = !pause.paused
    ? "delegation on"
    : since
      ? `delegation paused since ${clockTime(since)}`
      : "delegation paused";
  const slots = running
    ? `agents ${agentsHeld ?? "?"}/${settings.maxAgents}, reviews ${reviewsRunning ?? "?"}/${settings.maxReviews}\n`
    : "";
  const untargeted = `delegate untargeted ${settings.delegateUntargeted ? "on" : "off"}`;
  stdout(`watcher ${running ? "on" : "off"}\n${delegation}\n${untargeted}\n${slots}`);
  return 0;
}

const STOP_TIMEOUT_MS = 10_000;
const STOP_POLL_MS = 200;

// Stops the watcher that holds this machine's live lock, wherever it was
// started (ADR 0034): logs the request, sends SIGTERM once, and waits until
// the process is gone or the time limit has passed.
async function stopWatcher(
  directory: string,
  dependencies: WatchDependencies,
  stdout: (text: string) => void,
  stderr: (text: string) => void,
  refuse: (code: ErrorCode, message: string, details?: object) => number,
): Promise<number> {
  const isAlive = dependencies.isAlive ?? processIsAlive;
  const owner = watcherLockOwner(directory, isAlive);
  if (owner === undefined) {
    stdout("no watcher running\n");
    return 0;
  }
  const now = dependencies.now ?? (() => new Date());
  const sleep = dependencies.sleep ?? defaultSleep;
  const kill =
    dependencies.kill ?? ((processId: number, signal: NodeJS.Signals) => void process.kill(processId, signal));
  appendSideEvent(directory, watchEvent.stopRequested(owner), now(), stderr);
  try {
    kill(owner, "SIGTERM");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ESRCH") {
      return refuse("external", `cannot stop the watcher with process ID ${owner}: ${errorMessage(error)}`, {
        process_id: owner,
      });
    }
  }
  const started = now().getTime();
  const never = new AbortController().signal;
  while (isAlive(owner)) {
    if (now().getTime() - started >= STOP_TIMEOUT_MS) {
      return refuse(
        "external",
        `the watcher with process ID ${owner} still runs ${STOP_TIMEOUT_MS / 1000} seconds after SIGTERM`,
        { process_id: owner },
      );
    }
    await sleep(STOP_POLL_MS, never);
  }
  stdout("watcher stopped\n");
  return 0;
}

function requestPoll(
  directory: string,
  dependencies: WatchDependencies,
  stdout: (text: string) => void,
  stderr: (text: string) => void,
  refuse: (code: ErrorCode, message: string, details?: object) => number,
): number {
  const isAlive = dependencies.isAlive ?? processIsAlive;
  let owner: number | undefined;
  try {
    owner = watcherLockOwner(directory, isAlive);
  } catch (error) {
    return refuse("external", `cannot read the watcher lock: ${errorMessage(error)}`);
  }
  if (owner === undefined) {
    stdout("no watcher running\n");
    return 0;
  }
  const kill =
    dependencies.kill ?? ((processId: number, signal: NodeJS.Signals) => void process.kill(processId, signal));
  try {
    kill(owner, "SIGUSR1");
  } catch (error) {
    return refuse(
      "external",
      `cannot request a poll from the watcher with process ID ${owner}: ${errorMessage(error)}`,
      {
        process_id: owner,
      },
    );
  }
  appendSideEvent(directory, watchEvent.pollRequested(owner), (dependencies.now ?? (() => new Date()))(), stderr);
  stdout("poll requested\n");
  return 0;
}

// The local hour and minute of an ISO time, as HH:MM.
function clockTime(iso: string): string {
  const time = new Date(iso);
  return `${String(time.getHours()).padStart(2, "0")}:${String(time.getMinutes()).padStart(2, "0")}`;
}

// Appends the event of --pause, --resume, or --stop, which run beside the
// watcher: a failed append only warns (ADR 0037).
function appendSideEvent(directory: string, event: WatchEvent, date: Date, stderr: (text: string) => void): void {
  const warning = appendToDailyLog(directory, WATCHER_LOG, toRecord(event, date));
  if (warning !== undefined) stderr(`bridge watch: warning: ${warning}\n`);
}
