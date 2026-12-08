import { rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { bridgeError, errorExitCode } from "../../shared/errors.ts";
import { readSettings, type BridgeSettings, type SettingsRead } from "../../shared/settings.ts";
import type { BridgeError, ErrorCode } from "../../shared/errors.ts";
import { createLogbook, type Logbook } from "../../shared/logbook.ts";
import { moduleTransport } from "../../shared/modules.ts";
import { bridgeVersion as readBridgeVersion, type BridgeVersion } from "../../shared/versions.ts";
import {
  processIsAlive,
  readDelegationPause,
  readWatcherState,
  stateDirectory,
  watcherLockPath,
  watcherStatePath,
  writeWatcherState,
} from "../../shared/watcher-files.ts";
import type { Environment, Runner } from "../../shared/types.ts";
import { delegateQueued } from "../helm/delegate-queued.ts";
import { paneStateFor } from "../helm/review.ts";
import { reviewForWatcher } from "../helm/review-watcher.ts";
import { BACKEND_NAMES } from "../helm/backend.ts";
import type { PaneState } from "../../shared/review-report.ts";
import { createBackoff, type Backoff } from "./backoff.ts";
import { WatchStop } from "./cleanup.ts";
import { readDelegationUsage, type DelegationUsage } from "./usage.ts";
import type { WatchDelegate } from "./queued.ts";
import type { WatchReview } from "./reviews.ts";
import { printWatchLog } from "./watch-log.ts";
import { DailyLogWriteError, openDailyLog, type DailyLog } from "../../shared/daily-log.ts";
import { toLine, toRecord, watchEvent, WATCHER_LOG, type Subject, type WatchEvent } from "../../shared/watch-events.ts";
import { WATCH, defaultOnSignal, defaultSleep, errorMessage, subjectName, yieldToEvents } from "./watch-support.ts";
import { releaseLock, takeLock, type Lock } from "./watch-lock.ts";
import { classify, createFailures } from "./watch-failures.ts";
import { poll, type CleanupLock, type PollContext, type PollSteps } from "./watch-poll.ts";
import { parseArguments, usage } from "./watch-arguments.ts";
import { runToggle } from "./watch-control.ts";
import { HOST_TOOLS, noteBridgeVersion, startChecks } from "./watch-start.ts";

export type WatchDependencies = {
  runner: Runner;
  environment: Environment;
  homeDirectory: string;
  logbook?: Logbook | undefined;
  now?: () => Date;
  // Waits the interval, or less when the signal aborts.
  sleep?: (milliseconds: number, signal: AbortSignal) => Promise<void>;
  // Calls the handler for watcher signals and returns a function that stops listening.
  onSignal?: (handler: (signal: string) => void) => () => void;
  stateDirectory?: string;
  processId?: number;
  isAlive?: (processId: number) => boolean;
  // Sends a signal to a process, as process.kill does; used by --stop.
  kill?: (processId: number, signal: NodeJS.Signals) => void;
  // Reads machine settings. Tests use an in-memory reader.
  readSettings?: () => SettingsRead;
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

  if ("toggle" in parsed) return await runToggle(parsed, dependencies, stdout, stderr, refuse);

  const start = await startChecks(parsed, dependencies, refuse);
  if (typeof start === "number") return start;
  const { machine, modules, chartsWarning, startVersion, pinnedTemplates, missing, backend, herdrProblem } = start;

  const now = dependencies.now ?? (() => new Date());
  const settingsReader = dependencies.readSettings ?? (() => readSettings(environment, homeDirectory));
  let settingsRead = settingsReader();
  let currentSettings = settingsRead.settings;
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
  let backoff: Backoff | undefined;
  const note = (event: WatchEvent, key = subjectName(event)): void => {
    const value = JSON.stringify([event.name, subjectName(event), event.body]);
    if (notes.get(key) !== value) log(event);
    notedThisPoll.set(key, value);
  };
  const refreshSettings = (): void => {
    settingsRead = settingsReader();
    const next: BridgeSettings = { ...settingsRead.settings };
    for (const key of settingsRead.invalidSettings ?? []) {
      if (key === "maxAgents") next.maxAgents = currentSettings.maxAgents;
      if (key === "maxReviews") next.maxReviews = currentSettings.maxReviews;
      if (key === "interval") next.interval = currentSettings.interval;
      if (key === "harnessType") next.harnessType = currentSettings.harnessType;
      if (key === "harnessModel") next.harnessModel = currentSettings.harnessModel;
    }
    const changed: Array<{ name: string; oldValue: string | number; newValue: string | number }> = [];
    for (const [name, key] of [
      ["max_agents", "maxAgents"],
      ["max_reviews", "maxReviews"],
      ["interval", "interval"],
      ["harness_type", "harnessType"],
      ["harness_model", "harnessModel"],
    ] as const) {
      if (currentSettings[key] !== next[key]) {
        changed.push({ name, oldValue: currentSettings[key], newValue: next[key] });
      }
    }
    const intervalChanged = currentSettings.interval !== next.interval;
    currentSettings = next;
    if (intervalChanged) backoff?.setInterval(currentSettings.interval * 1000, now());
    if (changed.length > 0) log(watchEvent.settingsChanged(changed));
    for (const warning of settingsRead.warnings) note(watchEvent.startupWarning(warning), `watch settings ${warning}`);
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
  backoff = parsed.once ? undefined : createBackoff(currentSettings.interval * 1000);
  // The marks of changes that need the change owner survive a restart.
  const failures = createFailures({
    log,
    note,
    now,
    backoff,
    needsOwner: parsed.once ? {} : readWatcherState(directory).needsOwner,
  });
  let slotCounts = { agentsHeld: 0, reviewsRunning: 0 };
  // The state file is the viewer's only view of failures and slot use; a failed write
  // is a warning, not a stop.
  const saveState = (): void => {
    if (parsed.once) return;
    try {
      writeWatcherState(directory, {
        ...failures.state(),
        agents_held: slotCounts.agentsHeld,
        max_agents: currentSettings.maxAgents,
        reviews_running: slotCounts.reviewsRunning,
        max_reviews: currentSettings.maxReviews,
      });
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
    get maxAgents() {
      return currentSettings.maxAgents;
    },
    get maxReviews() {
      return currentSettings.maxReviews;
    },
    refreshSettings,
    updateAgentCount: (count) => {
      slotCounts = { ...slotCounts, agentsHeld: count };
    },
    updateReviewCount: (count) => {
      slotCounts = { ...slotCounts, reviewsRunning: count };
    },
    saveState,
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
  let reloadRequested = false;
  let pollNowRequested = false;
  let pollInProgress = false;
  let pollAgainRequested = false;
  let waitController: AbortController | undefined;
  const stopListening = (dependencies.onSignal ?? defaultOnSignal)((signal) => {
    if (signal === "SIGHUP") {
      reloadRequested = true;
      waitController?.abort();
      return;
    }
    if (signal === "SIGUSR1") {
      if (pollInProgress) pollAgainRequested = true;
      else pollNowRequested = true;
      waitController?.abort();
      return;
    }
    stopping = true;
    waitController?.abort();
  });
  const sleep = dependencies.sleep ?? defaultSleep;
  let lastPollStartedAt = now();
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
                interval: currentSettings.interval,
                maxAgents: currentSettings.maxAgents,
                maxReviews: currentSettings.maxReviews,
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
      lastPollStartedAt = now();
      failures.beginPoll();
      try {
        noteBridgeVersion(startVersion, dependencies.bridgeVersion ?? readBridgeVersion, note);
      } catch (error) {
        return stop(error, classify(error).failure);
      }
      try {
        pollInProgress = true;
        refreshSettings();
        reloadRequested = false;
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
      } finally {
        pollInProgress = false;
        if (pollAgainRequested) {
          pollAgainRequested = false;
          pollNowRequested = true;
        }
      }
      notes = notedThisPoll;
      notedThisPoll = new Map();
      if (stopping || parsed.once) break;
      saveState();
      if (pollNowRequested) {
        pollNowRequested = false;
        continue;
      }
      while (!stopping) {
        if (reloadRequested) {
          reloadRequested = false;
          refreshSettings();
        }
        const retry = backoff?.get("watcher");
        const dueAt = retry?.nextTry ?? new Date(lastPollStartedAt.getTime() + currentSettings.interval * 1000);
        const wait = Math.max(0, dueAt.getTime() - now().getTime());
        waitController = new AbortController();
        await sleep(wait, waitController.signal);
        waitController = undefined;
        if (stopping || pollNowRequested || !reloadRequested) break;
      }
      if (pollNowRequested) {
        pollNowRequested = false;
        continue;
      }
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
