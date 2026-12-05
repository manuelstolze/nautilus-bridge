import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ChartCommandError } from "../../shared/charts.ts";
import { bridgeError, errorExitCode } from "../../shared/errors.ts";
import type { BridgeError, ErrorCode } from "../../shared/errors.ts";
import { classifyFailure, type FailureClass } from "../../shared/failure-class.ts";
import { createLogbook, type Change, type ChangeSummary, type Logbook } from "../../shared/logbook.ts";
import { machineName } from "../../shared/machine.ts";
import { discoverModules, moduleTransport } from "../../shared/modules.ts";
import {
  bridgeVersion as readBridgeVersion,
  checkModuleVersion,
  logbookVersionMessage,
  MODULE_VERSION_RANGES,
  parseVersion,
  type BridgeVersion,
} from "../../shared/versions.ts";
import { hostTool, remoteLocation, type HostTool } from "../../shared/remote.ts";
import {
  delegationPausePath,
  pauseDelegation,
  processIsAlive,
  readDelegationPause,
  readWatcherState,
  resumeDelegation,
  stateDirectory,
  watcherLockOwner,
  watcherLockPath,
  watcherStatePath,
  writeWatcherState,
  type NeedsOwner,
  type RetriedFailure,
  type WatcherState,
} from "../../shared/watcher-files.ts";
import type { Environment, ModuleLocation, Runner } from "../../shared/types.ts";
import { delegateQueued, readDelegateTemplate } from "../helm/helm.ts";
import { paneStateFor, readReviewTemplate, reviewForWatcher } from "../helm/review.ts";
import { BACKEND_NAMES, detectBackend, NOT_IN_HERDR_MESSAGE, type Backend } from "../helm/backend.ts";
import { hcVersionProblem } from "../helm/hc-agent-pane.ts";
import type { PaneState } from "../../shared/review-report.ts";
import { HOST_TIMEOUT_MS, RefreshError } from "../radio/refresh.ts";
import { createBackoff, type Backoff, type BackoffEntry, type BackoffKey } from "./backoff.ts";
import { cleanUp, findChangeWorktree, newPollCache, WatchStop } from "./cleanup.ts";
import { readDelegationUsage, type DelegationUsage } from "./usage.ts";
import { checkStaleClaims, delegateReady, type WatchDelegate } from "./queued.ts";
import { refreshChange, type RefreshResult } from "./refresh.ts";
import { reviewStep, type WatchReview } from "./reviews.ts";
import { printWatchLog, type WatchLogOptions } from "./watch-log.ts";
import { appendToDailyLog, DailyLogWriteError, openDailyLog, type DailyLog } from "../../shared/daily-log.ts";
import {
  toLine,
  toRecord,
  watchEvent,
  WATCHER_LOG,
  WATCHER_SUBJECT,
  type Subject,
  type WatchEvent,
} from "../../shared/watch-events.ts";

export type WatchDependencies = {
  runner: Runner;
  environment: Environment;
  homeDirectory: string;
  logbook?: Logbook | undefined;
  now?: () => Date;
  // Waits the interval, or less when the signal aborts.
  sleep?: (milliseconds: number, signal: AbortSignal) => Promise<void>;
  // Calls the handler on SIGINT or SIGTERM, and returns a function that stops listening.
  onSignal?: (handler: (signal: string) => void) => () => void;
  stateDirectory?: string;
  processId?: number;
  isAlive?: (processId: number) => boolean;
  // Sends a signal to a process, as process.kill does; used by --stop.
  kill?: (processId: number, signal: NodeJS.Signals) => void;
  deleteFile?: (path: string) => void;
  stdout?: (text: string) => void;
  stderr?: (text: string) => void;
  // Reads both prompt templates once before the watcher takes its lock.
  readTemplates?: () => { delegate: string; review: string };
  // Reads the Bridge version at startup and before each poll.
  bridgeVersion?: () => BridgeVersion;
  // Reads harness token usage for a change that this machine marked done.
  readUsage?: (
    worktreePath: string,
    changeId: string,
    homeDirectory: string,
    harnessType: string,
  ) => Promise<DelegationUsage>;
  // The host name for the machine name; the system's by default.
  hostname?: () => string;
  // Delegates a claimed change as `bridge delegate` would; the helm's
  // delegateQueued by default.
  delegate?: WatchDelegate;
  // Starts a review of a held change as `bridge review` would; the helm's
  // reviewForWatcher by default.
  review?: WatchReview;
  // Reads the agent status of a review pane; the helm's reviewPaneState by
  // default.
  paneState?: (pane: string) => PaneState;
  // The temporary folder that holds the review reports; the system's by
  // default.
  temporaryDirectory?: string;
  renderError?: (error: BridgeError) => number;
};

const DEFAULT_INTERVAL_SECONDS = 300;
const MINIMUM_INTERVAL_SECONDS = 60;
const DEFAULT_MAX_AGENTS = 3;
const DEFAULT_MAX_REVIEWS = 1;
export const WATCH_OPTIONS = [
  "--interval",
  "--max-agents",
  "--max-reviews",
  "--backend",
  "--once",
  "--pause",
  "--resume",
  "--status",
  "--json",
  "--stop",
  "--log",
  "--date",
  "--follow",
  "--help",
  "-h",
] as const;
const WATCH = "watch";
const HOST_TOOLS: readonly HostTool[] = ["gh", "glab"];

// Why the backend cannot be used, or undefined when it answers.
function backendProblem(runner: Runner, backend: Backend): string | undefined {
  const probe =
    backend === "hc" ? runner.run("hc", ["server", "status", "--json"]) : runner.run("herdr", ["workspace", "list"]);
  if (probe.code !== 0)
    return `${backend} does not answer: ${(probe.stderr || probe.stdout).trim() || `exit code ${probe.code}`}`;
  return backend === "hc" ? hcVersionProblem(runner) : undefined;
}

