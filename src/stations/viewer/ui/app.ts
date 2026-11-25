// The viewer's terminal session on Ink. runViewer keeps the state, reads the
// keys, runs the effects and refreshes, and hands each new state to Ink,
// which draws ViewerApp on the alternate screen. On quit, a signal, or an
// error it stops the children first, then unmounts Ink, leaves the alternate
// screen, shows the cursor, and turns raw mode off.
//
// Ink and the screens load only after the startup checks, so a viewer that
// cannot start reports it without loading them.

import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { emitKeypressEvents } from "node:readline";
import type { Instance } from "ink";
import { bridgeError, errorExitCode, type BridgeError } from "../../../shared/errors.ts";
import { createLogbook } from "../../../shared/logbook.ts";
import { moduleTransport } from "../../../shared/modules.ts";
import { readReadiness as readStoredReadiness } from "../../../shared/readiness-file.ts";
import { checkModuleVersion, logbookVersionMessage, MODULE_VERSION_RANGES } from "../../../shared/versions.ts";
import { listLogDays, logFileName, readDelegationPause, stateDirectory } from "../../../shared/watcher-files.ts";
import { createDelegationPauseController } from "../delegation-pause.ts";
import { createReadinessCheckController } from "../readiness-check.ts";
import {
  addViewerNotice,
  applyDocumentLoad,
  applyLoad,
  applyLog,
  applyReadinessRefresh,
  applySyncRefresh,
  commandRunner,
  errorMessage,
  handleKey,
  layoutFor,
  loadRows,
  loadVolumes,
  readDocument,
  showsDocument,
  startupProblem,
  terminalKey,
  viewSource,
  withLayout,
  type TerminalKey,
  type ViewerOptions,
  type ViewerNotice,
  type ViewState,
} from "../view.ts";
import { createWatcherController, liveWatcherFailures } from "../watcher.ts";
import { colorDepth, setColorDepth } from "./palette.ts";

const ALT_SCREEN_OFF = "\u001b[?1049l";
const CURSOR_SHOW = "\u001b[?25h";