function usage(): string {
  return [
    "Usage: bridge watch [--interval <seconds>] [--max-agents <n>] [--max-reviews <n>] [--backend <hc|herdr>]",
    "       bridge watch --once",
    "       bridge watch --pause | --resume | --stop",
    "       bridge watch --status [--json]",
    "       bridge watch --log [--date <YYYY-MM-DD> | --follow] [--json]",
    "",
    "Runs in the foreground, in a Herdr TUI pane or a herdr-core terminal, until it is",
    "interrupted. On every poll it",
    "refreshes approved changes claimed by this machine or with no claim, and marks a change",
    "done when its merge request is merged and its plan and task list are approved.",
    "On the machine that holds a done change's worktree, it removes the Herdr workspace or",
    "ends the hc terminals, and removes the worktree and the local branch, unless they hold",
    "uncommitted or unpushed work. A change is cleaned up on the backend that started it.",
    "On herdr-core it never runs herdr: it removes the worktree with Git, keeps the",
    "repository space, and makes sure herdr-app has that space before each delegation.",
    "It skips changes in repositories Charts does not list during cleanup and delegation.",
    "Both steps log the skip once; delegation does not claim the change.",
    "Then it claims ready queued changes for this machine and delegates them, oldest task",
    "list approval first, while the machine holds fewer changes than --max-agents.",
    "A delegation that fails after its claim keeps the claim and is not tried again.",
    "A temporary failure, such as a host outage or a failed Logbook write, is retried for",
    "its change or host with backoff, from one interval up to 15 minutes, while the other",
    "changes go on. A missing login and other errors the change owner must fix stop it.",
    "The machine name is NAUTILUS_MACHINE, else the lowercased host name.",
    "It needs the Logbook, herdr or hc, and at least one of gh and glab logged in; it skips changes",
    "on the host of a missing one. One watcher runs per machine.",
    "Each event is one line in the pane and one JSON record in a daily watch-YYYY-MM-DD.jsonl",
    "file under ${XDG_STATE_HOME:-~/.local/state}/nautilus-bridge/; it keeps 14 UTC days.",
    "",
    "With --once, it runs the refresh of one poll and stops, without delegation or",
    "stale-claim checks. It does not need herdr or hc to start. Outside both, it asks hc",
    "first and herdr only when hc does not answer. It cleans up only when it takes the",
    "lock and herdr or hc answers, and holds the lock only while it cleans up; next to a",
    "running watcher it refreshes and leaves the cleanup to that watcher. It does not",
    "retry: it finishes the other changes and exits with code 4 when any change failed.",
    "",
    "--status, --stop, --pause, and --resume need no Herdr, Logbook, Charts, gh, or glab.",
    "--status prints watcher on or off, then delegation on or paused. --stop sends SIGTERM",
    "to this machine's running watcher, wherever it was started, and waits up to 10",
    "seconds until it has exited; with no watcher running it succeeds.",
    "",
    "--log prints today's daily file as the lines the watcher prints, or with --json the",
    "stored JSON records unchanged. --date prints a kept earlier UTC day; --follow keeps",
    "printing new events, also past UTC midnight, until it is interrupted. A broken line",
    "prints as <unreadable line N>. It needs no lock, Herdr, Logbook, Charts, gh, or glab.",
    "",
    "Options:",
    `  --interval <seconds>  Time between polls (default: ${DEFAULT_INTERVAL_SECONDS}, minimum: ${MINIMUM_INTERVAL_SECONDS}).`,
    `  --max-agents <n>      Changes this machine may hold at once (default: ${DEFAULT_MAX_AGENTS}, minimum: 1).`,
    `  --max-reviews <n>     Watcher reviews running at once on this machine (default: ${DEFAULT_MAX_REVIEWS}, minimum: 1).`,
    "  --backend <hc|herdr>   Run the watcher with this backend.",
    "  --once                Run one poll without delegation, then stop.",
    "  --pause               Pause this machine's queued delegation.",
    "  --resume              Resume this machine's queued delegation.",
    "  --status              Show whether this machine's watcher runs and delegation is paused.",
    "  --json                With --status, print one JSON object; with --log, the stored records.",
    "  --stop                Stop this machine's running watcher and wait until it has exited.",
    "  --log                 Print today's watcher log.",
    "  --date <YYYY-MM-DD>   With --log, print this kept UTC day.",
    "  --follow              With --log, keep printing new events until interrupted.",
    "  -h, --help            Show this help.",
  ].join("\n");
}

type WatchArguments = {
  interval: number;
  maxAgents: number;
  maxReviews: number;
  once: boolean;
  backend?: Backend | undefined;
};
type WatchToggle = { toggle: "pause" | "resume" | "status" | "stop"; json: boolean };
const TOGGLES = { "--pause": "pause", "--resume": "resume", "--status": "status", "--stop": "stop" } as const;
const JSON_ONLY_WITH_STATUS = "--json can only be used with --status or --log";

function parseArguments(
  args: string[],
): WatchArguments | WatchToggle | { log: WatchLogOptions } | { help: true } | { error: string } {
  if (args.includes("--log")) return parseLogArguments(args);
  if (args.includes("--date") || args.includes("--follow"))
    return { error: "--date and --follow can only be used with --log" };
  const toggle = args.find((argument): argument is keyof typeof TOGGLES => Object.hasOwn(TOGGLES, argument));
  const json = args.includes("--json");
  if (toggle) {
    if (toggle === "--status" && json && args.length === 2) return { toggle: "status", json };
    if (toggle !== "--status" && json && args.length === 2) return { error: JSON_ONLY_WITH_STATUS };
    if (args.length !== 1) return { error: `${toggle} cannot be combined with any other option` };
    return { toggle: TOGGLES[toggle], json: false };
  }
  if (json) return { error: JSON_ONLY_WITH_STATUS };
  let interval = DEFAULT_INTERVAL_SECONDS;
  let maxAgents = DEFAULT_MAX_AGENTS;
  let maxReviews = DEFAULT_MAX_REVIEWS;
  let once = false;
  let backend: Backend | undefined;
  let polling = false;
  for (let index = 0; index < args.length; index += 1) {
    const argument = args[index];
    if (argument === "--help" || argument === "-h") return { help: true };
    if (argument.startsWith("-") && !WATCH_OPTIONS.includes(argument as (typeof WATCH_OPTIONS)[number])) {
      return { error: `unknown option: ${argument}` };
    }
    if (argument === "--once") {
      once = true;
      continue;
    }
    if (argument === "--backend") {
      const value = args[index + 1];
      if (value !== "hc" && value !== "herdr") return { error: "--backend needs hc or herdr" };
      backend = value;
      index += 1;
      continue;
    }
    if (argument !== "--interval" && argument !== "--max-agents" && argument !== "--max-reviews") {
      return { error: `unknown option: ${argument}` };
    }
    polling = true;
    const value = args[index + 1];
    index += 1;
    if (argument === "--max-agents" || argument === "--max-reviews") {
      if (value === undefined || !/^\d+$/.test(value) || !Number.isSafeInteger(Number(value)) || Number(value) < 1) {
        return { error: `${argument} needs a whole number of at least 1` };
      }
      if (argument === "--max-agents") maxAgents = Number(value);
      else maxReviews = Number(value);
      continue;
    }
    if (value === undefined || !/^\d+$/.test(value) || Number(value) < MINIMUM_INTERVAL_SECONDS) {
      return { error: `--interval needs a whole number of seconds of at least ${MINIMUM_INTERVAL_SECONDS}` };
    }
    interval = Number(value);
  }
  if (once && polling) return { error: "--once cannot be combined with --interval, --max-agents, or --max-reviews" };
  return { interval, maxAgents, maxReviews, once, backend };
}

// --log takes only --date, --follow, and --json; --date and --follow
// exclude each other.
function parseLogArguments(args: string[]): { log: WatchLogOptions } | { error: string } {
  const options: WatchLogOptions = { follow: false, json: false };
  for (let index = 0; index < args.length; index += 1) {
    const argument = args[index];
    if (argument === "--log") continue;
    if (argument === "--follow") options.follow = true;
    else if (argument === "--json") options.json = true;
    else if (argument === "--date") {
      const value = args[index + 1];
      if (value === undefined || !validDay(value)) return { error: "--date needs a UTC day as YYYY-MM-DD" };
      options.date = value;
      index += 1;
    } else return { error: "--log takes only --date, --follow, and --json" };
  }
  if (options.date !== undefined && options.follow) return { error: "--date and --follow cannot be combined" };
  return { log: options };
}

function validDay(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

function defaultSleep(milliseconds: number, signal: AbortSignal): Promise<void> {
  return new Promise((done) => {
    if (signal.aborted) return done();
    const onAbort = (): void => {
      clearTimeout(timer);
      done();
    };
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      done();
    }, milliseconds);
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

function defaultOnSignal(handler: (signal: string) => void): () => void {
  const listener = (signal: NodeJS.Signals) => handler(signal);
  process.on("SIGINT", listener);
  process.on("SIGTERM", listener);
  return () => {
    process.off("SIGINT", listener);
    process.off("SIGTERM", listener);
  };
}

// Lets signal handlers run between the steps of a poll.
function yieldToEvents(): Promise<void> {
  return new Promise((done) => setImmediate(done));
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

// The subject of an event as standard output names it.
function subjectName(event: WatchEvent): string {
  const { attributes } = event;
  return String(attributes["change.id"] ?? attributes["host.name"] ?? WATCHER_SUBJECT);
}

// Appends the event of --pause, --resume, or --stop, which run beside the
// watcher: a failed append only warns (ADR 0037).
function appendSideEvent(directory: string, event: WatchEvent, date: Date, stderr: (text: string) => void): void {
  const warning = appendToDailyLog(directory, WATCHER_LOG, toRecord(event, date));
  if (warning !== undefined) stderr(`bridge watch: warning: ${warning}\n`);
}

type Lock = { path: string; processId: number; takenOver?: number | undefined };
// `owner` is set only when a live watcher holds the lock.
type LockRefusal = { refused: string; code: "refused" | "external"; owner?: number };

function readLock(path: string): string {
  return readFileSync(path, "utf8").trim();
}

// Takes the lock with an exclusive create. A lock whose process is gone is
// replaced; a lock of a live process refuses. When two watchers replace the
// same stale lock at once, the one that finds the lock changed before it
// removes it, or not its own after writing it, refuses.
function takeLock(path: string, processId: number, isAlive: (processId: number) => boolean): Lock | LockRefusal {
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

function releaseLock(lock: Lock): void {
  try {
    if (readFileSync(lock.path, "utf8").trim() === String(lock.processId)) rmSync(lock.path, { force: true });
  } catch {
    // The lock is already gone.
  }
}

// Returns undefined when the tool is logged in, and otherwise the first line
// of its failure.
function hostCheck(runner: Runner, tool: HostTool): string | undefined {
  const result = runner.run(tool, ["auth", "status"], { timeoutMs: HOST_TIMEOUT_MS });
  if (result.code === 0) return undefined;
  return (result.stderr || result.stdout).trim().split(/\r?\n/)[0] || `exit code ${result.code}`;
}

// Runs `bridge watch` and returns its shared error code, or 0 on success.
// With --once, it runs one poll and returns 4 when a failure or interrupt stops it.
export async function runWatch(args: string[], dependencies: WatchDependencies): Promise<number> {
  const { runner, environment, homeDirectory } = dependencies;
  const stdout = dependencies.stdout ?? ((text: string) => void process.stdout.write(text));
  const stderr = dependencies.stderr ?? ((text: string) => void process.stderr.write(text));
  const parsed = parseArguments(args);
  if ("help" in parsed) {
    stdout(`${usage()}\n`);
    return 0;
  }
  if ("error" in parsed) {
    const error = bridgeError("usage", parsed.error);
    const code = dependencies.renderError?.(error) ?? errorExitCode(error);
    if (!dependencies.renderError) stderr(`${parsed.error}\n${usage()}\n`);
    else stderr(`${usage()}\n`);
    return code;
  }
  const refuse = (code: ErrorCode, message: string, details: object = {}): number => {
    const error = bridgeError(code, message, details);
    if (dependencies.renderError) return dependencies.renderError(error);
    stderr(`bridge watch: ${message}\n`);
    return errorExitCode(error);
  };

  if ("log" in parsed) {
    const result = await printWatchLog(parsed.log, {
      directory: dependencies.stateDirectory ?? stateDirectory(environment, homeDirectory),
      now: dependencies.now ?? (() => new Date()),
      stdout,
      stderr,
      sleep: dependencies.sleep ?? defaultSleep,
      onSignal: dependencies.onSignal ?? defaultOnSignal,
    });
    if ("usage" in result) return refuse("usage", result.usage);
    if ("external" in result) return refuse("external", result.external);
    return 0;
  }

  if ("toggle" in parsed) {
    const directory = dependencies.stateDirectory ?? stateDirectory(environment, homeDirectory);
    if (parsed.toggle === "status") return reportStatus(directory, parsed.json, dependencies, stdout, stderr);
    if (parsed.toggle === "stop") return await stopWatcher(directory, dependencies, stdout, stderr, refuse);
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

  const machine = machineName(environment, dependencies.hostname);
  if (!machine.ok) return refuse("usage", machine.error);
  const modules = discoverModules(environment, homeDirectory);
  if (modules.logbook.available) {
    const version = await checkModuleVersion(modules.logbook, "logbook", (command, commandArgs) =>
      runner.run(command, commandArgs),
    );
    if (!version.supported)
      return refuse("module-version-unsupported", logbookVersionMessage(version), {
        module: "logbook",
        version: version.version ?? "unknown",
        supported_range: MODULE_VERSION_RANGES.logbook,
      });
  }
  if (!modules.logbook.available)
    return refuse(
      "logbook-unavailable",
      "Logbook is required but was not found. Its command is not available on PATH or through NAUTILUS_LOGBOOK.",
    );
  let chartsWarning: string | undefined;
  if (modules.charts.available) {
    const version = await checkModuleVersion(modules.charts, "charts", (command, commandArgs) =>
      runner.run(command, commandArgs),
    );
    if (!version.supported) {
      chartsWarning = `Charts was skipped because ${version.reason}.`;
      modules.charts = { ...modules.charts, available: false, unavailableReason: version.reason };
    }
  }
  const startingVersion = (dependencies.bridgeVersion ?? readBridgeVersion)();
  if ("error" in startingVersion) {
    return refuse("external", `cannot read the Bridge version: ${startingVersion.error}`);
  }
  const startVersion = startingVersion.version;
  let pinnedTemplates: { delegate: string; review: string } | undefined;
  if (!parsed.once) {
    try {
      pinnedTemplates = (
        dependencies.readTemplates ??
        (() => ({
          delegate: readDelegateTemplate(),
          review: readReviewTemplate(),
        }))
      )();
    } catch (error) {
      return refuse("external", errorMessage(error));
    }
  }
  const missing = new Map<HostTool, string>();
  for (const tool of HOST_TOOLS) {
    const problem = hostCheck(runner, tool);
    if (problem !== undefined) missing.set(tool, problem);
  }
  if (missing.size === HOST_TOOLS.length) {
    const details = HOST_TOOLS.map((tool) => `${tool}: ${missing.get(tool)}`).join("; ");
    return refuse(
      "external",
      `neither gh nor glab is available (${details}). The watcher needs at least one of them logged in.`,
    );
  }
  // The watcher runs inside Herdr TUI or herdr-core. A once run starts
  // without either and only skips the cleanup. Outside both it asks hc
  // first, so a herdr-core machine never runs herdr (ADR 0032), and Herdr
  // only when hc does not answer.
  const detected = detectBackend(environment);
  if (!parsed.backend && !detected && !parsed.once) {
    return refuse(
      "not-in-herdr",
      `${NOT_IN_HERDR_MESSAGE} Outside both, start it with --backend hc or --backend herdr.`,
    );
  }
  let backend: Backend = parsed.backend ?? detected ?? "hc";
  let herdrProblem = backendProblem(runner, backend);
  if (!parsed.backend && !detected && herdrProblem !== undefined) {
    backend = "herdr";
    herdrProblem = backendProblem(runner, backend);
  }
  if (herdrProblem !== undefined && (parsed.backend !== undefined || !parsed.once)) {
    return refuse("not-in-herdr", herdrProblem);
  }

  const now = dependencies.now ?? (() => new Date());
  const directory = dependencies.stateDirectory ?? stateDirectory(environment, homeDirectory);
  const deleteFile = dependencies.deleteFile ?? ((path: string) => rmSync(path));
  let dailyLog: DailyLog;
  try {
    dailyLog = openDailyLog({
      directory,
      name: WATCHER_LOG,
      today: now(),
      show: (record) => stdout(toLine(record)),
      retentionRecord: (reason, time) => toRecord(watchEvent.retentionWarning(reason), time),
      deleteFile,
    });
  } catch (error) {
    return refuse("external", errorMessage(error));
  }
  const processId = dependencies.processId ?? process.pid;
  const lockPath = watcherLockPath(directory);
  const isAlive = dependencies.isAlive ?? processIsAlive;
  // A once run takes the lock only for its cleanup, so that it does not look
  // like a running watcher while it refreshes.
  let lock: Lock | undefined;
  if (!parsed.once) {
    const taken = takeLock(lockPath, processId, isAlive);
    if ("refused" in taken) return refuse(taken.code, taken.refused);
    lock = taken;
  }

  const startupWarnings: string[] = chartsWarning ? [chartsWarning] : [];
  const delegationPausedAtStart = !parsed.once && readDelegationPause(directory).paused;
  // Prints the readable line and appends the record to the daily log; a
  // failed append stops the watcher.
  const log = (event: WatchEvent): void => {
    try {
      dailyLog.write(toRecord(event, now()));
    } catch (error) {
      if (!(error instanceof DailyLogWriteError)) throw error;
      throw new WatchStop(WATCH, error.message, bridgeError("external", error.message), { fatal: true });
    }
  };
  // On the way out, a log failure must not hide the exit code.
  const finalLog = (event: WatchEvent): void => {
    try {
      log(event);
    } catch (error) {
      stderr(`bridge watch: ${errorMessage(error)}\n`);
    }
  };
  // The last kept or skipped reason per change. A reason is logged again only
  // after its event name, subject, or body changes, or after a poll in which
  // the change had none. The key keeps reasons of different steps for the
  // same change apart.
  let notes = new Map<string, string>();
  let notedThisPoll = new Map<string, string>();
  const note = (event: WatchEvent, key = subjectName(event)): void => {
    const value = JSON.stringify([event.name, subjectName(event), event.body]);
    if (notes.get(key) !== value) log(event);
    notedThisPoll.set(key, value);
  };

  const logbook =
    dependencies.logbook ??
    createLogbook(
      modules.logbook,
      moduleTransport((command, commandArgs, env) =>
        Promise.resolve(runner.run(command, commandArgs, env ? { env } : undefined)),
      ),
    );
  let stopping = false;
  const temporaryDirectory = dependencies.temporaryDirectory ?? tmpdir();
  const chartsModule = modules.charts.available ? modules.charts : undefined;
  const chartsUnavailableReason = modules.charts.available ? undefined : modules.charts.unavailableReason;
  const available = new Set(HOST_TOOLS.filter((tool) => !missing.has(tool)));
  // A once run does not retry; it notes each failure and exits with code 4.
  const backoff = parsed.once ? undefined : createBackoff(parsed.interval * 1000);
  // The marks of changes that need the change owner survive a restart.
  const failures = createFailures({
    log,
    note,
    now,
    backoff,
    needsOwner: parsed.once ? {} : readWatcherState(directory).needsOwner,
  });
  // The state file is the viewer's only view of the failures; a failed write
  // is a warning, not a stop.
  const saveState = (): void => {
    if (parsed.once) return;
    try {
      writeWatcherState(directory, failures.state());
    } catch (error) {
      try {
        note(watchEvent.stateWriteFailed(watcherStatePath(directory), errorMessage(error)), `${WATCH} state`);
      } catch (logError) {
        stderr(`bridge watch: ${errorMessage(logError)}\n`);
      }
    }
  };
  // A clean stop ends every retry. Only the marks of changes that need the
  // change owner stay, so the next watcher keeps them.
  const clearState = (): void => {
    if (parsed.once) return;
    try {
      const { needsOwner } = failures.state();
      if (Object.keys(needsOwner).length === 0) rmSync(watcherStatePath(directory), { force: true });
      else writeWatcherState(directory, { updatedAt: now().toISOString(), hosts: {}, changes: {}, needsOwner });
    } catch (error) {
      finalLog(watchEvent.stateUpdateFailed(watcherStatePath(directory), errorMessage(error)));
    }
  };
  const context: PollContext = {
    runner,
    backend,
    logbook,
    homeDirectory,
    readUsage: dependencies.readUsage ?? readDelegationUsage,
    chartsModule,
    ...(chartsUnavailableReason ? { chartsUnavailableReason } : {}),
    available,
    machine: machine.name,
    maxAgents: parsed.maxAgents,
    maxReviews: parsed.maxReviews,
    delegate:
      dependencies.delegate ??
      ((request, watchLogbook) =>
        delegateQueued(request, watchLogbook, {
          runner,
          environment,
          homeDirectory,
          backend,
          template: pinnedTemplates?.delegate,
        })),
    temporaryDirectory,
    review:
      dependencies.review ??
      ((request, watchLogbook) =>
        reviewForWatcher(request, watchLogbook, {
          runner,
          environment,
          homeDirectory,
          temporaryDirectory,
          backend,
          template: pinnedTemplates?.review,
        })),
    paneState: dependencies.paneState ?? ((pane) => paneStateFor(backend, runner, pane)),
    stateDirectory: directory,
    now,
    log,
    note,
    delegationPaused: () => {
      const pause = readDelegationPause(directory);
      if ("warning" in pause) note(watchEvent.delegationPauseWarning(pause.warning), `${WATCH} delegation pause`);
      return pause.paused;
    },
    stopping: () => stopping,
    failures,
    due: (id) => failures.changeDue(id),
    failed: (id, error) => failures.changeFailed(id, error),
    succeeded: (id) => failures.changeSucceeded(id),
    needsOwner: (id, reason) => failures.needsOwner(id, reason),
  };
  const sleeper = new AbortController();
  const stopListening = (dependencies.onSignal ?? defaultOnSignal)(() => {
    stopping = true;
    sleeper.abort();
  });
  const sleep = dependencies.sleep ?? defaultSleep;
  const tookOver = (taken: Lock): void => {
    if (taken.takenOver !== undefined) {
      log(watchEvent.lockTakeover(taken.takenOver || undefined));
    }
  };
  // A Herdr that does not answer keeps a once run from cleaning up; so does a
  // running watcher, which holds the lock when the cleanup starts.
  const cleanupLock: CleanupLock = {
    take: () => {
      const taken = takeLock(lockPath, processId, isAlive);
      if ("refused" in taken) {
        if (taken.owner === undefined) {
          throw new WatchStop(WATCH, taken.refused, bridgeError(taken.code, taken.refused), { fatal: true });
        }
        log(watchEvent.cleanupSkipped(`the running watcher with process ID ${taken.owner} does the cleanup`));
        return false;
      }
      lock = taken;
      tookOver(taken);
      return true;
    },
    release: () => {
      if (lock) releaseLock(lock);
      lock = undefined;
    },
  };
  const steps: PollSteps = parsed.once
    ? { delegate: false, review: false, cleanup: herdrProblem === undefined, cleanupLock }
    : { delegate: true, review: true, cleanup: true, ownClaimsOnly: true };
  try {
    try {
      const started = {
        machine: machine.name,
        processId,
        backend,
        backendName: BACKEND_NAMES[backend],
        backendFromOption: parsed.backend !== undefined,
      };
      log(
        watchEvent.started(
          parsed.once
            ? { mode: "once", ...started }
            : {
                mode: "loop",
                ...started,
                interval: parsed.interval,
                maxAgents: parsed.maxAgents,
                maxReviews: parsed.maxReviews,
                delegationPaused: delegationPausedAtStart,
              },
        ),
      );
      for (const warning of startupWarnings) log(watchEvent.startupWarning(warning));
      if (lock) tookOver(lock);
      for (const [tool, detail] of missing) {
        const hosts = tool === "gh" ? "github.com" : "hosts other than github.com";
        log(watchEvent.toolUnavailable(tool, detail, hosts, !parsed.once));
      }
      if (parsed.once && herdrProblem !== undefined) log(watchEvent.cleanupSkipped(herdrProblem));
    } catch (error) {
      const message = errorMessage(error);
      if (dependencies.renderError) dependencies.renderError(bridgeError("external", message));
      else stderr(`bridge watch: ${message}\n`);
      return 4;
    }
    // A once run that is interrupted before its poll ends has not refreshed
    // every change.
    let polled = false;
    const stop = (error: unknown, failure: BridgeError): number => {
      const message = errorMessage(error);
      const subject = error instanceof WatchStop ? error.subject : WATCH;
      finalLog(subject === WATCH ? watchEvent.watcherError(message) : watchEvent.changeError(subject, message));
      finalLog(watchEvent.stoppedError(message));
      saveState();
      return errorExitCode(failure);
    };
    while (!stopping) {
      failures.beginPoll();
      try {
        noteBridgeVersion(startVersion, dependencies.bridgeVersion ?? readBridgeVersion, note);
      } catch (error) {
        return stop(error, classify(error).failure);
      }
      try {
        await poll(context, steps);
        polled = !stopping;
        const recovered = polled ? backoff?.succeed("watcher") : undefined;
        if (recovered) log(watchEvent.recovered("watcher", recovered));
      } catch (error) {
        // An interrupt can make the current command fail; that is a stop, not an error.
        await yieldToEvents();
        if (stopping) break;
        const failure = classify(error);
        // A failure outside one change, such as a failed `logbook list`, ends
        // the poll; the watcher tries the whole poll again on its own backoff.
        if (failure.kind === "stop" || !backoff) return stop(error, failure.failure);
        try {
          const subject: Subject =
            error instanceof WatchStop && error.subject !== WATCH ? { change: error.subject } : "watcher";
          const retry = backoff.fail("watcher", failure.message, now());
          log(watchEvent.retrying(subject, retry.reason, retry.attempts, retry.waitMs, retry.nextTry));
        } catch (logError) {
          return stop(logError, classify(logError).failure);
        }
      }
      notes = notedThisPoll;
      notedThisPoll = new Map();
      if (stopping || parsed.once) break;
      saveState();
      const retry = backoff?.get("watcher");
      const wait = retry ? Math.max(0, retry.nextTry.getTime() - now().getTime()) : parsed.interval * 1000;
      await sleep(wait, sleeper.signal);
    }
    if (parsed.once && !polled) {
      finalLog(watchEvent.stoppedInterrupted());
      return 4;
    }
    if (parsed.once && failures.failed()) {
      finalLog(watchEvent.stoppedError("one or more changes failed"));
      return 4;
    }
    finalLog(watchEvent.stopped());
    clearState();
    return 0;
  } finally {
    stopListening();
    if (lock) releaseLock(lock);
  }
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
  const running = watcherLockOwner(directory, dependencies.isAlive ?? processIsAlive) !== undefined;
  const pause = readDelegationPause(directory);
  const since = pause.paused && "since" in pause ? pause.since : null;
  const warnings = pause.paused && "warning" in pause ? [pause.warning] : [];
  if (json) {
    stdout(
      `${JSON.stringify({
        watcher_running: running,
        delegation_paused: pause.paused,
        delegation_paused_since: since,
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
  stdout(`watcher ${running ? "on" : "off"}\n${delegation}\n`);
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

// The local hour and minute of an ISO time, as HH:MM.
function clockTime(iso: string): string {
  const time = new Date(iso);
  return `${String(time.getHours()).padStart(2, "0")}:${String(time.getMinutes()).padStart(2, "0")}`;
}

function noteBridgeVersion(
  startVersion: string,
  readVersion: () => BridgeVersion,
  note: (event: WatchEvent, key?: string) => void,
): void {
  let current: BridgeVersion;
  try {
    current = readVersion();
  } catch (error) {
    current = { error: errorMessage(error) };
  }
  if ("error" in current) {
    note(watchEvent.versionUnreadable(current.error), `${WATCH} bridge version`);
    return;
  }
  const started = parseVersion(startVersion)!;
  const version = parseVersion(current.version)!;
  const newer =
    version.major > started.major ||
    (version.major === started.major && version.minor > started.minor) ||
    (version.major === started.major && version.minor === started.minor && version.patch > started.patch);
  if (newer) {
    note(watchEvent.versionChanged(startVersion, current.version), `${WATCH} bridge version`);
  }
}

type PollContext = {
  runner: Runner;
  homeDirectory: string;
  readUsage(
    worktreePath: string,
    changeId: string,
    homeDirectory: string,
    harnessType: string,
  ): Promise<DelegationUsage>;
  // The watcher's backend, for cleanup and the end of reviews.
  backend: Backend;
  logbook: Logbook;
  chartsModule?: ModuleLocation | undefined;
  // Why Charts is unavailable, for the cleanup, review, and delegation notes.
  chartsUnavailableReason?: string;
  // The host tools that passed the start check.
  available: ReadonlySet<HostTool>;
  machine: string;
  maxAgents: number;
  maxReviews: number;
  delegate?: WatchDelegate;
  temporaryDirectory: string;
  review?: WatchReview;
  paneState(pane: string): PaneState;
  stateDirectory: string;
  now(): Date;
  log(event: WatchEvent): void;
  note(event: WatchEvent, key?: string): void;
  delegationPaused(): boolean;
  stopping(): boolean;
  failures: Failures;
  due(changeId: string): boolean;
  failed(changeId: string, error: unknown): void;
  succeeded(changeId: string): void;
  needsOwner(changeId: string, reason: string): void;
};

// Logs a refresh's outcome. A failed refresh goes to the failures: a host
// failure to its host, a Logbook failure to its change, and a data problem is
// noted once.
function logRefresh(context: PollContext, result: RefreshResult, host: string | undefined): void {
  const { change: id } = result;
  for (const warning of result.warnings) context.log(watchEvent.refreshWarning(id, warning));
  if (result.outcome === "skipped" || result.outcome === "error") {
    if (result.errorKind === "data") {
      context.note(watchEvent.changeSkipped(id, result.message ?? `refresh ${result.outcome}`));
      return;
    }
    const failure = new WatchStop(id, result.message ?? `refresh ${result.outcome}`, result.failure);
    if (result.errorKind === "host" && host !== undefined) {
      context.failures.hostFailed(id, host, failure);
      return;
    }
    if (host !== undefined) context.failures.hostSucceeded(host);
    context.failures.changeFailed(id, failure);
    return;
  }
  if (host !== undefined) context.failures.hostSucceeded(host);
  context.failures.changeSucceeded(id);
  switch (result.outcome) {
    case "done":
      context.log(watchEvent.changeMerged(id, String(result.url)));
      return;
    case "recorded":
      context.log(watchEvent.mergeRequestStatus(id, String(result.url), String(result.status)));
      return;
    case "none":
    case "unchanged":
      return;
  }
}

function hostOf(change: Change): string | undefined {
  return remoteLocation(change.remote ?? "")?.host;
}

// A change is unreachable when its host needs a tool that failed the start
// check. A remote of unknown form stays reachable, so its refresh notes it.
function reachable(context: PollContext, change: Change): boolean {
  const tool = hostTool(change.remote ?? "");
  return tool === undefined || context.available.has(tool);
}

// Takes the lock for a once run's cleanup; `take` returns false when cleanup
// is skipped.
type CleanupLock = { take(): boolean; release(): void };

// The steps of a poll after the refresh. A once run turns delegation and
// reviews off, and cleanup without Herdr; it holds the lock only while it
// cleans up.
type PollSteps = {
  delegate: boolean;
  review: boolean;
  cleanup: boolean;
  cleanupLock?: CleanupLock;
  ownClaimsOnly?: boolean;
};

function refreshesHere(change: Change, machine: string): boolean {
  return change.claimedBy === null || change.claimedBy === machine;
}

async function poll(context: PollContext, steps: PollSteps): Promise<void> {
  const listed = await context.logbook.list();
  // Also when the list failed: the warning says why.
  for (const warning of listed.warnings)
    context.note(watchEvent.logbookWarning("watcher", warning), `${WATCH} list warning ${warning}`);
  if (!listed.ok) throw new WatchStop(WATCH, listed.error, listed.failure);
  // Changes on the host of a missing tool are skipped without a line.
  const tracked = listed.value.filter((change) => typeof change.branch === "string" && reachable(context, change));
  const merged = tracked.filter((change) => change.documents.spec === "done" && change.mergeRequestStatus === "merged");
  // The list as this poll leaves it, for the delegation step.
  const current = new Map(listed.value.map((change) => [change.id, change]));
  const refreshable = tracked.filter(
    (item) => item.documents.spec === "approved" && (!steps.ownClaimsOnly || refreshesHere(item, context.machine)),
  );
  const { failures } = context;
  const cache = newPollCache();
  for (const change of refreshable) {
    await yieldToEvents();
    if (context.stopping()) return;
    // A change waiting for its backoff is skipped without a line.
    if (!failures.changeDue(change.id)) continue;
    const host = hostOf(change);
    if (host !== undefined && failures.hostBlocked(change.id, host)) continue;
    let result: RefreshResult;
    try {
      result = await refreshChange(context.runner, context.logbook, change);
    } catch (error) {
      failures.changeFailed(change.id, error);
      continue;
    }
    logRefresh(context, result, host);
    // A change marked done in this poll is cleaned up in the same poll.
    if (result.outcome === "done") {
      merged.push({ ...change, mergeRequestStatus: "merged" });
      current.set(change.id, {
        ...change,
        mergeRequestStatus: "merged",
        documents: { ...change.documents, spec: "done" },
      });
      if (change.claimedBy === context.machine) await logChangeUsage(context, cache, change);
    } else if (result.outcome === "recorded" && result.status) {
      current.set(change.id, {
        ...change,
        mergeRequest: result.url ?? change.mergeRequest,
        mergeRequestStatus: result.status,
      });
    }
  }
  if (steps.cleanup && merged.length > 0 && (steps.cleanupLock?.take() ?? true)) {
    try {
      for (const change of merged) {
        await yieldToEvents();
        if (context.stopping()) return;
        if (!failures.changeDue(change.id)) continue;
        const host = hostOf(change);
        if (host !== undefined && failures.hostBlocked(change.id, host)) continue;
        try {
          cleanUp({ ...context, cache }, change);
          failures.changeSucceeded(change.id);
        } catch (error) {
          if (error instanceof WatchStop && error.host !== undefined) failures.hostFailed(change.id, error.host, error);
          else failures.changeFailed(change.id, error);
        }
      }
    } finally {
      steps.cleanupLock?.release();
    }
  }
  if (!steps.delegate) return;
  await yieldToEvents();
  if (context.stopping()) return;
  failures.pruneNeedsOwner([...current.values()], context.machine);
  await delegateReady(context, [...current.values()]);
  checkStaleClaims(context, [...current.values()]);
  if (!steps.review) return;
  await yieldToEvents();
  if (context.stopping()) return;
  await reviewStep({ ...context, reachable: (change) => reachable(context, change) }, [...current.values()]);
}

async function logChangeUsage(
  context: PollContext,
  cache: ReturnType<typeof newPollCache>,
  change: Change,
): Promise<void> {
  let worktreePath: string | undefined;
  try {
    worktreePath = findChangeWorktree({ ...context, cache }, change)?.worktree.path;
  } catch {
    // The fallback path lets usage collection stay independent of cleanup lookup failures.
  }
  worktreePath ??= join(
    context.homeDirectory,
    ".herdr",
    "worktrees",
    change.repository,
    change.branch?.toLowerCase().replace(/\//g, "-") ?? "unknown",
  );
  let usage: DelegationUsage;
  try {
    usage = await context.readUsage(worktreePath, change.id, context.homeDirectory, change.harnessType ?? "unknown");
  } catch (error) {
    usage = {
      harnessType: change.harnessType ?? "unknown",
      sessions: 0,
      status: "unavailable",
      inputTokens: null,
      outputTokens: null,
      cacheReadInputTokens: null,
      cacheCreationInputTokens: null,
      reason: errorMessage(error),
    };
  }
  context.log(
    watchEvent.usage(change.id, {
      harnessType: usage.harnessType,
      sessions: usage.sessions,
      status: usage.status,
      inputTokens: usage.inputTokens,
      outputTokens: usage.outputTokens,
      cacheReadInputTokens: usage.cacheReadInputTokens,
      cacheCreationInputTokens: usage.cacheCreationInputTokens,
      ...(usage.reason ? { reason: usage.reason } : {}),
    }),
  );
}

// Failures

type Classified = { kind: FailureClass; message: string; failure: BridgeError };

// Classifies a failure by its code (ADR 0021). A fatal WatchStop always stops,
// a data problem of the radio is skipped, and an error without a code counts
// as `external` and is retried.
function classify(error: unknown): Classified {
  const message = errorMessage(error);
  if (error instanceof WatchStop) {
    return { kind: error.fatal ? "stop" : classifyFailure(error.failure), message, failure: error.failure };
  }
  if (error instanceof RefreshError) {
    const failure = error.failure ?? bridgeError("external", message);
    return { kind: error.kind === "data" ? "skip" : classifyFailure(failure), message, failure };
  }
  if (error instanceof ChartCommandError)
    return { kind: classifyFailure(error.failure), message, failure: error.failure };
  return { kind: "retry", message, failure: bridgeError("external", message) };
}

// The failures of the watcher's polls. A failed change or host is retried on
// its own backoff while the poll goes on with the others; a host that failed
// in a poll is not called again in that poll. Without a backoff, in a once
// run, each failure is logged as an error and makes the run exit with code 4.
type Failures = {
  beginPoll(): void;
  changeDue(changeId: string): boolean;
  // Whether the host failed in this poll or waits for its backoff; notes the
  // host's reason on the change once.
  hostBlocked(changeId: string, host: string): boolean;
  // Each throws a fatal WatchStop when the failure stops the watcher.
  changeFailed(changeId: string, error: unknown): void;
  hostFailed(changeId: string, host: string, error: unknown): void;
  changeSucceeded(changeId: string): void;
  hostSucceeded(host: string): void;
  needsOwner(changeId: string, reason: string): void;
  // Drops the marks of changes whose claim was released or that have a merge
  // request.
  pruneNeedsOwner(changes: ChangeSummary[], machine: string): void;
  failed(): boolean;
  state(): WatcherState;
};

function retried(entry: BackoffEntry): RetriedFailure {
  return {
    class: "retry",
    reason: entry.reason,
    since: entry.since.toISOString(),
    attempts: entry.attempts,
    nextTry: entry.nextTry.toISOString(),
  };
}

function createFailures(options: {
  log(event: WatchEvent): void;
  note(event: WatchEvent, key?: string): void;
  now(): Date;
  backoff?: Backoff | undefined;
  needsOwner: Record<string, NeedsOwner>;
}): Failures {
  const { log, note, now, backoff } = options;
  const owner = new Map(Object.entries(options.needsOwner));
  let hostsFailing = new Map<string, string>();
  let anyFailure = false;
  const stopOn = (subject: string, error: unknown, failure: BridgeError): never => {
    throw new WatchStop(subject, errorMessage(error), failure, { fatal: true });
  };
  const handle = (subject: Subject, key: BackoffKey, error: unknown, changeId: string): string | undefined => {
    const failure = classify(error);
    if (failure.kind === "stop") stopOn(changeId, error, failure.failure);
    if (failure.kind === "skip") {
      note(watchEvent.changeSkipped(changeId, failure.message));
      return undefined;
    }
    anyFailure = true;
    if (!backoff) {
      log(watchEvent.changeError(changeId, failure.message));
    } else {
      const retry = backoff.fail(key, failure.message, now());
      log(watchEvent.retrying(subject, retry.reason, retry.attempts, retry.waitMs, retry.nextTry));
    }
    return failure.message;
  };
  // Asks the clock only for a failing key.
  const due = (key: BackoffKey): boolean => {
    const entry = backoff?.get(key);
    return !entry || now().getTime() >= entry.nextTry.getTime();
  };
  const recover = (subject: Subject, key: BackoffKey): void => {
    const attempts = backoff?.succeed(key);
    if (attempts) log(watchEvent.recovered(subject, attempts));
  };
  return {
    beginPoll() {
      hostsFailing = new Map();
    },
    changeDue: (changeId) => due(`change:${changeId}`),
    hostBlocked(changeId, host) {
      const reason = hostsFailing.get(host) ?? (due(`host:${host}`) ? undefined : backoff?.get(`host:${host}`)?.reason);
      if (reason === undefined) return false;
      note(watchEvent.hostSkipped(changeId, host, reason), `${changeId} host`);
      return true;
    },
    changeFailed(changeId, error) {
      handle({ change: changeId }, `change:${changeId}`, error, changeId);
    },
    hostFailed(changeId, host, error) {
      const reason = handle({ host }, `host:${host}`, error, changeId);
      if (reason !== undefined) hostsFailing.set(host, reason);
    },
    changeSucceeded: (changeId) => recover({ change: changeId }, `change:${changeId}`),
    hostSucceeded: (host) => recover({ host }, `host:${host}`),
    needsOwner(changeId, reason) {
      anyFailure = true;
      owner.set(changeId, { reason, since: now().toISOString() });
    },
    pruneNeedsOwner(changes, machine) {
      const byId = new Map(changes.map((change) => [change.id, change]));
      for (const changeId of owner.keys()) {
        const change = byId.get(changeId);
        if (!change || change.claimedBy !== machine || change.mergeRequest !== null) owner.delete(changeId);
      }
    },
    failed: () => anyFailure,
    state() {
      const state: WatcherState = {
        updatedAt: now().toISOString(),
        hosts: {},
        changes: {},
        needsOwner: Object.fromEntries(owner),
      };
      for (const [key, entry] of backoff?.entries() ?? []) {
        if (key === "watcher") state.watcher = retried(entry);
        else if (key.startsWith("host:")) state.hosts[key.slice("host:".length)] = retried(entry);
        else state.changes[key.slice("change:".length)] = retried(entry);
      }
      return state;
    },
  };
}