export async function runViewer(options: ViewerOptions): Promise<number> {
  const fail = (error: BridgeError): number => {
    if (options.renderError) return options.renderError(error);
    process.stderr.write(`${error.message}\n`);
    return errorExitCode(error);
  };
  if (!process.stdin.isTTY || !process.stdout.isTTY || typeof process.stdin.setRawMode !== "function") {
    return fail(bridgeError("external", "view needs an interactive terminal"));
  }

  const commands = new AbortController();
  const run = options.run ?? commandRunner(commands.signal);
  if (!options.logbookApi && options.logbook.available) {
    const version = await checkModuleVersion(options.logbook, "logbook", run);
    if (!version.supported) {
      return fail(bridgeError("module-version-unsupported", logbookVersionMessage(version), {
        module: "logbook",
        version: version.version ?? "unknown",
        supported_range: MODULE_VERSION_RANGES.logbook,
      }));
    }
  }
  const logbook = options.logbookApi ?? createLogbook(options.logbook, moduleTransport(run));
  const problem = await startupProblem(options.logbook, logbook);
  if (problem) return fail(problem);
  const [{ render: renderInk }, { createElement: h }, { ViewerApp }] = await Promise.all([
    import("ink"),
    import("react"),
    import("./screens/viewer.ts"),
  ]);

  const source = viewSource(logbook, options.temporaryDirectory);
  const [loaded, loadedVolumes] = await Promise.all([
    loadRows(source, []),
    loadVolumes(logbook, []),
  ]);
  const now = options.now ?? (() => new Date());
  const watcher = options.startWatcher
    ? createWatcherController({ ...options.startWatcher, now: options.startWatcher.now ?? now })
    : undefined;
  const readinessCheck = createReadinessCheckController(options.readinessCheck);
  const delegationPause = createDelegationPauseController(options.delegationPause);
  const bridgeStateDirectory = stateDirectory(process.env, homedir());
  const logDirectory = options.startWatcher?.directory ?? bridgeStateDirectory;
  const readDelegationPaused = options.readDelegationPaused ?? (() => readDelegationPause(logDirectory).paused);
  const readReadiness = options.readReadiness ?? (() => readStoredReadiness(bridgeStateDirectory));
  const readFailures = options.readWatcherFailures ?? (() => liveWatcherFailures(logDirectory));
  const readWatcherLog = options.readWatcherLog ?? (async (date: Date) => {
    try {
      return await readFile(join(logDirectory, logFileName(date)), "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
      throw error;
    }
  });
  const input = process.stdin;
  const output = process.stdout;
  // The colour depth comes from COLORTERM, TERM, and NO_COLOR (ADR 0025).
  const depth = colorDepth(process.env);
  if (depth !== "none") setColorDepth(depth);
  let viewState: ViewState = {
    screen: "list",
    records: [],
    showAll: false,
    filter: "",
    filterEditing: false,
    selectedId: null,
    documentKind: "spec",
    documentText: null,
    documentFor: null,
    scroll: 0,
    raw: false,
    pan: 0,
    layout: layoutFor(output.columns || 80),
    width: output.columns || 80,
    height: output.rows || 24,
    color: depth !== "none",
    watcher: watcher?.state() ?? { status: "off" },
    delegationPaused: readDelegationPaused(),
    delegationPauseRunning: false,
    failures: readFailures(),
    logLines: [],
    viewerNotices: [],
    logDay: "today",
    logChangeId: null,
    logChangeFilter: null,
    logProblemsOnly: false,
    logDate: now().toISOString().slice(0, 10),
    logExists: false,
    logReturn: "list",
    logScroll: 0,
    readiness: readReadiness(),
    readinessSelected: null,
    readinessDetail: false,
    readinessDetailScroll: 0,
    readinessReturn: "list",
    readinessCheck: readinessCheck.state(),
  };
  viewState = applyLoad(viewState, loaded);
  viewState = applySyncRefresh(viewState, loaded.warnings, loadedVolumes);
  const addNotice = (text: string, tone: ViewerNotice["tone"]): void => {
    viewState = addViewerNotice(viewState, { time: now().toISOString(), tone, text });
  };
  const failNotice = (text: string): void => {
    viewState = { ...viewState, logNotice: text };
    addNotice(text, "danger");
  };

  return new Promise<number>((resolveResult) => {
    let restored = false;
    let finished = false;
    let stopping = false;
    let ink: Instance | undefined;
    let drawFailed = false;
    let documentLoad = 0;
    let logLoad = 0;
    let polling = false;
    let forceSyncPending = false;
    let interval: NodeJS.Timeout;

    // Unmounting Ink leaves the alternate screen and shows the cursor. If Ink
    // never drew or could not unmount, the viewer writes both itself.
    const restore = () => {
      if (restored) return;
      restored = true;
      clearInterval(interval);
      commands.abort();
      input.off("keypress", onKeypress);
      output.off("resize", onResize);
      process.off("SIGINT", onSigint);
      process.off("SIGTERM", onSigterm);
      process.off("SIGHUP", onSighup);
      process.off("uncaughtException", onUncaught);
      process.off("unhandledRejection", onUncaught);
      let screenRestored = false;
      try {
        if (ink) {
          ink.unmount();
          screenRestored = true;
        }
      } catch {
        // Fall back to the escape sequences below.
      }
      if (!screenRestored) {
        try {
          output.write(`${ALT_SCREEN_OFF}${CURSOR_SHOW}`);
        } catch {
          // The terminal may be closed while the viewer exits.
        }
      }
      try {
        if (input.isRaw) input.setRawMode(false);
      } catch {
        // Keep cleanup going if the terminal has already closed.
      }
      input.pause();
    };

    const finish = (code: number, error?: unknown) => {
      if (finished) return;
      finished = true;
      restore();
      if (error !== undefined) {
        process.stderr.write(`ERROR: ${errorMessage(error)}\n`);
      }
      resolveResult(code);
    };

    // After a drawing error the viewer draws no more; it stops and reports it.
    const onDrawError = (error: unknown) => {
      drawFailed = true;
      void requestStop(4, error);
    };

    // Hands the current state to Ink, which writes only what changed.
    const draw = () => {
      // A load that ends after quitting must not draw on the restored terminal.
      if (finished || drawFailed) return;
      viewState = {
        ...viewState,
        watcher: watcher?.state() ?? { status: "off" },
        readinessCheck: readinessCheck.state(),
        delegationPauseRunning: delegationPause.state().status === "running",
      };
      const app = h(ViewerApp, { state: viewState, onError: onDrawError });
      try {
        if (ink) ink.rerender(app);
        else {
          ink = renderInk(app, {
            stdout: output,
            stdin: input,
            exitOnCtrlC: false,
            patchConsole: false,
            interactive: true,
            alternateScreen: true,
            incrementalRendering: true,
            // Every state is drawn, as before Ink: a short state such as a
            // running sync still reaches the screen.
            maxFps: 1000,
          });
        }
      } catch (error) {
        onDrawError(error);
      }
    };

    const requestStop = async (code: number, error?: unknown): Promise<void> => {
      if (finished || stopping) return;
      stopping = true;
      if (interval) clearInterval(interval);
      commands.abort();
      let watcherPending: Promise<void> = Promise.resolve();
      let readinessPending: Promise<void> = Promise.resolve();
      let delegationPausePending: Promise<void> = Promise.resolve();
      try {
        watcherPending = watcher?.stop() ?? Promise.resolve();
      } catch (stopError) {
        watcherPending = Promise.reject(stopError);
      }
      try {
        readinessPending = readinessCheck.stop();
      } catch (stopError) {
        readinessPending = Promise.reject(stopError);
      }
      try {
        delegationPausePending = delegationPause.stop();
      } catch (stopError) {
        delegationPausePending = Promise.reject(stopError);
      }
      const pending = Promise.all([watcherPending, readinessPending, delegationPausePending]).then(() => undefined);
      draw();
      let exitCode = code;
      try {
        await pending;
      } catch (stopError) {
        if (error === undefined) {
          error = stopError;
          exitCode = 4;
        }
      }
      finish(exitCode, error);
    };

    const refreshWatcherLog = async (step?: -1 | 1): Promise<void> => {
      if (viewState.screen !== "log") return;
      const today = now();
      const todayName = today.toISOString().slice(0, 10);
      let day = viewState.logDay ?? "today";
      if (step !== undefined) {
        const currentName = day === "today" ? todayName : day;
        let days: string[];
        try {
          days = listLogDays(logDirectory).filter((value) => value < todayName);
        } catch (error) {
          viewState = { ...viewState, logError: errorMessage(error) };
          return;
        }
        const target = step < 0
          ? days.filter((value) => value < currentName).at(-1)
          : days.find((value) => value > currentName) ?? (day === "today" ? undefined : "today");
        if (!target) return;
        day = target;
      }
      const date = day === "today" ? today : new Date(`${day}T00:00:00Z`);
      const name = date.toISOString().slice(0, 10);
      const load = ++logLoad;
      viewState = { ...viewState, logDay: day };
      try {
        const text = await readWatcherLog(date);
        if (load === logLoad && viewState.screen === "log" && viewState.logDay === day) {
          viewState = applyLog(viewState, name, text);
        }
      } catch (error) {
        if (load === logLoad && viewState.screen === "log" && viewState.logDay === day) {
          viewState = applyLog(viewState, name, undefined, errorMessage(error));
        }
      }
    };

    const loadCurrentDocument = async () => {
      if (!showsDocument(viewState) || !viewState.selectedId) return;
      const loadId = ++documentLoad;
      const selectedId = viewState.selectedId;
      const documentKind = viewState.documentKind;
      const result = await readDocument(source, viewState);
      viewState = applyDocumentLoad(viewState, documentLoad, { id: loadId, selectedId, documentKind }, result);
      draw();
    };

    const refresh = async () => {
      if (polling || finished || stopping) return;
      const syncNow = forceSyncPending;
      forceSyncPending = false;
      polling = true;
      try {
        // Each result is applied to the state as it is then, so keys pressed
        // while a load runs are kept.
        const [loaded, loadedVolumes] = await Promise.all([
          loadRows(source, viewState.records, syncNow ? { syncNow: true } : undefined),
          loadVolumes(logbook, viewState.syncVolumes ?? []),
        ]);
        viewState = {
          ...applyLoad(viewState, loaded),
          failures: readFailures(),
          delegationPaused: readDelegationPaused(),
        };
        const documentWarnings: string[] = [];
        // The refresh re-reads the document of the current selection.
        if (showsDocument(viewState) && viewState.selectedId) {
          const request = { id: ++documentLoad, selectedId: viewState.selectedId, documentKind: viewState.documentKind };
          const result = await readDocument(source, viewState);
          const errors = result.error ? [...loaded.errors, result.error] : loaded.errors;
          documentWarnings.push(...(result.warnings ?? []));
          viewState = applyDocumentLoad(viewState, documentLoad, request, {
            text: result.text,
            error: errors.join("; ") || undefined,
            warnings: result.warnings,
          });
        }
        viewState = applySyncRefresh(viewState, loaded.warnings, loadedVolumes, documentWarnings);
        if (viewState.screen === "log" && (viewState.logDay ?? "today") === "today") await refreshWatcherLog();
        if (viewState.screen === "readiness") viewState = applyReadinessRefresh(viewState, readReadiness());
      } catch (error) {
        viewState = { ...viewState, error: errorMessage(error) };
      } finally {
        if (syncNow) viewState = { ...viewState, syncing: false };
        polling = false;
        draw();
        if (forceSyncPending) void refresh();
      }
    };

    const onKeypress = (text: string | undefined, key: TerminalKey) => {
      if (stopping) return;
      const pressed = terminalKey(text, key);
      const result = handleKey(viewState, pressed);
      viewState = result.state;
      if (result.effect?.type === "quit") {
        void requestStop(pressed === "ctrl-c" ? 130 : 0);
        return;
      }
      if (result.effect?.type === "toggle-watcher") {
        try {
          const toggled = watcher?.toggle();
          if (toggled?.result === "elsewhere") {
            const notice = "The watcher runs elsewhere; the viewer does not stop it.";
            viewState = { ...viewState, logNotice: notice };
            addNotice(notice, "neutral");
          }
          draw();
          if (toggled) void toggled.settled.then(draw).catch((error) => {
            failNotice(`Watcher start failed: ${errorMessage(error)}`);
            draw();
          });
        } catch (error) {
          failNotice(`Watcher start failed: ${errorMessage(error)}`);
          draw();
        }
        return;
      }
      if (result.effect?.type === "toggle-delegation") {
        const completion = delegationPause.start(result.effect.paused);
        viewState = {
          ...viewState,
          delegationPauseRunning: delegationPause.state().status === "running",
          logNotice: undefined,
        };
        draw();
        if (completion) void completion.then(() => {
          if (finished) return;
          const pauseState = delegationPause.state();
          viewState = {
            ...viewState,
            delegationPauseRunning: false,
            logNotice: pauseState.status === "error" ? pauseState.reason : undefined,
          };
          if (pauseState.status === "error") addNotice(pauseState.reason, "danger");
          else void refresh();
          draw();
        }).catch((error) => {
          failNotice(errorMessage(error));
          draw();
        });
        return;
      }
      if (result.effect?.type === "load-readiness") {
        viewState = applyReadinessRefresh(viewState, readReadiness());
        draw();
        return;
      }
      if (result.effect?.type === "start-readiness") {
        let completion: Promise<void> | undefined;
        try {
          completion = readinessCheck.start();
        } catch (error) {
          failNotice(`Readiness check failed: ${errorMessage(error)}`);
          draw();
          return;
        }
        viewState = { ...viewState, readinessCheck: readinessCheck.state() };
        draw();
        if (completion) void completion.then(() => {
          if (finished) return;
          const check = readinessCheck.state();
          viewState = { ...viewState, readinessCheck: check };
          if (check.status === "error") addNotice(check.reason, "danger");
          viewState = applyReadinessRefresh(viewState, readReadiness());
          draw();
        }).catch((error) => {
          failNotice(`Readiness check failed: ${errorMessage(error)}`);
          draw();
        });
        return;
      }
      draw();
      if (result.effect?.type === "force-sync") {
        forceSyncPending = true;
        void refresh();
      }
      if (result.effect?.type === "load-document") void loadCurrentDocument().catch((error) => { void requestStop(4, error); });
      if (result.effect?.type === "load-log") void refreshWatcherLog(result.effect.step).then(draw);
    };

    // The split layout shows the selected change's document, so it is read
    // when the viewer starts or a resize reaches the split layout.
    const syncDocument = () => {
      if (stopping || !showsDocument(viewState) || !viewState.selectedId || viewState.documentFor === viewState.selectedId) return;
      void loadCurrentDocument().catch((error) => { void requestStop(4, error); });
    };

    // Registered before Ink renders, so the new size reaches the state before
    // Ink redraws for the resize.
    const onResize = () => {
      viewState = withLayout({ ...viewState, width: output.columns || 80, height: output.rows || 24 });
      draw();
      syncDocument();
    };
    const onSigint = () => { void requestStop(130); };
    const onSigterm = () => { void requestStop(143); };
    const onSighup = () => { void requestStop(129); };
    const onUncaught = (error: unknown) => { void requestStop(4, error); };

    try {
      emitKeypressEvents(input);
      input.setRawMode(true);
      input.resume();
      input.on("keypress", onKeypress);
      output.on("resize", onResize);
      process.on("SIGINT", onSigint);
      process.on("SIGTERM", onSigterm);
      process.on("SIGHUP", onSighup);
      process.once("uncaughtException", onUncaught);
      process.once("unhandledRejection", onUncaught);
      let watcherStartError: string | undefined;
      try {
        watcher?.start();
      } catch (error) {
        watcherStartError = errorMessage(error);
      }
      const startedWatcher = watcher?.state();
      if (watcherStartError) failNotice(`Watcher start failed: ${watcherStartError}`);
      else if (startedWatcher?.status === "error") {
        failNotice(`Watcher start failed: ${errorMessage(startedWatcher.reason ?? "unknown error")}`);
      }
      draw();
      syncDocument();
      interval = setInterval(() => void refresh(), 2_000);
    } catch (error) {
      void requestStop(4, error);
    }
  });
}
