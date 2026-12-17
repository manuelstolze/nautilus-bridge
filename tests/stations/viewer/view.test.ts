import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { chmod, mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { after, before } from "node:test";
import type React from "react";
import {
  addViewerNotice,
  applyDocumentLoad,
  applyLog,
  applySyncRefresh,
  cachedDocumentLines,
  parseViewArguments,
  changeRowLines,
  cardLines,
  parseLogEntry,
  failureMarker,
  applyLoad,
  applyRefresh,
  createSettingsCalls,
  handleKey,
  loadRecorded,
  loadVolumes,
  loadRows,
  loadUnrecorded,
  startupProblem,
  splitSizes,
  terminalKey,
  visibleRows,
  withLayout,
  viewSource,
  viewUsage,
  type ChangeRow,
  type ViewerOptions,
  type ViewerProcesses,
  type ViewSource,
  type ViewState,
} from "../../../src/stations/viewer/view.ts";
import type { Change, LogbookDocument } from "../../../src/shared/logbook.ts";
import { harnessModels } from "../../../src/shared/harness-models.ts";
import { runSettingsCommand, type SettingsReport } from "../../../src/shared/settings.ts";
import { createInMemoryLogbook } from "../../shared/in-memory-logbook.ts";
import { toRecord, watchEvent, type WatchEvent } from "../../../src/shared/watch-events.ts";
import { readDelegationPause, type WatcherState as WatcherFailures } from "../../../src/shared/watcher-files.ts";
import type { WatcherChild } from "../../../src/stations/viewer/watcher.ts";
import { docCellsText, h } from "../../../src/stations/viewer/ui/parts.ts";
import { colorCode, colorDepth, setColorDepth, type Token } from "../../../src/stations/viewer/ui/palette.ts";
import { runViewer } from "../../../src/stations/viewer/ui/app.ts";
import { SplitScreen } from "../../../src/stations/viewer/ui/screens/split.ts";
import { ListScreen } from "../../../src/stations/viewer/ui/screens/list.ts";
import { ReaderScreen } from "../../../src/stations/viewer/ui/screens/reader.ts";
import { LogScreen } from "../../../src/stations/viewer/ui/screens/log.ts";
import { ViewerScreen } from "../../../src/stations/viewer/ui/screens/viewer.ts";
import { renderLines, styledChars, stylesAt } from "./ui/render-lines.ts";

// Colour tests read palette colours at 24-bit depth unless they set another.
let previousDepth: ReturnType<typeof setColorDepth>;
before(() => {
  previousDepth = setColorDepth(24);
});
after(() => {
  setColorDepth(previousDepth);
});

const fg = (token: Token) => colorCode(token, "fg", 24);
const bg = (token: Token) => colorCode(token, "bg", 24);

function record(options: {
  id: string;
  repository: string;
  slug: string;
  ticket?: string | null;
  spec?: string;
  plan?: string;
  tasks?: string;
  blockedBy?: Array<{ id: string; reason: string }>;
  harnessModel?: string | null;
  reviewRequest?: boolean;
}): ChangeRow {
  return {
    id: options.id,
    ticket: options.ticket ?? null,
    repository: options.repository,
    slug: options.slug,
    statuses: {
      spec: options.spec ?? "approved",
      plan: options.plan ?? "approved",
      tasks: options.tasks ?? "draft",
    },
    blockedBy: options.blockedBy ?? [],
    ...(options.harnessModel !== undefined ? { harnessModel: options.harnessModel } : {}),
    ...(options.reviewRequest !== undefined ? { reviewRequest: options.reviewRequest } : {}),
    source: { type: "recorded" },
  };
}

function unrecorded(options: {
  repository: string;
  slug: string;
  spec?: string;
  plan?: string;
  tasks?: string;
}): ChangeRow {
  return {
    id: `${options.repository}/${options.slug}`,
    ticket: null,
    repository: options.repository,
    slug: options.slug,
    statuses: {
      spec: options.spec ?? "draft",
      plan: options.plan ?? "missing",
      tasks: options.tasks ?? "missing",
    },
    blockedBy: [],
    source: { type: "unrecorded", folder: `/tmp/nautilus-bridge/${options.repository}/${options.slug}` },
  };
}

// A daily-file line of the event at the time.
function logRecord(time: string, event: WatchEvent): string {
  return JSON.stringify(toRecord(event, new Date(time)));
}

function state(overrides: Partial<ViewState> = {}): ViewState {
  const records = overrides.records ?? [];
  return {
    screen: "list",
    watcher: { status: "off" },
    delegationPaused: false,
    delegationPauseRunning: false,
    logLines: [],
    viewerNotices: [],
    logDay: "today",
    logChangeId: null,
    logChangeFilter: null,
    logProblemsOnly: false,
    logDate: "2026-11-17",
    logExists: false,
    logReturn: "list",
    settingsReturn: "list",
    settingsRow: 0,
    logScroll: 0,
    records,
    showAll: false,
    filter: "",
    filterEditing: false,
    selectedId: visibleRows({ records, showAll: false, filter: "" } as ViewState)[0]?.id ?? null,
    documentKind: "spec",
    documentText: "",
    documentFor: null,
    scroll: 0,
    raw: false,
    pan: 0,
    layout: (overrides.width ?? 80) >= 100 ? "split" : "single",
    width: 80,
    height: 12,
    color: false,
    ...overrides,
  };
}

// Draws a viewer screen as the terminal shows it, one line per row.
function screen(component: (props: { state: ViewState }) => React.ReactElement): (current: ViewState) => string[] {
  return (current) => renderLines(h(component, { state: current }), current.width, Math.max(1, current.height));
}

const renderSplit = screen(SplitScreen);
const renderList = screen(ListScreen);
const renderReader = screen(ReaderScreen);
const renderLog = screen(LogScreen);

// Draws the screen for the state: the log, split, list, or reader.
const render = screen(ViewerScreen);

function plain(text: string): string {
  return text.replace(/\u001b\[[0-9;]*m/g, "");
}

// A screen line without styles, its panel's side borders, and trailing spaces.
function inside(line: string): string {
  return plain(line).replace(/^│/, "").replace(/ *│$/, "").trimEnd();
}

test("view arguments reject removed watcher settings and keep no-watch", () => {
  assert.deepEqual(parseViewArguments([]), { noWatch: false });
  assert.deepEqual(parseViewArguments(["--no-watch"]), { noWatch: true });
  assert.deepEqual(parseViewArguments(["--help"]), { help: true });
  for (const args of [["--interval", "120"], ["--max-agents", "2"], ["--max-reviews", "2"], ["--bogus"]]) {
    const parsed = parseViewArguments(args);
    assert.ok("error" in parsed, args.join(" "));
    if (args[0] !== "--bogus") assert.match(parsed.error, /bridge settings/);
  }
  assert.match(viewUsage(), /--no-watch/);
  assert.doesNotMatch(viewUsage(), /--interval|--max-agents|--max-reviews/);
  assert.match(viewUsage(), /press w on the log screen to start or stop it/);
  assert.match(viewUsage(), /Press , for the settings screen/);
  assert.match(viewUsage(), /r resets it to its default/);
  assert.match(viewUsage(), /Each change runs\nbridge settings/);
});

test("an empty Logbook shows the empty list state", () => {
  const lines = renderList(state()).map(plain);
  assert.match(lines.join("\n"), /No changes match\./);
  assert.match(lines.at(-1) ?? "", /q/);
});

test("visible rows group by repository and sort by change ID", () => {
  const records = [
    record({ id: "NBR-0002", repository: "zeta", slug: "second" }),
    record({ id: "NCH-0002", repository: "alpha", slug: "second" }),
    record({ id: "NBR-0001", repository: "zeta", slug: "first" }),
    record({ id: "NCH-0001", repository: "alpha", slug: "first" }),
  ];
  assert.deepEqual(
    visibleRows(state({ records })).map(({ repository, id }) => `${repository}/${id}`),
    ["alpha/NCH-0001", "alpha/NCH-0002", "zeta/NBR-0001", "zeta/NBR-0002"],
  );
});

test("open rows hide done and abandoned specifications until toggled", () => {
  const records = [
    record({ id: "NBR-0001", repository: "repo", slug: "open", spec: "approved" }),
    record({ id: "NBR-0002", repository: "repo", slug: "done", spec: "done" }),
    record({ id: "NBR-0003", repository: "repo", slug: "abandoned", spec: "abandoned" }),
  ];
  const initial = state({ records });
  assert.deepEqual(
    visibleRows(initial).map(({ id }) => id),
    ["NBR-0001"],
  );
  const toggled = handleKey(initial, "a").state;
  assert.equal(toggled.showAll, true);
  assert.deepEqual(
    visibleRows(toggled).map(({ id }) => id),
    ["NBR-0001", "NBR-0002", "NBR-0003"],
  );
  assert.deepEqual(
    visibleRows(handleKey(toggled, "a").state).map(({ id }) => id),
    ["NBR-0001"],
  );
  const selectedClosed = state({ records, showAll: true, selectedId: "NBR-0003" });
  assert.equal(handleKey(selectedClosed, "a").state.selectedId, "NBR-0001");
});

test("the filter matches ID, slug, repository, and ticket without case sensitivity", () => {
  const records = [
    record({ id: "NBR-0001", repository: "orchid", slug: "warm-start", ticket: "ABC-12345" }),
    record({ id: "NCH-0002", repository: "coral", slug: "fast-path", ticket: "OPS-88" }),
  ];
  for (const [filter, expected] of [
    ["nbr-0001", "NBR-0001"],
    ["WARM", "NBR-0001"],
    ["ORCHID", "NBR-0001"],
    ["abc-12345", "NBR-0001"],
    ["fast-path", "NCH-0002"],
  ]) {
    assert.deepEqual(
      visibleRows(state({ records, filter })).map(({ id }) => id),
      [expected],
    );
  }
});

test("slash edits a filter, Enter keeps it, and Escape clears it", () => {
  const records = [
    record({ id: "NBR-0001", repository: "repo", slug: "first" }),
    record({ id: "NBR-0002", repository: "repo", slug: "second" }),
  ];
  let current = handleKey(state({ records }), "/").state;
  assert.equal(current.filterEditing, true);
  for (const character of "SECOND") current = handleKey(current, character).state;
  current = handleKey(current, "enter").state;
  assert.equal(current.filterEditing, false);
  assert.equal(current.filter, "SECOND");
  assert.deepEqual(
    visibleRows(current).map(({ id }) => id),
    ["NBR-0002"],
  );
  current = handleKey(current, "escape").state;
  assert.equal(current.filter, "");
  assert.equal(current.filterEditing, false);
  assert.equal(visibleRows(current).length, 2);
});

test("list navigation stops at both ends and Enter and q return effects", () => {
  const records = [
    record({ id: "NBR-0001", repository: "repo", slug: "first" }),
    record({ id: "NBR-0002", repository: "repo", slug: "second" }),
  ];
  let current = state({ records, selectedId: "NBR-0001" });
  assert.equal(handleKey(current, "up").state.selectedId, "NBR-0001");
  current = handleKey(current, "j").state;
  assert.equal(current.selectedId, "NBR-0002");
  assert.equal(handleKey(current, "down").state.selectedId, "NBR-0002");
  current = handleKey(current, "k").state;
  assert.equal(current.selectedId, "NBR-0001");
  const opened = handleKey(current, "enter");
  assert.equal(opened.state.screen, "reader");
  assert.deepEqual(opened.effect, { type: "load-document", changeId: "NBR-0001", documentKind: "spec" });
  assert.deepEqual(handleKey(current, "q").effect, { type: "quit" });
});

test("s requests one sync outside filters and leaves other keys available", () => {
  const records = [
    record({ id: "NBR-0001", repository: "repo", slug: "first" }),
    record({ id: "NBR-0002", repository: "repo", slug: "second" }),
  ];
  const list = state({ records, selectedId: "NBR-0001" });
  const syncing = handleKey(list, "s");
  assert.equal(syncing.state.syncing, true);
  assert.deepEqual(syncing.effect, { type: "force-sync" });
  assert.deepEqual(handleKey(syncing.state, "s"), { state: syncing.state });
  assert.equal(handleKey(syncing.state, "j").state.selectedId, "NBR-0002");

  const editing = handleKey(state({ filterEditing: true }), "s");
  assert.equal(editing.state.filter, "s");
  assert.equal(editing.effect, undefined);

  const reader = handleKey(state({ screen: "reader", syncing: false }), "s");
  assert.equal(reader.state.syncing, true);
  assert.deepEqual(reader.effect, { type: "force-sync" });
});

test("reader keys switch documents, scroll, and return to the same selection", () => {
  const current = state({
    screen: "reader",
    selectedId: "NBR-0001",
    documentText: Array.from({ length: 60 }, (_, index) => `Line ${index + 1}`).join("\n"),
    height: 9,
  });
  for (const [key, documentKind] of [
    ["1", "spec"],
    ["2", "plan"],
    ["3", "tasks"],
  ] as const) {
    const result = handleKey(current, key);
    assert.equal(result.state.documentKind, documentKind);
    assert.deepEqual(result.effect, { type: "load-document", changeId: "NBR-0001", documentKind });
  }
  assert.equal(handleKey(current, "down").state.scroll, 1);
  assert.equal(handleKey(current, "j").state.scroll, 1);
  assert.equal(handleKey(current, "k").state.scroll, 0);
  assert.ok(handleKey(current, "pagedown").state.scroll > 0);
  assert.equal(handleKey({ ...current, scroll: 5 }, "pageup").state.scroll, 0);
  assert.equal(handleKey({ ...current, scroll: 5 }, "g").state.scroll, 0);
  const last = handleKey(current, "G").state;
  assert.ok(last.scroll > 0);
  assert.equal(handleKey(last, "G").state.scroll, last.scroll);
  for (const key of ["escape", "q"]) {
    const result = handleKey(current, key);
    assert.equal(result.state.screen, "list");
    assert.equal(result.state.selectedId, "NBR-0001");
  }
});

test("r does nothing on the list, the reader, and the log, and still types in the filter", () => {
  for (const width of [80, 120]) {
    for (const screen of ["list", "reader", "log"] as const) {
      const current = state({ screen, width });
      const result = handleKey(current, "r");
      assert.deepEqual(result.state, withLayout(current), `${screen} at ${width}`);
      assert.equal(result.effect, undefined, `${screen} at ${width}`);
    }
  }
  const editing = handleKey(state({ filterEditing: true }), "r");
  assert.equal(editing.state.filter, "r");
  assert.equal(editing.state.screen, "list");
  assert.equal(editing.effect, undefined);
});

test("s forces a sync from the list and the reader", () => {
  assert.deepEqual(handleKey(state({ screen: "list" }), "s").effect, { type: "force-sync" });
  assert.deepEqual(handleKey(state({ screen: "reader" }), "s").effect, { type: "force-sync" });
});

test("brackets request the previous and next watcher log day", () => {
  assert.deepEqual(handleKey(state({ screen: "log" }), "[").effect, { type: "load-log", step: -1 });
  assert.deepEqual(handleKey(state({ screen: "log" }), "]").effect, { type: "load-log", step: 1 });
});

test("l opens the log from list and reader, and Esc or l returns to the origin", () => {
  for (const screen of ["list", "reader"] as const) {
    const current = state({ screen, logDate: "2026-11-17" });
    const opened = handleKey(current, "l");
    assert.equal(opened.state.screen, "log");
    assert.equal(opened.state.logReturn, screen);
    assert.deepEqual(opened.effect, { type: "load-log" });
    for (const key of ["escape", "l"]) assert.equal(handleKey(opened.state, key).state.screen, screen);
  }
  const editing = handleKey(state({ filterEditing: true }), "l").state;
  assert.equal(editing.filter, "l");
  assert.equal(editing.screen, "list");
});

test(", opens settings from list, reader, and log, and Esc or q returns to the origin unchanged", () => {
  const records = ["NBR-0001", "NBR-0002"].map((id) => record({ id, repository: "nautilus-bridge", slug: id }));
  for (const width of [80, 120]) {
    for (const screen of ["list", "reader", "log"] as const) {
      const current = withLayout(
        state({ screen, width, records, selectedId: "NBR-0002", scroll: 3, logScroll: 2, logReturn: "reader" }),
      );
      const opened = handleKey(current, ",");
      assert.equal(opened.state.screen, "settings", `${screen} at ${width}`);
      assert.equal(opened.state.settingsReturn, screen);
      assert.deepEqual(opened.effect, { type: "load-settings" });
      for (const key of ["escape", "q", "Q"]) {
        const back = handleKey(opened.state, key);
        assert.equal(back.effect, undefined);
        assert.deepEqual(withoutSettings(back.state), withoutSettings(current), `${key} back to ${screen} at ${width}`);
      }
    }
  }
});

// The viewer state without the settings screen's own fields.
function withoutSettings(value: ViewState): Partial<ViewState> {
  const rest: Partial<ViewState> = { ...value };
  for (const key of Object.keys(rest) as Array<keyof ViewState>) if (key.startsWith("settings")) delete rest[key];
  return rest;
}

test(", while typing the list filter is filter text", () => {
  const result = handleKey(state({ filter: "a", filterEditing: true }), ",");
  assert.equal(result.state.screen, "list");
  assert.equal(result.state.filter, "a,");
  assert.equal(result.effect, undefined);
});

test("a log opened from the reader keeps its return after a settings visit", () => {
  const log = handleKey(state({ screen: "reader" }), "l").state;
  const settings = handleKey(log, ",").state;
  const back = handleKey(settings, "escape").state;
  assert.equal(back.screen, "log");
  assert.equal(handleKey(back, "escape").state.screen, "reader");
});

// A `bridge settings --json` report with every value at its default.
function settingsReport(overrides: Partial<SettingsReport> = {}): SettingsReport {
  return {
    ok: true,
    path: "/config/nautilus-bridge/settings.json",
    machine: "box-1",
    trust_repository: false,
    deck: null,
    max_agents: 2,
    max_agents_default: true,
    max_reviews: 1,
    max_reviews_default: true,
    interval: 300,
    interval_default: true,
    harness_type: "claude",
    harness_type_default: true,
    harness_model: "default",
    harness_model_default: true,
    delegate_untargeted: false,
    delegate_untargeted_default: true,
    changed: false,
    warnings: [],
    ...overrides,
  };
}

const SETTINGS_MODELS = { claude: ["default", "opus", "sonnet", "haiku"], pi: ["default"], copilot: ["default"] };

function settingsState(overrides: Partial<ViewState> = {}): ViewState {
  return state({ screen: "settings", settings: settingsReport(), settingsModels: SETTINGS_MODELS, ...overrides });
}

test("j/k and the arrows select a settings row and stop at the ends", () => {
  let current = settingsState();
  for (const key of ["j", "down", "j", "j", "j", "j", "j"]) current = handleKey(current, key).state;
  assert.equal(current.settingsRow, 5);
  for (const key of ["k", "up", "K"]) current = handleKey(current, key).state;
  assert.equal(current.settingsRow, 2);
  current = handleKey(current, "k").state;
  for (const key of ["k", "k"]) current = handleKey(current, key).state;
  assert.equal(current.settingsRow, 0);
});

test("Enter on a number row opens a digits-only input, and Esc cancels it with no effect", () => {
  for (const settingsRow of [0, 1, 2]) {
    let result = handleKey(settingsState({ settingsRow }), "enter");
    assert.equal(result.effect, undefined);
    assert.equal(result.state.settingsEdit?.kind, "number");
    for (const key of ["1", "a", "2", "x", "0", "backspace", "5"]) {
      result = handleKey(result.state, key);
      assert.equal(result.effect, undefined);
    }
    assert.deepEqual(result.state.settingsEdit, {
      kind: "number",
      setting: ["maxAgents", "maxReviews", "interval"][settingsRow],
      text: "125",
    });
    const cancelled = handleKey(result.state, "escape");
    assert.equal(cancelled.effect, undefined);
    assert.equal(cancelled.state.settingsEdit, undefined);
    assert.equal(cancelled.state.screen, "settings");
  }
});

test("Enter on harness type or model offers only the allowed values", () => {
  const type = handleKey(settingsState({ settingsRow: 3 }), "enter").state.settingsEdit;
  assert.deepEqual(type, { kind: "choice", setting: "harnessType", options: ["claude", "pi", "copilot"], index: 0 });
  const claude = handleKey(settingsState({ settingsRow: 4 }), "enter").state.settingsEdit;
  assert.deepEqual(claude, { kind: "choice", setting: "harnessModel", options: SETTINGS_MODELS.claude, index: 0 });
  const pi = settingsState({ settingsRow: 4, settings: settingsReport({ harness_type: "pi" }) });
  const piEdit = handleKey(pi, "enter").state.settingsEdit;
  assert.deepEqual(piEdit, { kind: "choice", setting: "harnessModel", options: ["default"], index: 0 });

  let current = handleKey(settingsState({ settingsRow: 4 }), "enter").state;
  for (const key of ["j", "down", "j", "j", "j"]) current = handleKey(current, key).state;
  assert.equal(current.settingsEdit?.kind === "choice" && current.settingsEdit.index, 3);
  current = handleKey(current, "k").state;
  assert.equal(current.settingsEdit?.kind === "choice" && current.settingsEdit.index, 2);
  const cancelled = handleKey(current, "escape");
  assert.equal(cancelled.effect, undefined);
  assert.equal(cancelled.state.settingsEdit, undefined);
});

test("the model choice comes from harnessModels() when the viewer has not read it", () => {
  const edit = handleKey(state({ screen: "settings", settings: settingsReport(), settingsRow: 4 }), "enter").state
    .settingsEdit;
  assert.deepEqual(edit?.kind === "choice" && edit.options, harnessModels().models.claude);
});

test("Enter starts no edit before the settings are read", () => {
  const result = handleKey(state({ screen: "settings" }), "enter");
  assert.equal(result.state.settingsEdit, undefined);
  assert.equal(result.effect, undefined);
});

// Presses the keys in order and returns the last result.
function pressKeys(current: ViewState, keys: string[]) {
  let result = { state: current } as ReturnType<typeof handleKey>;
  for (const key of keys) result = handleKey(result.state, key);
  return result;
}

test("confirming an edit gives one change-setting effect with the row's flag", () => {
  const cases: Array<[number, string[], string[]]> = [
    [0, ["enter", "3", "enter"], ["--max-agents", "3"]],
    [1, ["enter", "2", "enter"], ["--max-reviews", "2"]],
    [2, ["enter", "1", "2", "0", "enter"], ["--interval", "120"]],
    [3, ["enter", "j", "enter"], ["--harness-type", "pi"]],
    [4, ["enter", "j", "enter"], ["--model", "opus"]],
    [5, ["enter", "j", "enter"], ["--delegate-untargeted", "on"]],
  ];
  for (const [settingsRow, keys, flags] of cases) {
    const result = pressKeys(settingsState({ settingsRow }), keys);
    assert.deepEqual(result.effect, { type: "change-setting", flags });
    assert.equal(result.state.settingsEdit, undefined);
    assert.equal(result.state.settingsRunning, true);
  }
});

test("Enter on an empty number input runs nothing", () => {
  const result = pressKeys(settingsState({ settingsRow: 2 }), ["enter", "enter"]);
  assert.equal(result.effect, undefined);
  assert.equal(result.state.settingsEdit, undefined);
});

test("r resets the selected setting with default, and delegate untargeted with off", () => {
  const flags = ["--max-agents", "--max-reviews", "--interval", "--harness-type", "--model"];
  for (const [settingsRow, flag] of flags.entries()) {
    const result = handleKey(settingsState({ settingsRow }), "r");
    assert.deepEqual(result.effect, { type: "change-setting", flags: [flag, "default"] });
  }
  const untargeted = handleKey(
    settingsState({ settingsRow: 5, settings: settingsReport({ delegate_untargeted: true }) }),
    "r",
  );
  assert.deepEqual(untargeted.effect, { type: "change-setting", flags: ["--delegate-untargeted", "off"] });
});

test("Enter on delegate untargeted offers off and on with the current value selected", () => {
  const off = handleKey(settingsState({ settingsRow: 5 }), "enter").state.settingsEdit;
  assert.deepEqual(off, { kind: "choice", setting: "delegateUntargeted", options: ["off", "on"], index: 0 });
  const on = handleKey(
    settingsState({ settingsRow: 5, settings: settingsReport({ delegate_untargeted: true }) }),
    "enter",
  ).state.settingsEdit;
  assert.deepEqual(on, { kind: "choice", setting: "delegateUntargeted", options: ["off", "on"], index: 1 });
  const back = pressKeys(settingsState({ settingsRow: 5, settings: settingsReport({ delegate_untargeted: true }) }), [
    "enter",
    "k",
    "enter",
  ]);
  assert.deepEqual(back.effect, { type: "change-setting", flags: ["--delegate-untargeted", "off"] });
});

test("a harness type that leaves the saved model invalid asks for a model and sends both flags", () => {
  const current = settingsState({ settingsRow: 3, settings: settingsReport({ harness_model: "opus" }) });
  const chosen = pressKeys(current, ["enter", "j", "enter"]);
  assert.equal(chosen.effect, undefined);
  assert.deepEqual(chosen.state.settingsEdit, {
    kind: "model-for-type",
    harnessType: "pi",
    options: ["default"],
    index: 0,
  });
  const confirmed = handleKey(chosen.state, "enter");
  assert.deepEqual(confirmed.effect, {
    type: "change-setting",
    flags: ["--harness-type", "pi", "--model", "default"],
  });
  const cancelled = handleKey(chosen.state, "escape");
  assert.equal(cancelled.effect, undefined);
  assert.equal(cancelled.state.settingsEdit, undefined);
});

test("no settings change starts while a bridge settings call runs", () => {
  const running = settingsState({ settingsRunning: true });
  assert.equal(handleKey(running, "r").effect, undefined);
  assert.equal(handleKey(running, "enter").state.settingsEdit, undefined);
});

test("w toggles the watcher only on the log screen", () => {
  const log = handleKey(state({ screen: "log" }), "w");
  assert.equal(log.state.screen, "log");
  assert.deepEqual(log.effect, { type: "toggle-watcher" });

  for (const width of [80, 120]) {
    for (const screen of ["list", "reader"] as const) {
      const current = state({ screen, width });
      const result = handleKey(current, "w");
      assert.equal(result.state.screen, screen);
      assert.equal(result.effect, undefined, `${screen} at ${width}`);
    }
  }

  for (const width of [80, 120]) {
    const current = state({ screen: "list", width, filter: "abc", filterEditing: true });
    const result = handleKey(current, "w");
    assert.equal(result.state.filter, "abcw");
    assert.equal(result.effect, undefined);
  }
});

test("d toggles delegation only on the log screen and ignores a running child", () => {
  for (const watcher of [{ status: "on" } as const, { status: "off" } as const]) {
    for (const delegationPaused of [false, true]) {
      const current = state({ screen: "log", watcher, delegationPaused });
      const result = handleKey(current, "d");
      assert.deepEqual(result.effect, { type: "toggle-delegation", paused: delegationPaused });
      assert.equal(result.state.delegationPauseRunning, true);
      const whileRunning = handleKey(result.state, "d");
      assert.equal(whileRunning.effect, undefined);
      assert.equal(whileRunning.state.delegationPauseRunning, true);
    }
  }
  for (const screen of ["list", "reader"] as const) {
    const result = handleKey(state({ screen }), "d");
    assert.equal(result.effect, undefined, screen);
  }
});

test("log scrolling follows new lines at the end and clamps when the log gets shorter", () => {
  const lines = Array.from({ length: 10 }, (_, index) => `line ${index}`);
  const current = state({
    screen: "log",
    width: 40,
    height: 9,
    logDate: "2026-11-17",
    logExists: true,
    logLines: lines,
    logScroll: 5,
  });
  // Nine rows: the tab bar, the log's strip, six log rows, and the status bar.
  const atEnd = applyLog(current, "2026-11-17", [...lines, "line 10", "line 11"].join("\n"));
  assert.equal(atEnd.logScroll, 6);
  const scrolled = applyLog({ ...current, logScroll: 2 }, "2026-11-17", [...lines, "line 10"].join("\n"));
  assert.equal(scrolled.logScroll, 2);
  const shorter = applyLog({ ...current, logScroll: 5 }, "2026-11-18", "one line");
  assert.equal(shorter.logScroll, 0);
  assert.equal(shorter.logDate, "2026-11-18");
});

test("c and e filter log lines, combine, and show the active filters", () => {
  const records = [
    record({ id: "NBR-0047", repository: "repo", slug: "first" }),
    record({ id: "NBR-0002", repository: "repo", slug: "second" }),
  ];
  const opened = handleKey(state({ records, selectedId: "NBR-0047" }), "l").state;
  assert.equal(opened.logChangeId, "NBR-0047");
  assert.equal(opened.logChangeFilter, null);
  assert.equal(opened.logProblemsOnly, false);
  const current = {
    ...opened,
    width: 120,
    logExists: true,
    logDate: "2026-11-24",
    logLines: [
      logRecord("2026-11-24T20:27:36Z", watchEvent.delegated("NBR-0047", "feat/x", "pi")),
      logRecord("2026-11-24T20:27:37Z", watchEvent.changeError("NBR-0047", "delegation failed")),
      logRecord("2026-11-24T20:27:38Z", watchEvent.changeSkipped("NBR-0002", "pi is not installed")),
      "plain line without a parsed subject",
    ],
    viewerNotices: [{ time: "2026-11-24T20:27:39.000Z", tone: "danger" as const, text: "pause failed" }],
  };
  const output = (value: ViewState) => renderLog(value).map(plain).join("\n");

  const changeOnly = handleKey({ ...current, selectedId: "NBR-0002" }, "c").state;
  assert.equal(changeOnly.logChangeFilter, "NBR-0047");
  assert.match(output(changeOnly), /\[delegated\] NBR-0047/);
  assert.match(output(changeOnly), /\[error\] NBR-0047/);
  assert.doesNotMatch(output(changeOnly), /\[skipped\] NBR-0002|viewer pause failed|plain line/);
  assert.match(output(changeOnly), /NBR-0047/);

  const both = handleKey(changeOnly, "e").state;
  assert.equal(both.logProblemsOnly, true);
  assert.match(output(both), /NBR-0047 · problems/);
  assert.doesNotMatch(output(both), /\[delegated\] NBR-0047/);
  assert.match(output(both), /\[error\] NBR-0047/);
  assert.doesNotMatch(output(both), /\[skipped\] NBR-0002|viewer pause failed/);

  const problems = handleKey(both, "c").state;
  assert.equal(problems.logChangeFilter, null);
  assert.match(output(problems), /\[skipped\] NBR-0002/);
  assert.match(output(problems), /\[error\] viewer pause failed/);
  const all = handleKey(problems, "e").state;
  assert.equal(all.logProblemsOnly, false);
  assert.match(output(all), /plain line/);

  const noMatch = {
    ...current,
    logChangeFilter: "NBR-0047",
    logProblemsOnly: true,
    logLines: [current.logLines[2]],
    viewerNotices: [],
  };
  assert.match(output(noMatch), /No lines match the filter for 2026-11-24\./);
  const noSelection = handleKey(state({ screen: "log" }), "c");
  assert.equal(noSelection.state.logChangeFilter, null);
  assert.equal(noSelection.effect, undefined);
});

test("log filters stay on while stepping days and keep the scroll position valid", () => {
  const lines = (count: number) =>
    Array.from({ length: count }, (_, index) =>
      logRecord(
        `2026-11-24T20:27:${String(index).padStart(2, "0")}Z`,
        watchEvent.changeSkipped("NBR-0047", `item ${index}`),
      ),
    );
  const current = state({
    screen: "log",
    width: 40,
    height: 9,
    logDate: "2026-11-24",
    logExists: true,
    logLines: lines(10),
    logChangeId: "NBR-0047",
    logChangeFilter: "NBR-0047",
    logProblemsOnly: true,
  });
  const end = handleKey(current, "G").state;
  assert.ok(end.logScroll > 0);
  const later = applyLog(end, "2026-11-25", lines(12).join("\n"));
  assert.equal(later.logScroll, handleKey(later, "G").state.logScroll);
  assert.equal(later.logChangeFilter, "NBR-0047");
  assert.equal(later.logProblemsOnly, true);

  const middle = applyLog({ ...current, logScroll: 2 }, "2026-11-25", lines(1).join("\n"));
  assert.equal(middle.logScroll, 0);
  const step = handleKey(end, "[");
  assert.deepEqual(step.effect, { type: "load-log", step: -1 });
  assert.equal(step.state.logChangeFilter, "NBR-0047");
  assert.equal(step.state.logProblemsOnly, true);
});

test("viewer notices are merged by time, filtered, and capped at 200", () => {
  let current = state({
    screen: "log",
    logDay: "today",
    logDate: "2026-11-24",
    logExists: true,
    logLines: [logRecord("2026-11-24T10:00:00Z", watchEvent.stopped())],
  });
  current = addViewerNotice(current, { time: "2026-11-24T11:00:00.000Z", tone: "danger", text: "late failure" });
  current = addViewerNotice(current, { time: "2026-11-24T09:00:00.000Z", tone: "neutral", text: "early notice" });
  current = addViewerNotice(current, { time: "2026-11-24T10:00:00.000Z", tone: "neutral", text: "same time" });
  const output = renderLog(current).map(plain).join("\n");
  const earlier = output.indexOf("[notice] viewer early notice");
  const watcher = output.indexOf("[stopped] watch");
  const equalTimeNotice = output.indexOf("[notice] viewer same time");
  const failure = output.indexOf("[error] viewer late failure");
  assert.ok(earlier >= 0 && earlier < watcher);
  assert.ok(watcher < equalTimeNotice && equalTimeNotice < failure);

  const oldDay = renderLog({ ...current, logDay: "2026-11-23", logDate: "2026-11-23" })
    .map(plain)
    .join("\n");
  assert.doesNotMatch(oldDay, /viewer early notice|viewer late failure/);
  const changeOnly = renderLog({ ...current, logChangeFilter: "NBR-0047" })
    .map(plain)
    .join("\n");
  assert.doesNotMatch(changeOnly, /viewer early notice|viewer late failure/);
  const errorsOnly = renderLog({ ...current, logProblemsOnly: true })
    .map(plain)
    .join("\n");
  assert.match(errorsOnly, /\[error\] viewer late failure/);
  assert.doesNotMatch(errorsOnly, /viewer early notice|same time/);
  assert.equal(current.logLines.length, 1);

  let capped = state({ viewerNotices: [] });
  const start = Date.parse("2026-11-24T00:00:00.000Z");
  for (let index = 0; index < 201; index += 1) {
    capped = addViewerNotice(capped, {
      time: new Date(start + index * 1_000).toISOString(),
      tone: "neutral",
      text: `notice ${index}`,
    });
  }
  assert.equal(capped.viewerNotices?.length, 200);
  assert.equal(capped.viewerNotices?.[0].text, "notice 1");
  assert.equal(capped.viewerNotices?.at(-1)?.text, "notice 200");
});

test("log rendering shows the day, wrapped lines, a missing-file message, and watcher errors", () => {
  const long = "a".repeat(120);
  const current = state({
    screen: "log",
    width: 80,
    height: 12,
    logDate: "2026-11-17",
    logExists: true,
    logLines: [long],
  });
  const rendered = renderLog(current).map(plain).join("\n");
  assert.match(rendered, /Watcher log 2026-11-17/);
  assert.equal(rendered.split("a".repeat(76)).length > 1, true);

  const missing = renderLog({ ...current, logExists: false, logLines: [] })
    .map(plain)
    .join("\n");
  assert.match(missing, /No watcher log for 2026-11-17 yet\./);
  const failed = renderLog({ ...current, watcher: { status: "error", reason: "no login" } })
    .map(plain)
    .join("\n");
  assert.match(failed, /Watcher stopped on error: no login/);
});

test("at 160 and 80 columns the log screen sits one row below the tab bar", () => {
  for (const width of [160, 80]) {
    const log = renderLog(
      state({
        screen: "log",
        width,
        height: 24,
        logDate: "2026-11-17",
        logExists: true,
        logLines: ["first entry", "second entry"],
      }),
    ).map(plain);
    assert.match(log[0], /^ Changes +\[l Log\] +, Settings *$/);
    assert.match(log[1], /^ Watcher log 2026-11-17 +\[watcher off\]$/);
    assert.deepEqual(log.slice(2, 4).map(inside), [" first entry", " second entry"]);
    assert.doesNotMatch(log.join("\n"), /[╭╮╰╯│─]/);
    assert.match(log[23], /Esc\/l back +\[watcher off\]/);
  }
});

test("a log record splits into time, event label from its name, the rest, and tone; other lines stay whole", () => {
  assert.deepEqual(
    parseLogEntry(
      logRecord("2026-11-24T20:27:36Z", watchEvent.changeMerged("NBR-0069", "https://example.test/pull/71")),
    ),
    {
      time: "20:27:36",
      subject: "NBR-0069",
      event: "merged",
      rest: "https://example.test/pull/71, marked done",
      tone: "success",
      severity: "INFO",
    },
  );
  assert.deepEqual(
    parseLogEntry(logRecord("2026-11-24T20:27:27Z", watchEvent.startupWarning("glab is not available"))),
    {
      time: "20:27:27",
      subject: "watch",
      event: "warning",
      rest: "glab is not available",
      tone: "warning",
      severity: "WARN",
    },
  );
  assert.deepEqual(parseLogEntry(logRecord("2026-11-24T20:27:27Z", watchEvent.stopped())), {
    time: "20:27:27",
    subject: "watch",
    event: "stopped",
    rest: "",
    tone: "neutral",
    severity: "INFO",
  });
  assert.equal(parseLogEntry("2026-11-24T20:27:27Z watch started"), null);
  assert.equal(parseLogEntry('{"Timestamp":'), null);
});

test("event names give the labels and tones the phrase table gave", () => {
  const sha = "abc1234def";
  const cases: Array<[WatchEvent, string, string]> = [
    [watchEvent.mergeRequestStatus("NBR-0047", "https://example.test/pull/53", "draft"), "mr draft", "info"],
    [watchEvent.mergeRequestStatus("NBR-0047", "https://example.test/pull/53", "open"), "mr open", "info"],
    [watchEvent.mergeRequestStatus("NBR-0047", "https://example.test/pull/53", "closed"), "mr closed", "info"],
    [watchEvent.delegated("NBR-0047", "feat/x", "pi"), "delegated", "info"],
    [watchEvent.delegationPaused(), "delegation paused", "info"],
    [watchEvent.delegationResumed(), "delegation resumed", "info"],
    [watchEvent.reviewStarted("NBR-0047", sha), "review started", "info"],
    [watchEvent.reviewEnded("NBR-0047", "clean", sha), "review clean", "success"],
    [watchEvent.reviewEnded("NBR-0047", "findings", sha), "review findings", "warning"],
    [watchEvent.reviewEnded("NBR-0047", "incomplete", sha), "review incomplete", "warning"],
    [watchEvent.lockTakeover(681583), "takeover", "warning"],
    [watchEvent.notClaimed("NBR-0037", "claim refused"), "not claimed", "warning"],
    [watchEvent.cleanupSkipped("another watcher is active"), "cleanup skipped", "neutral"],
    [watchEvent.changeSkipped("NBR-0052", "pi is not installed"), "skipped", "warning"],
    [watchEvent.hostSkipped("NBR-0052", "github.com", "down"), "skipped", "warning"],
    [watchEvent.changeMerged("NBR-0023", "https://example.test/pull/5"), "merged", "success"],
    [watchEvent.cleanupKept("NBR-0037", "/tmp/change", "the branch is checked out"), "kept", "neutral"],
    [watchEvent.cleanupKeptLocal("NBR-0037", "main", "could not fetch"), "kept local", "warning"],
    [watchEvent.cleanupWarning("NBR-0037", "kept local main: dirty"), "kept local", "warning"],
    [watchEvent.branchWarning("NBR-0037", "kept local main: dirty"), "kept local", "warning"],
    [watchEvent.cleanupDone("NBR-0037", "/tmp/nautilus-bridge/change"), "cleaned up", "success"],
    [
      watchEvent.retrying("watcher", "failed refresh", 1, 60_000, new Date("2026-11-24T20:28:36Z")),
      "retrying",
      "warning",
    ],
    [watchEvent.startupWarning("missing command"), "warning", "warning"],
    [watchEvent.versionChanged("2.8.3", "2.8.4"), "warning", "warning"],
    [watchEvent.recovered({ change: "NBR-0023" }, 3), "recovered", "success"],
    [watchEvent.changeError("NBR-0023", "failed refresh"), "error", "danger"],
    [watchEvent.delegationFailed("NBR-0023", "pane failed"), "error", "danger"],
    [watchEvent.stoppedError("failed"), "stopped", "danger"],
    [watchEvent.stopped(), "stopped", "neutral"],
    [
      watchEvent.started({
        mode: "once",
        machine: "m",
        processId: 1,
        backend: "hc",
        backendName: "herdr-core",
        backendFromOption: false,
        delegateUntargeted: false,
      }),
      "started",
      "neutral",
    ],
    [watchEvent.claimStale("NBR-0047"), "claimed for 24 h", "warning"],
    [watchEvent.waiting("NBR-0047", "blocked by NLO-0011 (approved)"), "waiting", "neutral"],
  ];
  const lines = cases.map(([event, label, tone]) => {
    const line = logRecord("2026-11-24T20:27:36Z", event);
    const parsed = parseLogEntry(line);
    assert.ok(parsed, event.name);
    assert.equal(parsed.event, label, event.name);
    assert.equal(parsed.tone, tone, event.name);
    return line;
  });
  const output = renderLog(state({ screen: "log", width: 100, logExists: true, logLines: [lines[0]] }))
    .map(plain)
    .join("\n");
  assert.match(output, /\[mr draft\] NBR-0047 https:\/\/example\.test\/pull\/53/);

  const unknown = (severity: string) =>
    parseLogEntry(
      JSON.stringify({
        Timestamp: "2026-11-24T20:27:36Z",
        SeverityText: severity,
        SeverityNumber: 13,
        Body: "frobbed x",
        Attributes: { "event.name": "bridge.watch.frobbed", "change.id": "NBR-0001" },
      }),
    );
  assert.deepEqual(
    [unknown("INFO")?.event, unknown("INFO")?.tone, unknown("INFO")?.rest],
    ["event", "neutral", "frobbed x"],
  );
  assert.deepEqual([unknown("WARN")?.event, unknown("WARN")?.tone], ["event", "warning"]);
  assert.deepEqual([unknown("ERROR")?.event, unknown("ERROR")?.tone], ["event", "danger"]);
});

test("e keeps the WARN and ERROR events of a sample day, the same events the phrase table kept", () => {
  const day: Array<[WatchEvent, boolean]> = [
    [
      watchEvent.started({
        mode: "loop",
        interval: 300,
        maxAgents: 3,
        maxReviews: 1,
        delegationPaused: false,
        machine: "m",
        processId: 1,
        backend: "hc",
        backendName: "herdr-core",
        backendFromOption: false,
        delegateUntargeted: false,
      }),
      false,
    ],
    [watchEvent.toolUnavailable("glab", "not logged in", "hosts other than github.com", true), true],
    [watchEvent.changeMerged("NBR-0001", "https://x/pull/1"), false],
    [watchEvent.cleanupDone("NBR-0001", "/w/x"), false],
    [watchEvent.cleanupKept("NBR-0002", "/w/y", "uncommitted changes"), false],
    [watchEvent.cleanupKeptLocal("NBR-0002", "main", "could not fetch"), true],
    [watchEvent.mergeRequestStatus("NBR-0003", "https://x/pull/3", "open"), false],
    [watchEvent.waiting("NBR-0004", "blocked by NBR-0003 (approved)"), false],
    [watchEvent.changeSkipped("NBR-0005", "queued for macbook"), true],
    [watchEvent.notClaimed("NBR-0006", "claim held"), true],
    [watchEvent.delegated("NBR-0007", "feat/x", "claude"), false],
    [watchEvent.retrying({ host: "github.com" }, "gh timed out", 1, 300_000, new Date("2026-11-24T10:05:00Z")), true],
    [watchEvent.recovered({ host: "github.com" }, 1), false],
    [watchEvent.reviewStarted("NBR-0007", "abc1234"), false],
    [watchEvent.reviewEnded("NBR-0007", "findings", "abc1234"), true],
    [watchEvent.reviewEnded("NBR-0008", "clean", "abc1234"), false],
    [watchEvent.claimStale("NBR-0009"), true],
    [watchEvent.lockTakeover(42), true],
    [watchEvent.cleanupSkipped("hc does not answer"), false],
    [watchEvent.changeError("NBR-0010", "gh failed"), true],
    [watchEvent.stoppedError("gh failed"), true],
    [watchEvent.stopped(), false],
  ];
  const lines = day.map(([event], index) => logRecord(`2026-11-24T10:00:${String(index).padStart(2, "0")}Z`, event));
  const current = state({
    screen: "log",
    width: 200,
    height: 60,
    logExists: true,
    logDate: "2026-11-24",
    logLines: lines,
    logProblemsOnly: true,
  });
  const shown = renderLog(current)
    .map(plain)
    .filter((line) => / 10:00:\d{2} \[/.test(line))
    .map((line) => line.trim().slice(0, 8));
  assert.deepEqual(
    shown,
    day.flatMap(([, problem], index) => (problem ? [`10:00:${String(index).padStart(2, "0")}`] : [])),
  );
});

test("the log screen shows a dim time and a coloured event pill per line and plain other lines", () => {
  const logLines = [
    logRecord("2026-11-24T20:27:36Z", watchEvent.delegated("NBR-0070", "feat/x", "claude")),
    logRecord("2026-11-24T20:27:40Z", watchEvent.changeError("NBR-0070", "delegation failed after the claim")),
    "a line without a time",
  ];
  const lines = renderLog(
    state({ screen: "log", width: 100, height: 12, color: true, logExists: true, logLines, logDate: "2026-11-24" }),
  );
  const row = (text: string) => lines.find((line) => plain(line).includes(text)) ?? "";
  const delegated = row("delegated");
  assert.equal(plain(delegated).trimEnd(), " 20:27:36  delegated  NBR-0070 feat/x with harness type claude");
  assert.ok(stylesAt(delegated, "20:27:36")?.has(fg("subtext")));
  assert.ok(stylesAt(delegated, "delegated")?.has(bg("info")));
  assert.ok(stylesAt(row("error"), "error")?.has(bg("danger")));
  const other = row("a line without a time");
  assert.ok(
    styledChars(other)
      .slice(1)
      .every(
        ({ styles }) =>
          !styles.has(1) && [...styles].every((value) => value === bg("surface0") || value === fg("text")),
      ),
  );
  assert.ok(stylesAt(lines[1], "Watcher log 2026-11-24")?.has(fg("accent")));
  assert.ok(stylesAt(lines[1], "watcher off")?.has(bg("neutral")));
  const noColor = renderLog(
    state({ screen: "log", width: 100, height: 12, logExists: true, logLines, logDate: "2026-11-24" }),
  ).map(plain);
  assert.ok(
    noColor.includes(`${" 20:27:36 [delegated] NBR-0070 feat/x with harness type claude".padEnd(100)}`),
    noColor.join("\n"),
  );
  assert.ok(noColor.some((line) => line.trimEnd() === " a line without a time"));
});

test("the log help shows day, filters, watcher, and delegation keys at 100 columns", () => {
  const help = plain(renderLog(state({ screen: "log", width: 100 })).at(-1) ?? "");
  assert.match(help, /\[ \] day/);
  assert.match(help, /c change/);
  assert.match(help, /e problems/);
  assert.match(help, /w watcher/);
  assert.match(help, /d delegation/);
});

test("the foreign watcher notice is rendered and clears on the next key or exit", () => {
  const notice = "The watcher runs elsewhere; the viewer does not stop it.";
  const current = state({ screen: "log", logNotice: notice, width: 80 });
  assert.match(renderLog(current).map(plain).join("\n"), /The watcher runs elsewhere/);

  const next = handleKey(current, "down");
  assert.equal(next.state.logNotice, undefined);
  assert.doesNotMatch(renderLog(next.state).map(plain).join("\n"), /The watcher runs elsewhere/);

  const closed = handleKey(current, "escape");
  assert.equal(closed.state.screen, "list");
  assert.equal(closed.state.logNotice, undefined);
});

test("log keys scroll within the log and return to the saved screen", () => {
  const current = state({
    screen: "log",
    logReturn: "reader",
    width: 40,
    height: 8,
    logExists: true,
    logLines: Array.from({ length: 20 }, (_, index) => `line ${index}`),
  });
  assert.equal(handleKey(current, "down").state.logScroll, 1);
  assert.equal(handleKey(current, "pagedown").state.logScroll > 1, true);
  assert.equal(handleKey(current, "g").state.logScroll, 0);
  assert.equal(handleKey(current, "G").state.logScroll > 0, true);
  assert.equal(handleKey(current, "escape").state.screen, "reader");
});

test("horizontal arrows pan code in both layouts and leave prose wrapped", () => {
  const code = "x".repeat(120);
  const fence = "```";
  const documentText = `Prose stays wrapped on the left edge.\n\n${fence}ts\n${code}\n${fence}`;
  const single = state({ screen: "reader", width: 60, height: 14, documentText });
  const initial = renderReader(single).map(plain);
  const firstRight = handleKey(single, "right").state;
  assert.equal(firstRight.pan, 29);
  const panned = renderReader(firstRight).map(plain);
  assert.equal(
    panned.find((line) => line.includes("Prose stays")),
    initial.find((line) => line.includes("Prose stays")),
  );
  assert.ok(panned.some((line) => line.includes("‹") && line.includes("›") && !line.includes("←/→")));

  let atRight = firstRight;
  for (let index = 0; index < 10; index += 1) atRight = handleKey(atRight, "right").state;
  assert.equal(atRight.pan, 64);
  assert.equal(handleKey(atRight, "right").state.pan, 64);
  assert.equal(handleKey({ ...atRight, width: 80 }, "x").state.pan, 44);
  let atLeft = atRight;
  for (let index = 0; index < 10; index += 1) atLeft = handleKey(atLeft, "left").state;
  assert.equal(atLeft.pan, 0);
  assert.equal(handleKey(atLeft, "left").state.pan, 0);

  const split = state({
    screen: "reader",
    records: splitRecords(),
    width: 120,
    height: 30,
    documentText: `${fence}ts\n${"y".repeat(150)}\n${fence}`,
    documentFor: "NBR-0001",
  });
  const splitPanned = handleKey(split, "right").state;
  assert.equal(splitPanned.pan, 37);
  const splitOutput = render(splitPanned).map(plain).join("\n");
  assert.match(splitOutput, /‹.*›/);
});

test("m toggles raw Markdown, resets scroll, and stays set across documents and changes", () => {
  const fence = "```";
  const current = state({
    screen: "reader",
    width: 60,
    documentText: `# Source heading\n\nA **bold** sentence.\n\n${fence}ts\n${"x".repeat(120)}\n${fence}`,
    scroll: 4,
    pan: 10,
  });
  const raw = handleKey(current, "m").state;
  assert.equal(raw.raw, true);
  assert.equal(raw.scroll, 0);
  assert.equal(raw.pan, 10);
  const rawOutput = renderReader(raw).map(plain).join("\n");
  assert.match(rawOutput, /# Source heading/);
  assert.doesNotMatch(rawOutput, /◆ Source heading/);

  const rendered = handleKey(raw, "m").state;
  assert.equal(rendered.raw, false);
  assert.equal(rendered.scroll, 0);
  assert.match(renderReader(rendered).map(plain).join("\n"), /◆ Source heading/);
  assert.equal(handleKey({ ...raw, width: 80, pan: 100 }, "m").state.pan, 44);

  const rawAgain = handleKey(current, "m").state;
  const nextDocument = handleKey(rawAgain, "2").state;
  assert.equal(nextDocument.raw, true);
  assert.equal(nextDocument.pan, 0);

  const split = state({
    records: splitRecords(),
    width: 120,
    raw: true,
    pan: 17,
    screen: "list",
  });
  const nextChange = handleKey(split, "j").state;
  assert.equal(nextChange.raw, true);
  assert.equal(nextChange.pan, 0);

  const list = state({ records: splitRecords(), raw: true, pan: 12, width: 60 });
  const entered = handleKey(list, "enter").state;
  assert.equal(entered.raw, true);
  assert.equal(entered.pan, 0);
});

test("raw mode ignores pan keys and list focus ignores pan and raw keys", () => {
  const reader = state({ screen: "reader", raw: true, pan: 12, documentText: "raw text" });
  assert.equal(handleKey(reader, "right").state.pan, 12);
  const list = state({ records: splitRecords(), screen: "list" });
  for (const key of ["left", "right", "m"]) {
    assert.deepEqual(handleKey(list, key).state, list, key);
  }
  const splitList = state({ records: splitRecords(), screen: "list", width: 120 });
  for (const key of ["left", "right", "m"]) {
    assert.deepEqual(handleKey(splitList, key).state, splitList, key);
  }
});

test("all watcher states appear in list and reader help at narrow and wide widths", () => {
  const states = [
    [{ status: "on" } as const, "watcher on"],
    [{ status: "off" } as const, "watcher off"],
    [{ status: "error", reason: "no login" } as const, "stopped on error"],
    [{ status: "stopping" } as const, "stopping…"],
  ] as const;
  for (const [watcher, label] of states) {
    for (const width of [30, 50, 120]) {
      for (const screen of ["list", "reader"] as const) {
        const lines = render(state({ screen, watcher, width, height: 12 }));
        const help = plain(lines.at(-1) ?? "");
        assert.match(help, /l log/, `${screen}, ${width}, ${label}: ${help}`);
        assert.match(help, new RegExp(label.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")), `${screen}, ${width}`);
        assert.ok(Array.from(help).length <= width, `${screen}, ${width}: ${help}`);
      }
      if (width >= 100) {
        const help = plain(render(state({ screen: "list", watcher, width, height: 12 })).at(-1) ?? "");
        assert.match(help, /watcher|stopping|stopped/);
        assert.ok(Array.from(help).length <= width);
        const paused = plain(
          render(state({ screen: "list", watcher, width, height: 12, delegationPaused: true })).at(-1) ?? "",
        );
        assert.match(paused, new RegExp(`${label} · delegation paused`));
      }
    }
  }
});

// Watcher failures (ADR 0021)

const SINCE = "2026-11-17T09:42:00.000Z";

function localTime(iso: string): string {
  const date = new Date(iso);
  return `${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`;
}

function failures(overrides: Partial<WatcherFailures> = {}): WatcherFailures {
  return { updatedAt: "2026-11-17T10:00:00.000Z", hosts: {}, changes: {}, needsOwner: {}, ...overrides };
}

const retry = (reason: string) => ({
  class: "retry" as const,
  reason,
  since: SINCE,
  attempts: 2,
  nextTry: "2026-11-17T10:10:00.000Z",
});

function failingRecords(): ChangeRow[] {
  const github = "git@github.com:example/demo.git";
  return [
    { ...record({ id: "NBR-0006", repository: "demo", slug: "retried" }), remote: github },
    { ...record({ id: "NBR-0007", repository: "demo", slug: "owner" }), remote: github, claimedBy: "laptop-1" },
    { ...record({ id: "NBR-0008", repository: "demo", slug: "host" }), remote: "git@gitlab.example:group/demo.git" },
    { ...record({ id: "NBR-0009", repository: "demo", slug: "fine" }), remote: github },
  ];
}

const FAILING = failures({
  changes: { "NBR-0006": retry("Logbook record failed: push failed") },
  hosts: { "gitlab.example": retry("glab mr list failed: 502") },
  needsOwner: { "NBR-0007": { reason: "Could not create the Herdr worktree.", since: SINCE } },
});

test("list rows show retrying, needs-you, and host markers from the watcher state", () => {
  const time = localTime(SINCE);
  const lines = renderList(state({ records: failingRecords(), failures: FAILING, width: 160, height: 14 })).map(inside);
  const row = (id: string) => lines.find((line) => line.includes(id)) ?? "";
  assert.match(row("NBR-0006"), new RegExp(`● ● ○  retrying since ${time} \\(Logbook record failed: push failed\\)$`));
  assert.match(row("NBR-0007"), /\[@laptop-1\]  needs you: Could not create the Herdr worktree\.$/);
  assert.match(
    row("NBR-0008"),
    new RegExp(`● ● ○  retrying since ${time} \\(gitlab\\.example: glab mr list failed: 502\\)$`),
  );
  assert.match(row("NBR-0009"), /● ● ○$/);
});

test("a marker that does not fit the row goes on a line of its own, and narrow rows keep it short", () => {
  const time = localTime(SINCE);
  const wide = renderList(state({ records: failingRecords(), failures: FAILING, width: 80, height: 16 })).map(inside);
  const at = wide.findIndex((line) => line.includes("NBR-0006"));
  assert.ok(at >= 0, wide.join("\n"));
  assert.match(wide[at], /● ● ○$/);
  assert.equal(wide[at + 1].trim(), `retrying since ${time} (Logbook record failed: push failed)`);
  const narrow = renderList(state({ records: failingRecords(), failures: FAILING, width: 50, height: 14 })).map(inside);
  assert.match(narrow.find((line) => line.includes("NBR-0006")) ?? "", /  retrying$/);
  assert.match(narrow.find((line) => line.includes("NBR-0007")) ?? "", /  needs you$/);
  assert.match(narrow.find((line) => line.includes("NBR-0008")) ?? "", /  retrying$/);
});

test("a row too wide drops the ticket, then cuts the slug while keeping all pills", () => {
  const long = {
    ...record({
      id: "NBR-0061",
      repository: "demo",
      slug: "validate-delegation-prompt",
      ticket: "ABC-12345",
      blockedBy: [{ id: "NLO-0011", reason: "approved" }],
    }),
    mergeRequestStatus: "open",
    queued: true,
    harnessType: "claude",
  };
  const pills = "● ● ○ [blocked] [claude] [mr open]";
  const full = `NBR-0061 validate-delegation-prompt ABC-12345  ${pills}`;
  assert.deepEqual(changeRowLines(long, undefined, Array.from(full).length, false), [full]);
  const noTicket = `NBR-0061 validate-delegation-prompt  ${pills}`;
  assert.deepEqual(changeRowLines(long, undefined, Array.from(full).length - 1, false), [noTicket]);
  const [cut] = changeRowLines(long, undefined, 60, false);
  assert.match(cut, /^NBR-0061 validate-.+…  ● ● ○ \[blocked\] \[claude\] \[mr open\]$/);
  assert.ok(Array.from(cut).length <= 60);
  const [shortest] = changeRowLines(long, undefined, 55, false);
  assert.equal(shortest, `NBR-0061 validate-…  ${pills}`, "the minimum slug and the … still fit");
  const [none] = changeRowLines(long, undefined, 53, false);
  assert.equal(none, `NBR-0061  ${pills}`, "fewer than eight slug characters leave the slug out");
  const [narrow] = changeRowLines(failingRecords()[0], FAILING, 48, false, true);
  assert.equal(narrow, "NBR-0006  ● ● ○  retrying");
  const colored = changeRowLines(long, undefined, 55, true)[0];
  assert.equal(plain(colored), "NBR-0061 validate-…  ■ ■ ■  blocked   claude   mr open ");
  assert.ok(stylesAt(colored, " blocked ")?.has(bg("danger")));
  assert.ok(stylesAt(colored, " claude ")?.has(bg("info")));
  assert.ok(stylesAt(colored, " mr open ")?.has(bg("info")));
  assert.equal(
    changeRowLines({ ...long, mergeRequestStatus: null }, undefined, 120, true)
      .join("")
      .includes("mr "),
    false,
  );
});

test("a host marker shows only on open changes, and an unrecorded change has none", () => {
  const done = {
    ...record({ id: "NBR-0008", repository: "demo", slug: "host", spec: "done" }),
    remote: "git@gitlab.example:group/demo.git",
  };
  assert.equal(failureMarker(done, FAILING, false), "");
  assert.equal(failureMarker(unrecorded({ repository: "demo", slug: "local" }), FAILING, false), "");
  assert.equal(failureMarker(failingRecords()[3], FAILING, false), "");
  assert.equal(failureMarker(failingRecords()[0], undefined, false), "");
});

test("the help line shows a whole-watcher failure while the watcher runs", () => {
  const watcher = failures({ watcher: retry("Logbook list failed: broken") });
  const help = plain(
    render(state({ watcher: { status: "on" }, failures: watcher, width: 160 })).at(-1) ?? "",
  ).trimEnd();
  assert.match(help, new RegExp(`l log +\\[retrying since ${localTime(SINCE)}\\]$`));
  const off = plain(
    render(state({ watcher: { status: "off" }, failures: watcher, width: 160 })).at(-1) ?? "",
  ).trimEnd();
  assert.match(off, /\[watcher off\]$/);
  const narrow = plain(render(state({ watcher: { status: "on" }, failures: watcher, width: 40 })).at(-1) ?? "");
  assert.ok(Array.from(narrow).length <= 40, narrow);
  assert.match(narrow, /retrying since/);
});

test("the status bar shows the watcher and sync pills in their tones and the warning above it", () => {
  const previous = setColorDepth(24);
  try {
    const pillTone = (line: string, label: string) => {
      const styles = stylesAt(line, label);
      return (["success", "warning", "danger", "neutral"] as const).find((tone) =>
        styles?.has(colorCode(tone, "bg", 24)),
      );
    };
    const bar = (overrides: Partial<ViewState>) =>
      render(state({ width: 120, color: true, ...overrides })).at(-1) ?? "";
    assert.equal(pillTone(bar({ watcher: { status: "on" } }), "watcher on"), "success");
    assert.equal(pillTone(bar({ watcher: { status: "off" } }), "watcher off"), "neutral");
    assert.equal(pillTone(bar({ watcher: { status: "stopping" } }), "stopping…"), "neutral");
    assert.equal(pillTone(bar({ watcher: { status: "error", reason: "no login" } }), "stopped on error"), "danger");
    const retrying = bar({ watcher: { status: "on" }, failures: failures({ watcher: retry("Logbook list failed") }) });
    assert.equal(pillTone(retrying, `retrying since ${localTime(SINCE)}`), "warning");
    const syncVolumes = [
      { name: "private", sync: { state: "synced" as const, ahead: 0, behind: 0, lastFetchSecondsAgo: 12 } },
      { name: "work", sync: { state: "ahead" as const, ahead: 1, behind: 0, lastFetchSecondsAgo: 0 } },
    ];
    const synced = bar({ syncVolumes });
    assert.equal(pillTone(synced, "private ✓ <1m"), "success");
    assert.equal(pillTone(synced, "work ↑1"), "warning");
    assert.ok(stylesAt(synced, "j/k")?.has(colorCode("surface1", "bg", 24)), "the bar is on a surface fill");
    const warned = render(state({ width: 120, height: 12, color: true, warning: "volume work is ahead" }));
    assert.match(plain(warned.at(-2) ?? ""), /^⚠ volume work is ahead/);
    assert.match(plain(warned.at(-1) ?? ""), /\[?watcher off/);
  } finally {
    setColorDepth(previous);
  }
});

test("rows without watcher failures look as before", () => {
  const records = failingRecords();
  assert.deepEqual(
    renderList(state({ records, failures: failures(), width: 120 })),
    renderList(state({ records, width: 120 })),
  );
});

test("sync items use only help-line space that remains after the keys", () => {
  const syncVolumes = [
    { name: "private", sync: { state: "synced" as const, ahead: 0, behind: 0, lastFetchSecondsAgo: 12 } },
    { name: "work", sync: { state: "ahead" as const, ahead: 1, behind: 0, lastFetchSecondsAgo: 0 } },
  ];
  for (const width of [40, 60]) {
    const help = plain(renderList(state({ width, color: true, syncVolumes })).at(-1) ?? "");
    assert.match(help, /j\/k|↑\/↓/);
    assert.ok(Array.from(help).length <= width, `${width}: ${help}`);
  }
  const wide = plain(renderList(state({ width: 120, color: true, syncVolumes })).at(-1) ?? "").trimEnd();
  assert.match(wide, /private ✓ <1m +work ↑1$/);
  const split = plain(renderSplit(state({ width: 120, color: true, syncVolumes })).at(-1) ?? "").trimEnd();
  assert.match(split, /private ✓ <1m +work ↑1$/);
});

test("the warning line is clipped and takes one row above the status bar", () => {
  const base = state({ width: 40, height: 12, color: true });
  const clear = renderList(base);
  const warned = renderList({ ...base, warning: "sync warning that is longer than the screen width" });
  const line = plain(warned.at(-2) ?? "").trimEnd();

  assert.match(line, /^⚠ sync warning/);
  assert.ok(Array.from(line).length <= 40);
  assert.ok(line.endsWith("…"));
  assert.equal(warned.length, clear.length);
  assert.doesNotMatch(plain(clear.at(-2) ?? ""), /⚠/);
  assert.equal(plain(warned[1]).trimEnd(), plain(clear[1]).trimEnd(), "the list keeps its heading");
  assert.match(plain(warned.at(-1) ?? ""), /j\/k .* a q/);

  const noColor = plain(renderList({ ...base, color: false, warning: "sync warning" }).at(-2) ?? "");
  assert.match(noColor, /^warning: sync warning/);
});

test("both panel help lines list sync, and reader help keeps pan and raw keys", () => {
  const compactList = plain(renderList(state({ width: 40 })).at(-1) ?? "");
  assert.match(compactList, /s sync/);
  for (const width of [50, 120]) {
    const help = plain(renderReader(state({ screen: "reader", width })).at(-1) ?? "");
    assert.match(help, /s sync/);
    assert.match(help, /←\/→ pan/);
    assert.match(help, /m raw/);
  }
  const splitList = plain(renderSplit(state({ screen: "list", width: 120 })).at(-1) ?? "");
  const splitReader = plain(renderSplit(state({ screen: "reader", width: 120 })).at(-1) ?? "");
  for (const help of [splitList, splitReader]) assert.match(help, /s sync/);
  assert.match(splitReader, /←\/→ pan/);
  assert.match(splitReader, /m raw/);
});

test("the rendered document cache uses text, width, color, and raw mode", () => {
  const current = state({ screen: "reader", documentText: "# Cached heading", width: 60 });
  const first = cachedDocumentLines(current, 58);
  assert.strictEqual(cachedDocumentLines(current, 58), first);
  assert.notStrictEqual(cachedDocumentLines({ ...current, documentText: "# Other heading" }, 58), first);
  assert.notStrictEqual(cachedDocumentLines(current, 59), first);
  assert.notStrictEqual(cachedDocumentLines({ ...current, color: true }, 58), first);
  assert.notStrictEqual(cachedDocumentLines({ ...current, raw: true }, 58), first);
});

function splitRecords(): ChangeRow[] {
  return [
    record({ id: "NBR-0001", repository: "repo", slug: "first" }),
    record({ id: "NBR-0002", repository: "repo", slug: "second" }),
    unrecorded({ repository: "demo", slug: "draft" }),
  ];
}

test("in the split layout moving the selection loads the new change's current document from the top", () => {
  const current = state({
    records: splitRecords(),
    width: 120,
    height: 30,
    documentKind: "plan",
    documentText: "old plan",
    documentFor: "NBR-0001",
    scroll: 3,
    pan: 19,
  });
  const moved = handleKey(current, "j");
  assert.equal(moved.state.selectedId, "NBR-0002");
  assert.equal(moved.state.screen, "list");
  assert.equal(moved.state.documentKind, "plan");
  assert.equal(moved.state.documentText, "");
  assert.equal(moved.state.scroll, 0);
  assert.equal(moved.state.pan, 0);
  assert.deepEqual(moved.effect, { type: "load-document", changeId: "NBR-0002", documentKind: "plan" });
  assert.deepEqual(handleKey(moved.state, "down").effect, {
    type: "load-document",
    changeId: "demo/draft",
    documentKind: "plan",
  });
  // At the top the selection does not move and nothing is loaded.
  assert.equal(handleKey(current, "k").effect, undefined);

  // A filter that changes the selection loads the new change's document too.
  let filtered = handleKey(current, "/").state;
  filtered = handleKey(filtered, "s").state;
  const typed = handleKey(filtered, "e");
  assert.equal(typed.state.filter, "se");
  assert.equal(typed.state.selectedId, "NBR-0002");
  assert.deepEqual(typed.effect, { type: "load-document", changeId: "NBR-0002", documentKind: "plan" });
});

test("in the split layout focus moves between the changes and document panels", () => {
  const current = state({
    records: splitRecords(),
    width: 120,
    height: 30,
    documentFor: "NBR-0001",
    documentText: "spec",
  });
  for (const key of ["tab", "enter"]) {
    const result = handleKey(current, key);
    assert.equal(result.state.screen, "reader", key);
    assert.equal(result.effect, undefined, `${key} keeps the loaded document`);
    assert.equal(result.state.documentText, "spec");
  }
  const log = handleKey(current, "l");
  assert.equal(log.state.screen, "log");
  assert.equal(log.state.logReturn, "list");
  const reader = { ...current, screen: "reader" as const };
  for (const key of ["shift-tab", "h", "escape", "q"]) {
    const result = handleKey(reader, key);
    assert.equal(result.state.screen, "list", key);
    assert.equal(result.effect, undefined, `${key} does not quit from the document panel`);
    assert.equal(result.state.selectedId, "NBR-0001");
  }
  assert.deepEqual(handleKey(current, "q").effect, { type: "quit" });
  assert.deepEqual(handleKey(reader, "ctrl-c").effect, { type: "quit" });
  // The document panel keeps the scroll keys; j does not move the selection.
  const long = { ...reader, documentText: Array.from({ length: 80 }, (_, index) => `Line ${index}`).join("\n") };
  const scrolled = handleKey(long, "j").state;
  assert.equal(scrolled.scroll, 1);
  assert.equal(scrolled.selectedId, "NBR-0001");
  assert.equal(handleKey(long, "G").state.scroll > 0, true);
});

test("in the split layout 1-3, [, and ] switch the document from both panels and wrap around", () => {
  const records = splitRecords();
  for (const screen of ["list", "reader"] as const) {
    const current = state({ records, width: 120, height: 30, screen, documentText: "text", scroll: 2, pan: 12 });
    for (const [key, documentKind] of [
      ["1", "spec"],
      ["2", "plan"],
      ["3", "tasks"],
      ["]", "plan"],
      ["[", "tasks"],
    ] as const) {
      const result = handleKey(current, key);
      assert.equal(result.state.documentKind, documentKind, `${screen} ${key}`);
      assert.equal(result.state.screen, screen);
      assert.equal(result.state.scroll, 0);
      assert.equal(result.state.pan, 0);
      assert.deepEqual(result.effect, { type: "load-document", changeId: "NBR-0001", documentKind });
    }
    const last = state({ records, width: 120, screen, documentKind: "tasks" });
    assert.equal(handleKey(last, "]").state.documentKind, "spec");
  }
});

test("while the filter is edited in the split layout the keys type into the filter", () => {
  let current = handleKey(state({ records: splitRecords(), width: 120, height: 30 }), "/").state;
  for (const key of ["q", "l", "h", "1", "[", "a", "j"]) {
    const result = handleKey(current, key);
    assert.equal(result.state.screen, "list", key);
    assert.notDeepEqual(result.effect, { type: "quit" });
    current = result.state;
  }
  assert.equal(current.filter, "qlh1[aj");
  assert.equal(current.documentKind, "spec");
  assert.equal(handleKey(current, "enter").state.screen, "list");
});

test("in the single layout tab and h and document keys in the list do nothing", () => {
  const current = state({ records: splitRecords(), width: 99 });
  for (const key of ["tab", "shift-tab", "h", "1", "[", "]"]) {
    const result = handleKey(current, key);
    assert.deepEqual(result.state, current, key);
    assert.equal(result.effect, undefined);
  }
  assert.equal(handleKey(current, "l").state.screen, "log");
  assert.equal(handleKey(current, "j").effect, undefined, "the list does not load documents");
  const reader = { ...current, screen: "reader" as const };
  assert.equal(handleKey(reader, "h").state.screen, "reader");
  assert.equal(handleKey(reader, "shift-tab").state.screen, "reader");
  assert.deepEqual(handleKey(reader, "]").effect, {
    type: "load-document",
    changeId: "NBR-0001",
    documentKind: "plan",
  });
  assert.deepEqual(handleKey(reader, "[").effect, {
    type: "load-document",
    changeId: "NBR-0001",
    documentKind: "tasks",
  });
});

test("the layout follows the width", () => {
  assert.equal(handleKey(state({ width: 100, layout: "single" }), "x").state.layout, "split");
  assert.equal(handleKey(state({ width: 99, layout: "split" }), "x").state.layout, "single");
});

test("terminal keys name Tab, Shift-Tab, and the horizontal arrows", () => {
  assert.equal(terminalKey("\t", { name: "tab" }), "tab");
  assert.equal(terminalKey(undefined, { name: "tab", shift: true }), "shift-tab");
  assert.equal(terminalKey(undefined, { name: "left" }), "left");
  assert.equal(terminalKey(undefined, { name: "right" }), "right");
  assert.equal(terminalKey("\r", { name: "return" }), "enter");
  assert.equal(terminalKey("\u0003", { name: "c", ctrl: true }), "ctrl-c");
  assert.equal(terminalKey("]", { name: undefined }), "]");
});

function splitState(overrides: Partial<ViewState> = {}): ViewState {
  const records: ChangeRow[] = [
    {
      ...record({
        id: "NBR-0029",
        repository: "nautilus-bridge",
        slug: "viewer-panels",
        plan: "draft",
        tasks: "missing",
        blockedBy: [{ id: "NLO-0011", reason: "approved" }],
      }),
      mergeRequestStatus: "open",
      mergeRequest: "https://example.com/pr/7",
      branch: "feat/NBR-0029-viewer-panels",
      remote: "git@github.com:example/demo.git",
    },
    record({ id: "NBR-0030", repository: "nautilus-bridge", slug: "later" }),
    unrecorded({ repository: "demo", slug: "draft" }),
  ];
  return state({
    records,
    selectedId: "NBR-0029",
    documentText: "---\nstatus: approved\n---\n\n# Specification\n\nBody.",
    documentFor: "NBR-0029",
    width: 120,
    height: 40,
    ...overrides,
  });
}

test("at 120 by 40 the split layout shows the list beside the card, switcher, and document without borders", () => {
  const lines = render(splitState()).map(plain);
  assert.equal(lines.length, 40);
  for (const line of lines) assert.equal(Array.from(line).length, 120);
  assert.doesNotMatch(lines.join("\n"), /[╭╮╰╯│─]/, "no box borders outside the document");
  // The left column is 44 columns: the list, with the focused heading starred.
  const left = (line: string) => line.slice(0, 44).trimEnd();
  const right = (line: string) => line.slice(44).trimEnd();
  assert.deepEqual(lines.slice(1, 6).map(left), [
    " * Changes (open, 3)",
    " nautilus-bridge",
    "> NBR-0029  ● ○ · [blocked] [mr open]",
    "  NBR-0030 later  ● ● ○",
    " Unrecorded",
  ]);
  assert.equal(left(lines[6]), "  demo/draft  ○ · ·");
  assert.deepEqual(lines.slice(1, 11).map(right), [
    " NBR-0029 viewer-panels",
    " [spec approved] [plan draft] [tasks missing] [blocked] [mr open]",
    " Repository nautilus-bridge",
    " Branch     feat/NBR-0029-viewer-panels",
    " Remote     git@github.com:example/demo.git",
    " MR         https://example.com/pr/7",
    " Blocked by NLO-0011 (approved)",
    " [spec] plan tasks",
    " ---",
    " status: approved",
  ]);
  assert.match(lines[39], /^↑↓ j\/k · Tab\/Enter doc/);
  // An unrecorded change has no merge request, branch, or remote facts.
  const draft = render(splitState({ selectedId: "demo/draft", documentFor: "demo/draft" })).map(plain);
  assert.equal(right(draft[1]), " demo/draft");
  assert.doesNotMatch(draft.map(right).join("\n"), /\[mr |Branch|Remote|Blocked by/);
});

test("the split layout gives the left column a third of the width and at least 44 columns", () => {
  for (const [width, height, left] of [
    [100, 30, 44],
    [120, 40, 44],
    [300, 60, 100],
    [133, 40, 44],
    [150, 40, 50],
  ] as const) {
    const sizes = splitSizes(width, height, 6);
    assert.equal(sizes.left, left, `${width}x${height}`);
    assert.equal(sizes.right, width - left);
    assert.equal(sizes.area, height - 2, "the tab bar and the status bar take a row each");
    assert.equal(sizes.card, 6, "the card fits its six lines");
    assert.equal(sizes.card + 1 + sizes.document, sizes.area, "the switcher takes one row");
  }
  assert.equal(splitSizes(80, 24, 6, 0, false).left, 0, "the single layout has no left column");
});

test("on a short screen the card shrinks first and the document keeps three rows", () => {
  const roomy = splitSizes(120, 20, 10);
  assert.equal(roomy.card, 10);
  assert.equal(roomy.document, 7);

  const short = splitSizes(120, 12, 10);
  assert.equal(short.card, 6);
  assert.equal(short.document, 3);

  const tiny = splitSizes(120, 7, 10);
  assert.equal(tiny.card, 1);
  assert.equal(tiny.document, 3);
  assert.equal(splitSizes(120, 5, 10).card, 0, "no room for a card row");
});

test("the split layout draws at 160 by 40, at 100 columns, and keeps three document rows at 100 by 12", () => {
  const wide = render(splitState({ width: 160 })).map(plain);
  assert.equal(wide.length, 40);
  assert.equal(wide[1].slice(0, 53).trimEnd(), " * Changes (open, 3)", "a third of 160 columns");
  assert.match(wide[1].slice(53), /^ NBR-0029 viewer-panels/);
  assert.equal(wide[3].slice(0, 53).trimEnd(), "> NBR-0029 viewer-panels  ● ○ · [blocked] [mr open]");
  assert.match(wide[39], /^↑↓ j\/k · Tab\/Enter doc/);

  const narrow = render(splitState({ width: 100, height: 30 })).map(plain);
  assert.equal(narrow[1].slice(0, 44).trimEnd(), " * Changes (open, 3)");
  assert.match(narrow[1].slice(44), /^ NBR-0029 viewer-panels/);

  const short = render(splitState({ width: 100, height: 12 })).map(plain);
  assert.equal(short.length, 12);
  assert.deepEqual(
    short.slice(2, 5).map((line) => line.slice(0, 44).trimEnd()),
    [" nautilus-bridge", "> NBR-0029  ● ○ · [blocked] [mr open]", "  NBR-0030 later  ● ● ○"],
  );
  assert.equal(short[7].slice(44).trimEnd(), " [spec] plan tasks", "the card keeps six rows");
  assert.deepEqual(
    short.slice(8, 11).map((line) => line.slice(44).trimEnd()),
    [" ---", " status: approved", " ---"],
  );
  assert.match(short[11], /^↑↓ j\/k/);
});

test("focus moves the accent heading and changes the status bar", () => {
  const list = render(splitState({ color: true }));
  const reader = render(splitState({ color: true, screen: "reader" }));
  const accent = (styles: ReadonlySet<number | string> | undefined) =>
    Boolean(styles?.has(fg("accent")) && styles.has(1));
  const dim = (styles: ReadonlySet<number | string> | undefined) => Boolean(styles?.has(fg("subtext")));
  assert.ok(accent(stylesAt(list[1], "Changes")), list[1]);
  assert.ok(dim(stylesAt(list[1], "NBR-0029 viewer-panels")), list[1]);
  assert.ok(dim(stylesAt(reader[1], "Changes")), reader[1]);
  assert.ok(accent(stylesAt(reader[1], "NBR-0029 viewer-panels")), reader[1]);
  assert.notEqual(plain(list.at(-1) ?? ""), plain(reader.at(-1) ?? ""));
  assert.match(plain(reader.at(-1) ?? ""), /Shift-Tab\/h\/Esc\/q/);
  // Without colour, the star marks the focused side.
  const plainReader = render(splitState({ screen: "reader" }));
  assert.equal(plainReader[1].slice(0, 44).trimEnd(), " Changes (open, 3)");
  assert.match(plainReader[1].slice(44), /^ \* NBR-0029 viewer-panels/);
});

test("the list, the card, and the document sit on different surfaces", () => {
  const lines = render(splitState({ width: 160, color: true }));
  const surface = (line: string, text: string) =>
    (["base", "surface0", "surface1", "surface2"] as const).find((token) => stylesAt(line, text)?.has(bg(token)));
  assert.equal(surface(lines[4], "NBR-0030"), "surface0");
  assert.equal(surface(lines[3], "Repository"), "surface1");
  assert.equal(surface(lines[3], "NBR-0029"), "surface2", "the selected row");
  const document = lines.find((line) => plain(line).includes("status: approved")) ?? "";
  assert.equal(surface(document, "status"), "surface1", "frontmatter sits on a fill");
  const body = lines.find((line) => plain(line).includes("Body.")) ?? "";
  assert.equal(surface(body, "Body."), "base");
  const switcher = lines.find((line) => /^ +spec +plan +tasks *$/.test(plain(line).slice(53))) ?? "";
  assert.ok(stylesAt(switcher, "spec")?.has(bg("accent")), switcher);
  assert.ok(stylesAt(switcher, "plan")?.has(fg("subtext")), switcher);
});

test("at 160 columns a queued change shows its card with success pills, a harness pill, and its branch", () => {
  const queued: ChangeRow = {
    ...record({ id: "NBR-0069", repository: "nautilus-bridge", slug: "viewer-visual-language", tasks: "approved" }),
    queued: true,
    harnessType: "pi",
    branch: "feat/NBR-0069-viewer-visual-language",
  };
  const current = state({ records: [queued], selectedId: "NBR-0069", width: 160, height: 30, color: true });
  const lines = render(current);
  const right = (line: string) => plain(line).slice(53).trimEnd();
  assert.equal(right(lines[1]), " NBR-0069 viewer-visual-language");
  for (const label of [" spec ", " plan ", " tasks "]) assert.ok(stylesAt(lines[2], label)?.has(bg("success")), label);
  assert.ok(stylesAt(lines[2], " pi ")?.has(bg("info")));
  assert.doesNotMatch(plain(lines[2]), /queued/);
  const branch = lines.find((line) => right(line) === " Branch     feat/NBR-0069-viewer-visual-language") ?? "";
  assert.ok(stylesAt(branch, "Branch")?.has(bg("surface1")), branch);
  const listRow = lines.find((line) => plain(line).startsWith("▌ NBR-0069")) ?? "";
  assert.ok(stylesAt(listRow, "NBR-0069")?.has(bg("surface2")));
  assert.ok(stylesAt(lines[1], "Changes")?.has(bg("surface0")), "the list's surface differs from the card's");

  const plan = handleKey(
    { ...current, documentText: "# Plan\n\n```ts\nconst x = 1;\n```", documentFor: "NBR-0069" },
    "2",
  );
  assert.deepEqual(plan.effect, { type: "load-document", changeId: "NBR-0069", documentKind: "plan" });
  const shown = render({ ...plan.state, documentText: "# Plan", documentFor: "NBR-0069" });
  const switcher = shown.find((line) => /^ +spec +plan +tasks *$/.test(right(line))) ?? "";
  assert.ok(stylesAt(switcher, "plan")?.has(bg("accent")), switcher);
  assert.ok(stylesAt(switcher, "spec")?.has(fg("subtext")), switcher);
  const tabbed = render(handleKey(current, "tab").state);
  assert.ok(stylesAt(tabbed[1], "NBR-0069 viewer")?.has(fg("accent")), "Tab moves the accent heading to the card");
});

test("the split document scrolls within its own height and waits for the selected change's document", () => {
  const documentText = Array.from({ length: 100 }, (_, index) => `Line ${index}`).join("\n");
  const reader = splitState({ screen: "reader", documentText, height: 20 });
  const last = handleKey(reader, "G").state;
  assert.equal(last.scroll, 100 - 10, "18 rows below the tab bar, minus seven card rows and the switcher");
  const lines = render(last).map(plain);
  assert.match(lines[18].slice(44), /^ Line 99 +$/);
  // A document of another change is not shown under the new selection.
  const stale = render(splitState({ selectedId: "NBR-0030", documentFor: "NBR-0029" }))
    .map(plain)
    .join("\n");
  assert.doesNotMatch(stale, /Specification/);
  const empty = render(splitState({ records: [], selectedId: null }))
    .map(plain)
    .join("\n");
  assert.match(empty, /No changes match\./);
  assert.match(empty, /No change selected/);
});

test("the changes title shows the open/all mode, the count, and the filter", () => {
  const title = (current: ViewState) => plain(render(current)[1]);
  assert.match(title(splitState()), /Changes \(open, 3\) {2}/);
  assert.match(title(splitState({ showAll: true })), /Changes \(all, 3\) {2}/);
  assert.match(title(splitState({ filter: "demo" })), /Changes \(open, 1\) \/demo {2}/);
  assert.match(title(splitState({ filter: "dem", filterEditing: true })), /Changes \(open, 1\) \/dem▌ {2}/);
  assert.match(
    plain(renderList(splitState({ width: 80, filter: "later" }))[1]).trimEnd(),
    /^ Changes \(open, 1\) \/later$/,
  );
});

test("repository headings are darker strips and the selected row is filled with an accent bar", () => {
  const lines = render(splitState({ color: true }));
  const heading = (styles: ReadonlySet<number | string> | undefined) =>
    styles?.has(1) && styles.has(fg("subtext")) && styles.has(bg("base"));
  const line = (text: string) => lines.find((candidate) => plain(candidate).includes(text)) ?? "";
  const repository =
    lines.find((candidate) => plain(candidate).includes("nautilus-bridge") && !plain(candidate).includes("NBR-")) ?? "";
  assert.ok(heading(stylesAt(repository, "nautilus-bridge")), repository);
  assert.ok(heading(stylesAt(line("Unrecorded"), "Unrecorded")));
  const selected = line("▌ NBR-0029");
  assert.ok(stylesAt(selected, "▌")?.has(fg("accent")), selected);
  assert.ok(stylesAt(selected, "NBR-0029")?.has(bg("surface2")), selected);
  assert.ok(!stylesAt(line("NBR-0030"), "NBR-0030")?.has(bg("surface2")));
});

test("below 100 columns the list and the reader are full-width screens", () => {
  const current = splitState({ width: 99, height: 24 });
  const list = render(current).map(plain);
  assert.equal(list.length, 24);
  assert.equal(list[1].trimEnd(), " Changes (open, 3)");
  assert.equal(Array.from(list[1]).length, 99);
  assert.match(list[23], /Enter open/);
  assert.ok(
    list.some((line) => line.trimEnd() === "> NBR-0029 viewer-panels  ● ○ · [blocked] [mr open]"),
    list.join("\n"),
  );
  assert.doesNotMatch(list.join("\n"), /[╭╮╰╯│─]/);

  const opened = handleKey(current, "enter");
  assert.deepEqual(opened.effect, { type: "load-document", changeId: "NBR-0029", documentKind: "spec" });
  const reader = render({ ...opened.state, documentText: "# Specification", documentFor: "NBR-0029" }).map(inside);
  assert.deepEqual(reader.slice(1, 10), [
    " NBR-0029 viewer-panels",
    " [spec approved] [plan draft] [tasks missing] [blocked] [mr open]",
    " Repository nautilus-bridge",
    " Branch     feat/NBR-0029-viewer-panels",
    " Remote     git@github.com:example/demo.git",
    " MR         https://example.com/pr/7",
    " Blocked by NLO-0011 (approved)",
    " [spec] plan tasks",
    " ◆ Specification",
  ]);
  const back = handleKey(opened.state, "escape").state;
  assert.equal(back.screen, "list");
  assert.equal(back.selectedId, "NBR-0029");

  const short = render(splitState({ width: 50 })).map(inside);
  assert.ok(short.includes("> NBR-0029  ● ○ ·"), short.join("\n"));
  assert.match(
    render(splitState({ width: 30 }))
      .map(plain)
      .join("\n"),
    /Pane too narrow/,
  );
});

test("the settings screen shows the six values and marks only the reported defaults", () => {
  const report = settingsReport({
    max_agents: 3,
    max_agents_default: false,
    interval: 120,
    interval_default: false,
    harness_model: "opus",
    harness_model_default: false,
  });
  const lines = renderLines(
    h(ViewerScreen, { state: settingsState({ width: 80, height: 16, settings: report }) }),
    80,
    16,
  ).map(plain);
  assert.match(lines[0], /^ Changes +l Log +\[, Settings\] *$/);
  assert.match(lines[1], /^ Watcher settings/);
  const body = lines.join("\n");
  assert.match(body, /▸ Max agents +3 *│?$/m);
  assert.match(body, /  Max reviews +1 \(default\)/);
  assert.match(body, /  Interval +120 s *│?$/m);
  assert.match(body, /  Harness type +claude \(default\)/);
  assert.match(body, /  Harness model +opus *│?$/m);
  assert.match(body, /  Delegate untargeted +off \(default\)/);
  assert.equal(body.match(/\(default\)/g)?.length, 3);
  assert.match(lines[15], /j\/k · Enter edit · r reset/);
  assert.match(lines[15], /Esc\/q back/);
});

test("the settings screen shows the edit in progress and the message line", () => {
  const number = renderLines(
    h(ViewerScreen, {
      state: settingsState({
        width: 80,
        height: 16,
        settingsRow: 2,
        settingsEdit: { kind: "number", setting: "interval", text: "12" },
        settingsMessage: "--interval must be at least 60",
      }),
    }),
    80,
    16,
  )
    .map(plain)
    .join("\n");
  assert.match(number, /▸ Interval +\[12▏\] *$/m);
  assert.match(number, /--interval must be at least 60/);
  assert.match(number, /0-9 type · Backspace delete · Enter confirm · Esc cancel/);

  const choice = renderLines(
    h(ViewerScreen, {
      state: settingsState({
        width: 80,
        height: 16,
        settingsRow: 3,
        settingsEdit: { kind: "model-for-type", harnessType: "pi", options: ["default"], index: 0 },
      }),
    }),
    80,
    16,
  )
    .map(plain)
    .join("\n");
  assert.match(choice, /Model for pi/);
  assert.match(choice, /    ▸ default/);
});

test("at 80 by 24 the list and the reader sit one row below the tab bar", () => {
  const list = render(splitState({ width: 80, height: 24 })).map(plain);
  assert.equal(list.length, 24);
  assert.match(list[0], /^\[Changes\] +l Log +, Settings *$/);
  assert.equal(inside(list[1]), " Changes (open, 3)");
  assert.equal(inside(list[2]), " nautilus-bridge");
  assert.equal(inside(list[3]), "> NBR-0029 viewer-panels  ● ○ · [blocked] [mr open]");
  assert.match(list[23], /^j\/k Enter open a q s sync · l log +\[watcher off\]/);

  const reader = render(splitState({ width: 80, height: 24, screen: "reader" })).map(plain);
  assert.match(reader[0], /^\[Changes\]/);
  assert.equal(inside(reader[1]), " NBR-0029 viewer-panels");
  assert.match(reader[23], /^s sync · ←\/→ pan · m raw · l log +\[watcher off\]/);
});

// Every screen of the viewer at 160 and 80 columns, with the tab that is
// active on it: the list, the reader, the split layout, and the log.
function everyScreen(
  color: boolean,
  documentText = "---\nstatus: approved\n---\n\n# Specification\n\n```mermaid\nflowchart LR\n  A --> B\n```\n",
): Array<{ name: string; lines: string[]; tab: string }> {
  const records = splitState().records.map((row) =>
    row.id === "NBR-0030" ? { ...row, queued: true, harnessType: "claude" } : row,
  );
  const shared = {
    color,
    records,
    documentText,
    warning: "a sync warning",
    syncVolumes: [{ name: "private", sync: { state: "ahead" as const, ahead: 1, behind: 0, lastFetchSecondsAgo: 0 } }],
    failures: FAILING,
    logExists: true,
    logLines: [
      logRecord("2026-11-24T20:27:36Z", watchEvent.changeMerged("NBR-0029", "https://example.test/pull/7")),
      "first entry",
    ],
  };
  return [160, 80].flatMap((width) => [
    {
      name: `${width < 100 ? "list" : "split list"} ${width}`,
      lines: render(splitState({ ...shared, width, height: 24 })),
      tab: "Changes",
    },
    {
      name: `${width < 100 ? "reader" : "split reader"} ${width}`,
      lines: render(splitState({ ...shared, width, height: 24, screen: "reader" })),
      tab: "Changes",
    },
    { name: `log ${width}`, lines: render(splitState({ ...shared, width, height: 24, screen: "log" })), tab: "l Log" },
  ]);
}

// Renders every screen at the colour depth that the environment gives.
function everyScreenAt(
  env: Record<string, string>,
  documentText?: string,
): Array<{ name: string; lines: string[]; tab: string }> {
  const depth = colorDepth(env);
  if (depth === "none") return everyScreen(false, documentText);
  const previous = setColorDepth(depth);
  try {
    return everyScreen(true, documentText);
  } finally {
    setColorDepth(previous);
  }
}

test("with COLORTERM=truecolor every screen fills with palette colours and draws no borders", () => {
  const env = { COLORTERM: "truecolor", TERM: "xterm-256color" };
  for (const { name, lines, tab } of everyScreenAt(env, "---\nstatus: approved\n---\n\n# Specification\n\nBody.")) {
    const output = lines.join("\n");
    assert.match(output, /\u001b\[[0-9;]*48;2;/, name);
    for (const token of ["base", "surface0", "surface1"] as const)
      assert.ok(output.includes(bg(token)), `${name}: ${token}`);
    assert.doesNotMatch(output, /\u001b\[[0-9;]*(?:38;5|48;5)/, name);
    assert.doesNotMatch(lines.map(plain).join("\n"), /[╭╮╰╯│─]/, name);
    const row = plain(lines[0]);
    assert.ok(row.indexOf("Changes") < row.indexOf("l Log") && !row.includes("Readiness"), `${name}: ${row}`);
    for (const label of ["Changes", "l Log"]) {
      assert.equal(Boolean(stylesAt(lines[0], ` ${label} `)?.has(bg("accent"))), label === tab, `${name}: ${label}`);
    }
    assert.ok(
      styledChars(lines.at(-1) ?? "").every(({ styles }) =>
        [...styles].some((value) => typeof value === "string" && value.startsWith("48;2;")),
      ),
      `${name}: the status bar is filled`,
    );
  }
  const output = everyScreenAt(env)
    .map(({ lines }) => lines.join("\n"))
    .join("\n");
  assert.match(output, /[┌╭]/, "a Mermaid diagram keeps its box art");
});

test("with TERM=xterm-256color every screen writes only 256-colour codes", () => {
  for (const { name, lines } of everyScreenAt({ TERM: "xterm-256color" })) {
    const output = lines.join("\n");
    assert.match(output, /\u001b\[[0-9;]*48;5;/, name);
    assert.doesNotMatch(output, /\u001b\[[0-9;]*(?:38;2|48;2)/, name);
  }
});

test("with TERM=xterm every screen writes only the 16 ANSI colours", () => {
  for (const { name, lines, tab } of everyScreenAt({ TERM: "xterm" })) {
    const output = lines.join("\n");
    assert.match(output, /\u001b\[/, name);
    assert.doesNotMatch(output, /\u001b\[[0-9;]*;[25];/, name);
    assert.doesNotMatch(output, /\u001b\[(?:38|48);[25];/, name);
    assert.ok(stylesAt(lines[0], ` ${tab} `)?.has(colorCode("accent", "bg", 16)), name);
  }
});

test("with NO_COLOR no screen writes an escape sequence and every part has its plain form", () => {
  const screens = everyScreenAt({ NO_COLOR: "1", COLORTERM: "truecolor" });
  for (const { name, lines, tab } of screens) {
    assert.doesNotMatch(lines.join("\n"), /\u001b/, name);
    const row = lines[0];
    assert.ok(row.indexOf("Changes") < row.indexOf("l Log") && !row.includes("Readiness"), `${name}: ${row}`);
    assert.ok(row.includes(`[${tab}]`), `${name}: ${row}`);
    assert.equal((row.match(/\[/g) ?? []).length, 1, `${name}: ${row}`);
    assert.match(lines.at(-1) ?? "", /\[watcher off\]/, name);
    if (name.endsWith("160")) assert.match(lines.at(-1) ?? "", /\[watcher off\] \[private ahead 1\]/, name);
  }
  const byName = (name: string) => screens.find((screen) => screen.name === name)?.lines.join("\n") ?? "";
  for (const name of ["split list 160", "list 80"]) {
    const text = byName(name);
    assert.match(text, /^> NBR-0029/m, name);
    assert.match(text, /● ○ ·/, name);
    assert.match(text, /\[claude\]/, name);
    assert.match(text, /\[blocked\] \[mr open\]/, name);
  }
  assert.match(byName("reader 80"), /\[spec approved\] \[plan draft\] \[tasks missing\]/);
  assert.match(byName("reader 80"), /\[spec\] plan tasks/);
  assert.match(byName("log 80"), /20:27:36 \[merged\] NBR-0029/);
});

test("with NO_COLOR no styles or borders are written, and markers, pills, and the focus star stay", () => {
  for (const current of [
    splitState(),
    splitState({ screen: "reader" }),
    splitState({ width: 80 }),
    splitState({ width: 80, screen: "reader" }),
    splitState({ width: 50 }),
  ]) {
    const output = render(current).join("\n");
    assert.doesNotMatch(output, /\u001b\[/);
    assert.doesNotMatch(output, /[╭╮╰╯│]/);
  }
  assert.match(render(splitState())[1], /^ \* Changes/);
  assert.match(render(splitState({ screen: "reader" }))[1].slice(44), /^ \* NBR-0029/);
  assert.match(render(splitState({ width: 80, screen: "reader" })).join("\n"), /\[spec approved\] \[plan draft\]/);
  assert.match(render(splitState()).join("\n"), /● ○ ·/);
  assert.match(render(splitState({ width: 80 })).join("\n"), /○ · ·/);
});

test("list rows use full, short, and narrow layouts at 80, 50, and 30 columns", () => {
  const records = [record({ id: "NBR-0001", repository: "repo", slug: "sample-change", ticket: "ABC-12345" })];
  const full = plain(renderList(state({ records, height: 8, width: 80 })).join("\n"));
  assert.match(full, /NBR-0001/);
  assert.match(full, /sample-change/);
  assert.match(full, /ABC-12345/);
  assert.match(full, /● ● ○/);

  const medium = plain(renderList(state({ records, height: 8, width: 60 })).join("\n"));
  assert.match(medium, /NBR-0001/);
  assert.match(medium, /sample-change/);
  assert.match(medium, /ABC-12345/);
  assert.match(medium, /● ● ○/);

  const short = plain(renderList(state({ records, height: 8, width: 50 })).join("\n"));
  assert.match(short, /NBR-0001/);
  assert.match(short, /> NBR-0001 {2}● ● ○/);
  assert.doesNotMatch(short, /sample-change|ABC-12345|mr=/);

  const narrowLines = renderList(state({ records, height: 8, width: 30 })).map(plain);
  assert.match(narrowLines.join("\n"), /Pane too narrow/);
  assert.match(narrowLines.at(-1) ?? "", /q/);
});

test("document cells tell every status apart, with and without colour", () => {
  assert.equal(
    docCellsText(["draft", "approved", "done", "abandoned", "missing", "invalid", "toString"], false),
    "○ ● ✓ ✗ · ? ?",
  );

  const records = [
    record({ id: "NBR-0001", repository: "repo", slug: "first", spec: "approved", plan: "draft", tasks: "missing" }),
    record({ id: "NBR-0002", repository: "repo", slug: "second", spec: "done", plan: "abandoned", tasks: "unknown" }),
  ];
  const rows = plain(renderList(state({ records, showAll: true, width: 80 })).join("\n"));
  assert.match(rows, /NBR-0001 first {2}● ○ ·(?: |│|$)/m);
  assert.match(rows, /NBR-0002 second {2}✓ ✗ \?(?: |│|$)/m);
  // The selected row stays filled after each coloured cell.
  const selected =
    renderList(state({ records, color: true, width: 80 })).find((line) => line.includes("NBR-0001")) ?? "";
  const cells = styledChars(selected).filter(({ char }) => char === "■");
  assert.deepEqual(
    cells.map(({ styles }) => styles.has(bg("surface2"))),
    [true, true, true],
    selected,
  );
  assert.deepEqual(
    cells.map(({ styles }) => [fg("success"), fg("warning"), fg("neutral")].find((code) => styles.has(code))),
    [fg("success"), fg("warning"), fg("neutral")],
  );
});

test("reader wraps long lines, styles frontmatter and headings, and shows missing text", () => {
  const documentText = "---\nstatus: approved\n---\n\n# Heading\nA long line that must wrap at the pane width.";
  const styled = renderReader(
    state({
      screen: "reader",
      documentText,
      width: 16,
      height: 14,
      color: true,
      raw: true,
    }),
  ).join("\n");
  const visible = renderReader(state({ screen: "reader", documentText, width: 16, height: 16, raw: true })).map(
    (line) => plain(line).slice(1).trimEnd(),
  );
  const wrapAt = visible.indexOf("A long line th");
  assert.deepEqual(visible.slice(wrapAt, wrapAt + 4), ["A long line th", "at must wrap a", "t the pane wid", "th."]);
  for (const line of styled.split("\n")) assert.equal(Array.from(plain(line)).length, 16);
  assert.match(styled, /\u001b\[2m/);
  assert.match(styled, /\u001b\[1m/);

  const unstyled = renderReader(state({ screen: "reader", documentText, width: 16, color: false, raw: true })).join(
    "\n",
  );
  assert.doesNotMatch(unstyled, /\u001b\[[0-9;]*m/);
  const missing = plain(renderReader(state({ screen: "reader", documentText: null })).join("\n"));
  assert.match(missing, /spec\.md does not exist yet/);
});

test("code and frontmatter lines are filled across the document width, and headings are in the accent colour", () => {
  const documentText = "---\nstatus: approved\n---\n\n# Heading\n\n```ts\nconst x = 1;\n```\n\nProse.";
  const lines = renderReader(state({ screen: "reader", documentText, width: 60, height: 20, color: true }));
  const row = (text: string) => lines.find((line) => plain(line).includes(text)) ?? "";
  const filled = (line: string) =>
    styledChars(line)
      .slice(1, 59)
      .every(({ styles }) => styles.has(bg("surface1")));
  assert.ok(filled(row("const x = 1;")), row("const x = 1;"));
  assert.ok(filled(row("status: approved")), row("status: approved"));
  assert.ok(!filled(row("Prose.")));
  const heading = stylesAt(row("Heading"), "Heading");
  assert.ok(heading?.has(fg("accent")) && heading.has(1));
  // The raw view keeps its own styles without fills.
  const raw = renderReader(state({ screen: "reader", documentText, width: 60, height: 20, color: true, raw: true }));
  assert.ok(!filled(raw.find((line) => plain(line).includes("const x = 1;")) ?? ""));
  assert.ok(stylesAt(raw.find((line) => plain(line).includes("status: approved")) ?? "", "status")?.has(2));
});

test("both screens keep their help line last and name the current screen keys", () => {
  const records = [record({ id: "NBR-0001", repository: "repo", slug: "sample" })];
  const list = plain(renderList(state({ records })).at(-1) ?? "");
  assert.match(list, /j|k|↑|↓/);
  assert.match(list, /enter/i);
  assert.match(list, /q/);
  const reader = plain(renderReader(state({ screen: "reader", documentText: "# Heading", width: 120 })).at(-1) ?? "");
  assert.match(reader, /1|2|3/);
  assert.match(reader, /PgUp|PgDn|g|G/);
  assert.match(reader, /q|Esc/i);
});

test("refresh keeps selection by ID, chooses the nearest row, and resets scroll only on text change", () => {
  const records = [
    record({ id: "NBR-0001", repository: "repo", slug: "first" }),
    record({ id: "NBR-0002", repository: "repo", slug: "second" }),
    record({ id: "NBR-0003", repository: "repo", slug: "third" }),
  ];
  const current = state({
    records,
    screen: "reader",
    selectedId: "NBR-0002",
    documentText: "same",
    scroll: 4,
    pan: 14,
  });
  const kept = applyRefresh(current, [...records]);
  assert.equal(kept.selectedId, "NBR-0002");
  assert.equal(kept.scroll, 4);
  assert.equal(kept.pan, 14);
  const changedText = applyRefresh(current, [...records], "changed");
  assert.equal(changedText.scroll, 0);
  assert.equal(changedText.pan, 0);

  const removed = applyRefresh(current, [records[0], records[2]]);
  assert.equal(removed.selectedId, "NBR-0003");
  assert.equal(removed.scroll, 4);
  assert.equal(removed.pan, 0);
});

test("unrecorded rows follow the recorded rows in an Unrecorded section, sorted by repository and slug", () => {
  const records = [
    unrecorded({ repository: "zeta", slug: "alpha" }),
    record({ id: "NBR-0001", repository: "zeta", slug: "first" }),
    unrecorded({ repository: "demo", slug: "second", spec: "approved", plan: "draft" }),
    unrecorded({ repository: "demo", slug: "first", spec: "approved", plan: "approved", tasks: "draft" }),
    record({ id: "NCH-0001", repository: "alpha", slug: "first" }),
  ];
  const current = state({ records, height: 20 });
  assert.deepEqual(
    visibleRows(current).map(({ id }) => id),
    ["NCH-0001", "NBR-0001", "demo/first", "demo/second", "zeta/alpha"],
  );
  const lines = renderList(current).map(inside);
  assert.equal(lines[1], " Changes (open, 5)");
  const section = lines.findIndex((line) => line.trim() === "Unrecorded");
  assert.ok(section > lines.findIndex((line) => line.includes("NBR-0001")));
  assert.deepEqual(lines.slice(section, section + 4), [
    " Unrecorded",
    "  demo/first  ● ● ○",
    "  demo/second  ● ○ ·",
    "  zeta/alpha  ○ · ·",
  ]);
  const short = plain(renderList({ ...current, width: 50 }).join("\n"));
  assert.match(short, /demo\/first {2}● ● ○/);
});

test("without unrecorded rows the list has no Unrecorded section", () => {
  const records = [record({ id: "NBR-0001", repository: "repo", slug: "first" })];
  assert.doesNotMatch(plain(renderList(state({ records })).join("\n")), /Unrecorded/);
});

test("the filter matches the repository and slug of unrecorded rows", () => {
  const records = [
    record({ id: "NBR-0001", repository: "orchid", slug: "warm-start" }),
    unrecorded({ repository: "coral", slug: "fast-path" }),
    unrecorded({ repository: "orchid", slug: "cold-start" }),
  ];
  for (const [filter, expected] of [
    ["CORAL", ["coral/fast-path"]],
    ["fast", ["coral/fast-path"]],
    ["orchid", ["NBR-0001", "orchid/cold-start"]],
    ["cold-start", ["orchid/cold-start"]],
    ["coral/fast", ["coral/fast-path"]],
  ] as const) {
    assert.deepEqual(
      visibleRows(state({ records, filter })).map(({ id }) => id),
      expected,
    );
  }
  const lines = plain(renderList(state({ records, filter: "warm" })).join("\n"));
  assert.doesNotMatch(lines, /Unrecorded/);
});

test("a repository heading names the volume when known, and search matches the volume", () => {
  const records = [
    { ...record({ id: "NBR-0001", repository: "orchid", slug: "first" }), volume: "work" },
    { ...record({ id: "NCH-0001", repository: "coral", slug: "second" }), volume: "private" },
    record({ id: "NLO-0001", repository: "lagoon", slug: "third" }),
    unrecorded({ repository: "reef", slug: "draft" }),
  ];
  const lines = renderList(state({ records, width: 100 })).map((line) => inside(line).trim());
  for (const heading of ["coral · private", "lagoon", "orchid · work", "Unrecorded"])
    assert.ok(lines.includes(heading), heading);
  assert.deepEqual(
    visibleRows(state({ records, filter: "work" })).map(({ id }) => id),
    ["NBR-0001"],
  );
  assert.deepEqual(
    visibleRows(state({ records, filter: "PRIVATE" })).map(({ id }) => id),
    ["NCH-0001"],
  );
});

test("changes of one repository in several volumes get one heading per volume", () => {
  const records = [
    { ...record({ id: "NBR-0001", repository: "orchid", slug: "first" }), volume: "work" },
    { ...record({ id: "NBR-0002", repository: "orchid", slug: "second" }), volume: "private" },
    { ...record({ id: "NBR-0003", repository: "orchid", slug: "third" }), volume: "work" },
    record({ id: "NBR-0004", repository: "orchid", slug: "fourth" }),
  ];
  const lines = renderList(state({ records, width: 100 })).map((line) => inside(line).trim());
  const headings = lines.filter((line) => line.startsWith("orchid"));
  assert.deepEqual(headings, ["orchid", "orchid · private", "orchid · work"]);
  assert.deepEqual(
    visibleRows(state({ records })).map(({ id }) => id),
    ["NBR-0004", "NBR-0002", "NBR-0001", "NBR-0003"],
  );
});

test("the open/all toggle hides and shows done and abandoned unrecorded rows", () => {
  const records = [
    unrecorded({ repository: "demo", slug: "open" }),
    unrecorded({ repository: "demo", slug: "done", spec: "done" }),
    unrecorded({ repository: "demo", slug: "abandoned", spec: "abandoned" }),
  ];
  const initial = state({ records });
  assert.deepEqual(
    visibleRows(initial).map(({ id }) => id),
    ["demo/open"],
  );
  const toggled = handleKey(initial, "a").state;
  assert.deepEqual(
    visibleRows(toggled).map(({ id }) => id),
    ["demo/abandoned", "demo/done", "demo/open"],
  );
  assert.deepEqual(
    visibleRows(handleKey(toggled, "a").state).map(({ id }) => id),
    ["demo/open"],
  );
});

test("moving the selection crosses from recorded to unrecorded rows in display order", () => {
  const records = [
    unrecorded({ repository: "alpha", slug: "draft" }),
    record({ id: "NBR-0001", repository: "zeta", slug: "first" }),
  ];
  let current = state({ records });
  assert.equal(current.selectedId, "NBR-0001");
  current = handleKey(current, "j").state;
  assert.equal(current.selectedId, "alpha/draft");
  assert.equal(handleKey(current, "j").state.selectedId, "alpha/draft");
  assert.equal(handleKey(current, "k").state.selectedId, "NBR-0001");
  const opened = handleKey(current, "enter");
  assert.deepEqual(opened.effect, { type: "load-document", changeId: "alpha/draft", documentKind: "spec" });
  const header = plain(renderReader({ ...opened.state, documentText: "# Spec" })[1]).trimEnd();
  assert.equal(header, " alpha/draft");
});

function listed(id: string, repository: string, slug: string): Change {
  return {
    id,
    volume: null,
    repository,
    slug,
    ticket: null,
    remote: null,
    branch: null,
    documents: { spec: "approved", plan: "draft", tasks: "missing" },
    mergeRequest: null,
    mergeRequestStatus: null,
    prerequisites: [],
    queued: false,
    targetMachine: null,
    claimedBy: null,
    harnessType: null,
    harnessModel: null,
    reviewRequest: false,
  };
}

test("the recorded loader reads changes through the in-memory Logbook", async () => {
  const logbook = createInMemoryLogbook({ changes: [listed("NBR-0001", "demo", "first")] });
  const rows = await loadRecorded(logbook);
  assert.deepEqual(logbook.calls, [{ operation: "list" }]);
  assert.deepEqual(rows, [
    {
      id: "NBR-0001",
      repository: "demo",
      slug: "first",
      ticket: null,
      statuses: { spec: "approved", plan: "draft", tasks: "missing" },
      volume: null,
      mergeRequestStatus: null,
      mergeRequest: null,
      branch: null,
      remote: null,
      blockedBy: [],
      queued: false,
      targetMachine: null,
      claimedBy: null,
      harnessType: null,
      source: { type: "recorded" },
    },
  ]);
});

test("the recorded loader reads the remote, branch, and merge request link", async () => {
  const delegated = {
    ...listed("NBR-0002", "demo", "delegated"),
    remote: "git@github.com:example/demo.git",
    branch: "feat/NBR-0002-delegated",
    mergeRequest: "https://github.com/example/demo/pull/7",
    mergeRequestStatus: "open",
  };
  const [row, bare] = await loadRecorded(
    createInMemoryLogbook({ changes: [delegated, listed("NBR-0003", "demo", "bare")] }),
  );
  assert.equal(row.remote, "git@github.com:example/demo.git");
  assert.equal(row.branch, "feat/NBR-0002-delegated");
  assert.equal(row.mergeRequest, "https://github.com/example/demo/pull/7");
  assert.equal(row.mergeRequestStatus, "open");
  assert.equal(bare.remote, null);
  assert.equal(bare.branch, null);
  assert.equal(bare.mergeRequest, null);
});

test("the card lists the pills and every set fact of a recorded change in order, with each blocker", () => {
  const full: ChangeRow = {
    ...record({
      id: "NBR-0029",
      repository: "nautilus-bridge",
      slug: "viewer-panels",
      ticket: "ABC-1",
      plan: "draft",
      tasks: "missing",
      blockedBy: [
        { id: "NLO-0011", reason: "approved" },
        { id: "NBR-0099", reason: "not in the Logbook" },
      ],
    }),
    volume: "work",
    mergeRequestStatus: "open",
    mergeRequest: "https://github.com/example/demo/pull/7",
    branch: "feat/NBR-0029-viewer-panels",
    remote: "git@github.com:example/demo.git",
  };
  assert.deepEqual(cardLines(full, 80), [
    "NBR-0029 viewer-panels",
    "[spec approved] [plan draft] [tasks missing] [blocked] [mr open]",
    "Repository nautilus-bridge",
    "Volume     work",
    "Ticket     ABC-1",
    "Branch     feat/NBR-0029-viewer-panels",
    "Remote     git@github.com:example/demo.git",
    "MR         https://github.com/example/demo/pull/7",
    "Blocked by NLO-0011 (approved)",
    "Blocked by NBR-0099 (not in the Logbook)",
  ]);
  const narrow = cardLines(full, 20);
  assert.deepEqual(narrow.slice(-4), [
    "Blocked by NLO-0011 ",
    "(approved)",
    "Blocked by NBR-0099 ",
    "(not in the Logbook)",
  ]);
  for (const line of narrow) assert.ok(Array.from(line).length <= 20);
});

test("the card leaves out facts that are not set and shows no merge request for an unrecorded change", () => {
  const some: ChangeRow = {
    ...record({ id: "NBR-0001", repository: "demo", slug: "first" }),
    branch: "feat/first",
    mergeRequestStatus: null,
  };
  assert.deepEqual(cardLines(some, 80), [
    "NBR-0001 first",
    "[spec approved] [plan approved] [tasks draft]",
    "Repository demo",
    "Branch     feat/first",
  ]);
  const draft = {
    ...unrecorded({ repository: "demo", slug: "draft" }),
    volume: "ignored",
    branch: "ignored",
    remote: "ignored",
    mergeRequest: "ignored",
  };
  assert.deepEqual(cardLines(draft, 80), [
    "demo/draft",
    "[spec draft] [plan missing] [tasks missing]",
    "Repository demo",
  ]);
  assert.deepEqual(cardLines(undefined, 80), ["No change selected"]);
  const colored = cardLines(some, 80, true);
  assert.ok(stylesAt(colored[0], "NBR-0001")?.has(fg("accent")));
  assert.ok(stylesAt(colored[1], " spec ")?.has(bg("success")));
  assert.ok(stylesAt(colored[1], " tasks ")?.has(bg("warning")));
  assert.ok(stylesAt(colored[2], "Repository")?.has(fg("subtext")));
});

test("a recorded row shows its merge request status at 60 columns or more", async () => {
  const open = { ...listed("NBR-0001", "demo", "first"), mergeRequestStatus: "open" };
  const none = listed("NBR-0002", "demo", "second");
  const logbook = createInMemoryLogbook({ changes: [open, none] });
  const records = [...(await loadRecorded(logbook)), unrecorded({ repository: "demo", slug: "third" })];
  const lines = renderList(state({ records, showAll: true, height: 12, width: 80 })).map(inside);
  assert.ok(lines.includes("> NBR-0001 first  ● ○ · [mr open]"), lines.join("\n"));
  assert.ok(lines.includes("  NBR-0002 second  ● ○ ·"), lines.join("\n"));
  assert.ok(lines.includes("  demo/third  ○ · ·"), lines.join("\n"));
  // A row that does not fit cuts its slug and keeps its cells on the row.
  const long = { ...records[1], slug: "a-slug-long-enough-to-wrap-the-row-at-sixty-cols" };
  const wrapped = renderList(
    state({ records: [records[0], long, records[2]], showAll: true, height: 12, width: 60 }),
  ).map(inside);
  assert.ok(
    wrapped.some((line) => /^ {2}NBR-0002 a-slug-long-.+…  ● ○ ·$/.test(line)),
    wrapped.join("\n"),
  );
  assert.ok(wrapped.includes("  demo/third  ○ · ·"), wrapped.join("\n"));
  const short = plain(renderList(state({ records, showAll: true, height: 12, width: 50 })).join("\n"));
  assert.match(short, /> NBR-0001 {2}● ○ ·/);
  assert.doesNotMatch(short, /\[mr /);
});

test("blocked rows show the marker before mr only for open recorded changes at 60 columns", async () => {
  const prerequisites = [{ id: "NLO-0011", status: "approved" }];
  const blockedOpen = {
    ...listed("NBR-0010", "demo", "blocked"),
    prerequisites,
    mergeRequestStatus: "open",
  };
  const unblockedOpen = { ...listed("NBR-0011", "demo", "unblocked"), mergeRequestStatus: "open" };
  const blockedDone = {
    ...listed("NBR-0012", "demo", "done"),
    prerequisites,
    mergeRequestStatus: "merged",
    documents: { spec: "done", plan: "draft", tasks: "missing" },
  };
  const blockedAbandoned = {
    ...listed("NBR-0013", "demo", "abandoned"),
    prerequisites,
    mergeRequestStatus: "closed",
    documents: { spec: "abandoned", plan: "draft", tasks: "missing" },
  };
  const logbook = createInMemoryLogbook({ changes: [blockedOpen, unblockedOpen, blockedDone, blockedAbandoned] });
  const records = [...(await loadRecorded(logbook)), unrecorded({ repository: "demo", slug: "unrecorded" })];
  const lines = renderList(state({ records, showAll: true, height: 16, width: 60 })).map(inside);
  assert.ok(lines.includes("> NBR-0010 blocked  ● ○ · [blocked] [mr open]"), lines.join("\n"));
  assert.ok(lines.includes("  NBR-0011 unblocked  ● ○ · [mr open]"), lines.join("\n"));
  // A row that does not fit cuts its slug and keeps every pill.
  const long = { ...records[0], slug: "blocked-with-a-slug-long-enough-to-wrap-it" };
  const wrapped = renderList(state({ records: [long, ...records.slice(1)], showAll: true, height: 16, width: 60 })).map(
    inside,
  );
  assert.ok(
    wrapped.some((line) => /^> NBR-0010 blocked-with.{3,}…  ● ○ · \[blocked\] \[mr open\]$/.test(line)),
    wrapped.join("\n"),
  );
  const unblockedRow = lines.findIndex((line) => line.includes("NBR-0011 unblocked"));
  const doneRow = lines.findIndex((line) => line.includes("NBR-0012 done"));
  const abandonedRow = lines.findIndex((line) => line.includes("NBR-0013 abandoned"));
  const unrecordedRow = lines.findIndex((line) => line.includes("demo/unrecorded"));
  assert.doesNotMatch(lines.slice(unblockedRow, doneRow).join("\n"), /\bblocked\b/);
  assert.doesNotMatch(lines.slice(doneRow, abandonedRow).join("\n"), /\bblocked\b/);
  assert.doesNotMatch(lines.slice(abandonedRow, unrecordedRow).join("\n"), /\bblocked\b/);
  assert.doesNotMatch(lines.slice(unrecordedRow).join("\n"), /\bblocked\b/);

  const short = plain(renderList(state({ records, showAll: true, height: 16, width: 50 })).join("\n"));
  assert.doesNotMatch(short, /\[blocked\]|\[mr /);
});

test("queued and claimed rows show their badge after blocked and before mr at 60 columns", async () => {
  const queuedOpen = {
    ...listed("NBR-0020", "demo", "queued"),
    queued: true,
    targetMachine: "laptop-1",
    branch: "feat/q",
    harnessType: "pi",
  };
  const claimedOpen = {
    ...listed("NBR-0021", "demo", "claimed"),
    queued: true,
    claimedBy: "laptop-1",
    harnessType: "pi",
    branch: "feat/c",
    mergeRequestStatus: "open",
  };
  const blockedQueued = {
    ...listed("NBR-0022", "demo", "blocked-queued"),
    queued: true,
    mergeRequestStatus: "open",
    prerequisites: [{ id: "NLO-0011", status: "approved" }],
  };
  const claimedDone = {
    ...listed("NBR-0023", "demo", "done"),
    queued: true,
    claimedBy: "laptop-1",
    harnessType: "pi",
    documents: { spec: "done", plan: "approved", tasks: "approved" },
  };
  const queuedAbandoned = {
    ...listed("NBR-0024", "demo", "abandoned"),
    queued: true,
    harnessType: "pi",
    documents: { spec: "abandoned", plan: "approved", tasks: "approved" },
  };
  const logbook = createInMemoryLogbook({
    changes: [queuedOpen, claimedOpen, blockedQueued, claimedDone, queuedAbandoned],
  });
  const records = [...(await loadRecorded(logbook)), unrecorded({ repository: "demo", slug: "unrecorded" })];
  const lines = renderList(state({ records, showAll: true, height: 20, width: 99 })).map(plain);
  const row = (id: string) => lines.find((line) => line.includes(id)) ?? "";
  assert.match(row("NBR-0020"), /NBR-0020 queued  ● ○ · \[Queued for laptop-1\] \[pi\] *(│|$)/);
  assert.match(row("NBR-0021"), /NBR-0021 claimed  ● ○ · \[@laptop-1\] \[mr open\]/);
  assert.doesNotMatch(row("NBR-0021"), /\[pi\]|no harness/);
  assert.match(row("NBR-0022"), /NBR-0022 blocked-queued  ● ○ · \[blocked\] \[no harness\] \[mr open\] *(│|$)/);
  assert.doesNotMatch(row("NBR-0023"), /\[pi\]|@laptop-1|no harness/);
  assert.doesNotMatch(row("NBR-0024"), /\[pi\]|@/);
  assert.doesNotMatch(row("demo/unrecorded"), /\[pi\]|no harness|@|\[mr /);

  const short = plain(renderList(state({ records, showAll: true, height: 20, width: 50 })).join("\n"));
  assert.doesNotMatch(short, /\[pi\]|no harness|@laptop-1|\[mr /);
});

test("queued workflow lines and pills show the target machine", () => {
  const pinned = {
    ...record({ id: "NBR-0025", repository: "demo", slug: "pinned" }),
    queued: true,
    targetMachine: "laptop-1",
    harnessType: "pi",
  };
  const pinnedRow = changeRowLines(pinned, undefined, 120, false)[0];
  const pinnedCard = cardLines(pinned, 100).join("\n");
  assert.ok(pinnedRow.includes("[Queued for laptop-1]"));
  assert.ok(pinnedCard.includes("Queued for laptop-1"));
  assert.ok(pinnedCard.includes("[pi]"));

  const unpinned = { ...pinned, targetMachine: null };
  const unpinnedRow = changeRowLines(unpinned, undefined, 120, false)[0];
  const unpinnedCard = cardLines(unpinned, 100).join("\n");
  assert.ok(!unpinnedRow.includes("Queued for laptop-1"));
  assert.ok(!unpinnedCard.includes("Queued for laptop-1"));
  assert.ok(unpinnedCard.includes("Queued"));
  assert.ok(unpinnedRow.includes("[pi]"));
});

test("queued harness and review pills show the recorded model and request", async () => {
  const queued = {
    ...record({
      id: "NBR-0025",
      repository: "demo",
      slug: "queued",
      harnessModel: "opus",
      reviewRequest: true,
    }),
    queued: true,
    harnessType: "claude",
  };
  const row = changeRowLines(queued, undefined, 120, false)[0];
  const card = cardLines(queued, 120);
  assert.match(row, /\[claude · opus\] \[review\]/);
  assert.match(card[1], /\[claude · opus\] \[review\]/);
  assert.ok(card.some((line) => /Harness\s+claude, model opus/.test(line)));
  assert.ok(card.some((line) => /Review\s+requested/.test(line)));

  const colored = changeRowLines(queued, undefined, 120, true)[0];
  assert.ok(stylesAt(colored, " claude · opus ")?.has(bg("info")), colored);
  assert.ok(stylesAt(colored, " review ")?.has(bg("info")), colored);

  const old = { ...queued, harnessModel: null, reviewRequest: false };
  assert.equal(changeRowLines(old, undefined, 120, false)[0].includes("claude ·"), false);
  assert.equal(changeRowLines(old, undefined, 120, false)[0].includes("[review]"), false);
  assert.ok(cardLines(old, 120).some((line) => /Harness\s+claude$/.test(line)));
  assert.equal(
    cardLines(old, 120).some((line) => /Review\s+requested/.test(line)),
    false,
  );

  const loaded = await loadRecorded(
    createInMemoryLogbook({
      changes: [
        {
          ...listed("NBR-0026", "demo", "loaded"),
          harnessType: "claude",
          harnessModel: "opus",
          reviewRequest: true,
        },
      ],
    }),
  );
  assert.equal(loaded[0].harnessModel, "opus");
  assert.equal(loaded[0].reviewRequest, true);
});

test("queued harness pills show known and unknown values on rows and cards", () => {
  for (const [harnessType, tone] of [
    ["claude", "info"],
    ["pi", "info"],
    ["copilot", "info"],
    ["codex", "neutral"],
  ] as const) {
    const queued = { ...record({ id: "NBR-0025", repository: "demo", slug: "queued" }), queued: true, harnessType };
    const row = changeRowLines(queued, undefined, 120, false)[0];
    const card = cardLines(queued, 100);
    assert.match(row, new RegExp(`\\[${harnessType}\\]`));
    assert.match(card[1], new RegExp(`\\[${harnessType}\\]`));
    assert.doesNotMatch(row, /\[queued\]/);
    assert.doesNotMatch(card[1], /\[queued\]/);
    const coloredRow = changeRowLines(queued, undefined, 120, true)[0];
    const coloredCard = cardLines(queued, 100, true)[1];
    assert.ok(stylesAt(coloredRow, ` ${harnessType} `)?.has(bg(tone)), coloredRow);
    assert.ok(stylesAt(coloredCard, ` ${harnessType} `)?.has(bg(tone)), coloredCard);
  }

  for (const harnessType of [null, ""] as const) {
    const queued = {
      ...record({ id: "NBR-0026", repository: "demo", slug: "missing-harness" }),
      queued: true,
      harnessType,
    };
    const row = changeRowLines(queued, undefined, 120, false)[0];
    const card = cardLines(queued, 100);
    assert.match(row, /\[no harness\]/);
    assert.match(card[1], /\[no harness\]/);
    const coloredRow = changeRowLines(queued, undefined, 120, true)[0];
    const coloredCard = cardLines(queued, 100, true)[1];
    assert.ok(stylesAt(coloredRow, " no harness ")?.has(bg("warning")), coloredRow);
    assert.ok(stylesAt(coloredCard, " no harness ")?.has(bg("warning")), coloredCard);
  }

  const noColor = colorDepth({ NO_COLOR: "1", COLORTERM: "truecolor" }) === "none";
  assert.equal(noColor, true);
  const known = changeRowLines(
    { ...record({ id: "NBR-0027", repository: "demo", slug: "known" }), queued: true, harnessType: "claude" },
    undefined,
    120,
    !noColor,
  )[0];
  const missing = changeRowLines(
    { ...record({ id: "NBR-0028", repository: "demo", slug: "missing" }), queued: true },
    undefined,
    120,
    !noColor,
  )[0];
  assert.match(known, /\[claude\]/);
  assert.match(missing, /\[no harness\]/);
});

test("the card shows concise queued and claimed notes below the Blocked by line", async () => {
  const logbook = createInMemoryLogbook({
    changes: [
      {
        ...listed("NBR-0020", "demo", "queued"),
        queued: true,
        branch: "feat/q",
        harnessType: "claude",
        prerequisites: [{ id: "NLO-0011", status: "approved" }],
      },
      {
        ...listed("NBR-0021", "demo", "claimed"),
        queued: true,
        claimedBy: "laptop-1",
        branch: "feat/c",
        harnessType: "pi",
      },
      { ...listed("NBR-0022", "demo", "plain") },
      {
        ...listed("NBR-0023", "demo", "done"),
        queued: true,
        claimedBy: "laptop-1",
        harnessType: "pi",
        documents: { spec: "done", plan: "approved", tasks: "approved" },
      },
    ],
  });
  const records = await loadRecorded(logbook);
  const details = (id: string) =>
    cardLines(
      records.find((record) => record.id === id),
      100,
    );
  const queued = details("NBR-0020");
  assert.deepEqual(queued.slice(-2), ["Blocked by NLO-0011 (approved)", "Queued"]);
  assert.equal(details("NBR-0021").at(-1), "Claimed by laptop-1");
  assert.doesNotMatch(`${queued.at(-1)} ${details("NBR-0021").at(-1)}`, /branch/i);
  assert.doesNotMatch(details("NBR-0022").join("\n"), /Queued|Claimed by/);
  assert.doesNotMatch(details("NBR-0023").join("\n"), /Claimed by/);
  const reader = plain(
    renderReader(
      state({
        screen: "reader",
        records,
        selectedId: "NBR-0021",
        documentText: "# Document",
        width: 99,
      }),
    ).join("\n"),
  );
  assert.match(reader, /Claimed by laptop-1/);
  assert.doesNotMatch(reader, /Claimed by laptop-1, branch/);
});

test("the card shows Harness for open, done, and abandoned changes only when set", () => {
  const open = {
    ...record({ id: "NBR-0031", repository: "demo", slug: "open" }),
    queued: true,
    harnessType: "pi",
    branch: "feat/open",
    remote: "git@example.test:demo/repo.git",
    mergeRequest: "https://example.test/pr/1",
  };
  const done = {
    ...record({ id: "NBR-0032", repository: "demo", slug: "done", spec: "done" }),
    queued: true,
    harnessType: "pi",
  };
  const abandoned = {
    ...record({ id: "NBR-0033", repository: "demo", slug: "abandoned", spec: "abandoned" }),
    harnessType: "pi",
  };
  const missing = { ...record({ id: "NBR-0034", repository: "demo", slug: "missing" }), harnessType: null };
  const openLines = cardLines(open, 120);
  const doneLines = cardLines(done, 120);
  const abandonedLines = cardLines(abandoned, 120);
  assert.match(openLines.join("\n"), /Harness\s+pi/);
  assert.match(doneLines.join("\n"), /Harness\s+pi/);
  assert.match(abandonedLines.join("\n"), /Harness\s+pi/);
  assert.doesNotMatch(cardLines(missing, 120).join("\n"), /Harness/);
  const orderedFacts = openLines.filter((line) => /^(Branch|Remote|MR|Harness)\s/.test(line));
  assert.deepEqual(
    orderedFacts.map((line) => line.trim().split(/\s+/)[0]),
    ["Branch", "Remote", "MR", "Harness"],
  );
});

test("the reader shows blocking prerequisites and drops the line after refresh", async () => {
  const prerequisites = [
    { id: "NLO-0011", status: "approved" },
    { id: "NCH-0009", status: "abandoned" },
    { id: "NBR-0099", status: null },
  ];
  const blockedLogbook = createInMemoryLogbook({
    changes: [
      {
        ...listed("NBR-0023", "demo", "prerequisite-gate"),
        prerequisites,
      },
    ],
  });
  const [blocked] = await loadRecorded(blockedLogbook);
  const current = state({
    screen: "reader",
    records: [blocked],
    selectedId: blocked.id,
    documentText: "# Document",
  });
  const readerLines = renderReader({ ...current, height: 16 }).map((line) => plain(line).trim());
  const firstBlocker = readerLines.indexOf("Blocked by NLO-0011 (approved)");
  assert.ok(firstBlocker > 0, readerLines.join("\n"));
  assert.deepEqual(readerLines.slice(firstBlocker, firstBlocker + 4), [
    "Blocked by NLO-0011 (approved)",
    "Blocked by NCH-0009 (abandoned)",
    "Blocked by NBR-0099 (not in the Logbook)",
    "[spec] plan tasks",
  ]);
  assert.equal(readerLines[firstBlocker + 4], "◆ Document", "the card sits above the switcher and the document");
  assert.equal(readerLines.filter((line) => line.startsWith("Blocked by")).length, 3);

  const unblockedLogbook = createInMemoryLogbook({
    changes: [
      {
        ...listed("NBR-0023", "demo", "prerequisite-gate"),
        prerequisites: prerequisites.map(({ id }) => ({ id, status: "done" })),
      },
    ],
  });
  const [unblocked] = await loadRecorded(unblockedLogbook);
  const refreshed = applyRefresh(current, [unblocked]);
  assert.doesNotMatch(plain(renderReader(refreshed).join("\n")), /Blocked by/);
  assert.doesNotMatch(plain(renderList(refreshed).join("\n")), /\bblocked\b/);
});

test("the recorded loader ignores deprecated paths and drops entries without statuses", async () => {
  const outside = Object.assign(listed("NBR-0002", "demo", "outside"), { path: "../x" });
  const absolute = Object.assign(listed("NBR-0003", "demo", "absolute"), { path: "/etc" });
  const incomplete = {
    ...listed("NBR-0004", "demo", "incomplete"),
    documents: { spec: "approved", plan: "draft", tasks: undefined },
  };
  const logbook = createInMemoryLogbook({
    changes: [listed("NBR-0001", "demo", "first"), outside, absolute, incomplete],
  });
  assert.equal(outside.path, "../x");
  assert.deepEqual(
    (await loadRecorded(logbook)).map(({ id }) => id),
    ["NBR-0001", "NBR-0002", "NBR-0003"],
  );
});

test("the recorded loader reports Logbook list failures", async () => {
  const logbook = createInMemoryLogbook({ changes: [listed("NBR-0001", "demo", "first")] });
  logbook.failures.list = "Logbook list failed: boom";
  await assert.rejects(loadRecorded(logbook), /Logbook list failed: boom/);
});

test("a failing or invalid Logbook list keeps the last rows, shows the error, and recovers", async () => {
  const logbook = createInMemoryLogbook({ changes: [listed("NBR-0001", "demo", "first")] });
  let unrecordedRows = [unrecorded({ repository: "demo", slug: "draft" })];
  const source: ViewSource = {
    recorded: () => loadRecorded(logbook),
    unrecorded: async () => unrecordedRows,
    readDocument: async () => ({ text: null }),
  };
  const refresh = async (current: ViewState) => applyLoad(current, await loadRows(source, current.records));
  const ids = (current: ViewState) => visibleRows(current).map(({ id }) => id);

  let current = await refresh(state());
  assert.deepEqual(ids(current), ["NBR-0001", "demo/draft"]);
  assert.equal(current.error, undefined);

  unrecordedRows = [...unrecordedRows, unrecorded({ repository: "demo", slug: "later" })];
  logbook.failures.list = "Logbook list failed: list exploded";
  current = await refresh(current);
  assert.deepEqual(ids(current), ["NBR-0001", "demo/draft", "demo/later"]);
  assert.match(current.error ?? "", /Logbook list failed: list exploded/);
  assert.match(plain(renderList(current).join("\n")), /Error: Logbook list failed: list exploded/);

  logbook.failures.list = "Logbook list returned invalid JSON";
  current = await refresh(current);
  assert.deepEqual(ids(current), ["NBR-0001", "demo/draft", "demo/later"]);
  assert.match(current.error ?? "", /Logbook list returned invalid JSON/);

  delete logbook.failures.list;
  logbook.changes.push(listed("NBR-0002", "demo", "second"));
  current = await refresh(current);
  assert.deepEqual(ids(current), ["NBR-0001", "NBR-0002", "demo/draft", "demo/later"]);
  assert.equal(current.error, undefined);
});

test("refresh keeps read warnings and prior sync items when volumes fails", async () => {
  const previous = [
    {
      name: "private",
      sync: { state: "synced" as const, ahead: 0, behind: 0, lastFetchSecondsAgo: 12 },
    },
  ];
  const logbook = createInMemoryLogbook({
    changes: [listed("NBR-0001", "demo", "first")],
    volumeRecords: previous,
    readWarnings: { list: ["list warning"], volumes: ["volume warning"] },
  });
  const source = viewSource(logbook, "/tmp/nautilus-view-test");
  const rows = await loadRows(source, []);
  const volumes = await loadVolumes(logbook, []);
  let current = applySyncRefresh(applyLoad(state(), rows), rows.warnings, volumes);

  assert.deepEqual(current.syncVolumes, previous);
  assert.equal(current.warning, "list warning; volume warning");
  assert.deepEqual(
    logbook.calls.map(({ operation }) => operation),
    ["list", "volumes"],
  );

  logbook.failures.volumes = "Logbook volumes failed: unavailable";
  logbook.readWarnings.list = [];
  logbook.readWarnings.volumes = [];
  const nextRows = await loadRows(source, current.records);
  const failedVolumes = await loadVolumes(logbook, current.syncVolumes ?? []);
  current = applySyncRefresh(applyLoad(current, nextRows), nextRows.warnings, failedVolumes);
  assert.deepEqual(current.syncVolumes, previous);
  assert.equal(current.warning, "Logbook volumes failed: unavailable");

  delete logbook.failures.volumes;
  const recoveredRows = await loadRows(source, current.records);
  const recoveredVolumes = await loadVolumes(logbook, current.syncVolumes ?? []);
  current = applySyncRefresh(applyLoad(current, recoveredRows), recoveredRows.warnings, recoveredVolumes);
  assert.equal(current.warning, undefined);
  assert.deepEqual(
    logbook.calls.map(({ operation }) => operation),
    ["list", "volumes", "list", "volumes", "list", "volumes"],
  );
});

test("a failing unrecorded loader keeps the last unrecorded rows and the recorded rows still load", async () => {
  let fail = false;
  const source: ViewSource = {
    recorded: async () => [record({ id: "NBR-0001", repository: "demo", slug: "first" })],
    unrecorded: async () => {
      if (fail) throw new Error("tmp unreadable");
      return [unrecorded({ repository: "demo", slug: "draft" })];
    },
    readDocument: async () => ({ text: null }),
  };
  let current = applyLoad(state(), await loadRows(source, []));
  fail = true;
  current = applyLoad(current, await loadRows(source, current.records));
  assert.deepEqual(
    visibleRows(current).map(({ id }) => id),
    ["NBR-0001", "demo/draft"],
  );
  assert.equal(current.error, "tmp unreadable");
});

async function temporaryFolder(): Promise<string> {
  return mkdtemp(join(tmpdir(), "bridge-view-test-"));
}

// Writes an unrecorded change; a status of undefined leaves the document out.
async function seedUnrecorded(
  temporary: string,
  id: string,
  documents: Partial<Record<"spec" | "plan" | "tasks", string>>,
): Promise<string> {
  const folder = join(temporary, "nautilus-bridge", ...id.split("/"));
  await mkdir(folder, { recursive: true });
  for (const [name, text] of Object.entries(documents)) await writeFile(join(folder, `${name}.md`), text);
  return folder;
}

const frontmatter = (status: string) => `---\nstatus: ${status}\n---\n\n# Document\n`;

test("the unrecorded loader lists each change folder with the status of its three documents", async () => {
  const temporary = await temporaryFolder();
  try {
    await seedUnrecorded(temporary, "zeta/later", {
      spec: frontmatter("approved"),
      plan: frontmatter("approved"),
      tasks: frontmatter("draft"),
    });
    const folder = await seedUnrecorded(temporary, "demo/sample", {
      spec: frontmatter("approved"),
      plan: "# No frontmatter\n",
    });
    const rows = await loadUnrecorded(temporary);
    const sample = rows.find(({ id }) => id === "demo/sample");
    assert.deepEqual(sample, {
      id: "demo/sample",
      repository: "demo",
      slug: "sample",
      ticket: null,
      statuses: { spec: "approved", plan: "invalid", tasks: "missing" },
      blockedBy: [],
      source: { type: "unrecorded", folder },
    });
    assert.deepEqual(
      visibleRows(state({ records: rows })).map(
        ({ id, statuses }) => `${id} ${statuses.spec}/${statuses.plan}/${statuses.tasks}`,
      ),
      ["demo/sample approved/invalid/missing", "zeta/later approved/approved/draft"],
    );
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
});

test("the unrecorded loader gives no rows and no error without a nautilus-bridge folder", async () => {
  const temporary = await temporaryFolder();
  try {
    assert.deepEqual(await loadUnrecorded(temporary), []);
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
});

test("the unrecorded loader skips a linked folder and a change with a linked document", async () => {
  const temporary = await temporaryFolder();
  try {
    const elsewhere = await seedUnrecorded(join(temporary, "elsewhere"), "demo/target", {
      spec: frontmatter("approved"),
    });
    await seedUnrecorded(temporary, "demo/safe", { spec: frontmatter("draft") });
    await mkdir(join(temporary, "nautilus-bridge", "linked"), { recursive: true });
    await symlink(join(elsewhere, ".."), join(temporary, "nautilus-bridge", "linked", "repository"));
    await symlink(elsewhere, join(temporary, "nautilus-bridge", "demo", "linked-folder"));
    const linkedDocument = await seedUnrecorded(temporary, "demo/linked-spec", {});
    await symlink(join(elsewhere, "spec.md"), join(linkedDocument, "spec.md"));
    assert.deepEqual(
      (await loadUnrecorded(temporary)).map(({ id }) => id),
      ["demo/safe"],
    );
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
});

test("the unrecorded loader skips folders and documents of another user", async () => {
  const temporary = await temporaryFolder();
  const getuid = process.getuid;
  try {
    await seedUnrecorded(temporary, "demo/sample", { spec: frontmatter("approved") });
    assert.equal((await loadUnrecorded(temporary)).length, 1);
    const user = getuid?.call(process);
    if (user === undefined) return;
    process.getuid = () => user + 1;
    assert.deepEqual(await loadUnrecorded(temporary), []);
  } finally {
    if (getuid) process.getuid = getuid;
    else delete process.getuid;
    await rm(temporary, { recursive: true, force: true });
  }
});

test("the reader opens recorded and unrecorded documents with the same keys", async () => {
  const temporary = await temporaryFolder();
  try {
    const id = "NBR-0001";
    await seedUnrecorded(temporary, "demo/draft", { spec: "# Unrecorded spec\n" });
    const document = (body: string): LogbookDocument => ({
      text: `---\nstatus: approved\n---\n\n${body}`,
      body,
      status: "approved",
      frontmatter: { status: "approved" },
    });
    const logbook = createInMemoryLogbook({
      changes: [listed(id, "demo", "first")],
      documents: { [id]: { spec: document("# Recorded spec\n"), plan: document("# Recorded plan\n") } },
    });
    const source = viewSource(logbook, temporary);
    let current = applyLoad(state(), await loadRows(source, []));
    const open = async (key: string) => {
      const { state: next, effect } = handleKey(current, key);
      current = next;
      if (effect?.type !== "load-document") return;
      const row = current.records.find(({ id }) => id === effect.changeId)!;
      const document = await source.readDocument(row, effect.documentKind);
      current = { ...current, documentText: document.text, error: document.error };
    };
    const shown = () => plain(renderReader(current).join("\n"));

    current = { ...current, height: 24 };
    await open("enter");
    assert.match(shown(), /NBR-0001 first/);
    assert.match(shown(), /\[spec\] plan tasks/);
    assert.match(shown(), /◆ Recorded spec/);
    await open("2");
    assert.match(shown(), /spec \[plan\] tasks/);
    assert.match(shown(), /◆ Recorded plan/);
    await open("3");
    assert.match(shown(), /spec plan \[tasks\]/);
    assert.match(shown(), /tasks\.md does not exist yet/);
    assert.equal(current.error, undefined);
    logbook.failures.document = "Logbook show --document failed: plan read failed";
    await open("2");
    assert.match(shown(), /Error: Logbook show --document failed: plan read failed/);
    assert.match(current.error ?? "", /plan read failed/);
    delete logbook.failures.document;

    await open("q");
    await open("j");
    await open("enter");
    assert.match(shown(), / demo\/draft/);
    assert.match(shown(), /\[spec\] plan tasks/);
    assert.match(shown(), /◆ Unrecorded spec/);
    await open("2");
    assert.match(shown(), /plan\.md does not exist yet/);
    assert.equal(current.error, undefined);
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
});

test("the reader uses the Logbook document operation and reports its error", async () => {
  const temporary = await temporaryFolder();
  try {
    const logbook = createInMemoryLogbook({
      changes: [listed("NBR-0002", "demo", "outside")],
      readWarnings: { document: ["document warning"] },
    });
    logbook.failures.document = "Logbook show --document failed: document read failed";
    const source = viewSource(logbook, temporary);
    const [row] = await source.recorded();
    const result = await source.readDocument(row, "spec");
    assert.deepEqual(result, {
      text: null,
      error: "Logbook show --document failed: document read failed",
      warnings: ["document warning"],
    });
    const withWarning = applyDocumentLoad(
      state({ records: [row], screen: "reader", selectedId: row.id }),
      1,
      { id: 1, selectedId: row.id, documentKind: "spec" },
      result,
    );
    assert.equal(withWarning.warning, "document warning");
    assert.deepEqual(logbook.calls, [
      { operation: "list" },
      { operation: "document", changeId: "NBR-0002", document: "spec" },
    ]);
    const reader = state({ records: [row], screen: "reader", selectedId: row.id, error: result.error });
    assert.match(plain(renderReader(reader).join("\n")), /Error: Logbook show --document failed: document read failed/);

    const folder = await seedUnrecorded(temporary, "demo/linked", {});
    await mkdir(join(temporary, "x"), { recursive: true });
    await writeFile(join(temporary, "x", "spec.md"), "secret");
    await symlink(join(temporary, "x", "spec.md"), join(folder, "spec.md"));
    const linked = unrecorded({ repository: "demo", slug: "linked" });
    const unsafe = await source.readDocument({ ...linked, source: { type: "unrecorded", folder } }, "spec");
    assert.equal(unsafe.text, null);
    assert.match(unsafe.error ?? "", /not safe to read: .*spec\.md is a link/);
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
});

// Drives the viewer's keys and refresh against a source the way runViewer
// does: a load-document effect and a refresh read the current document
// through the source and apply it with applyDocumentLoad.
function viewerDriver(source: ViewSource, initial: ViewState) {
  let current = initial;
  let loadId = 0;
  const load = async () => {
    if (!current.selectedId) return;
    const request = { id: ++loadId, selectedId: current.selectedId, documentKind: current.documentKind };
    const row = current.records.find(({ id }) => id === current.selectedId)!;
    current = applyDocumentLoad(current, loadId, request, await source.readDocument(row, current.documentKind));
  };
  return {
    get state() {
      return current;
    },
    set state(next: ViewState) {
      current = next;
    },
    async key(key: string) {
      const { state: next, effect } = handleKey(current, key);
      current = next;
      if (effect?.type === "load-document") await load();
    },
    async refresh() {
      current = applyLoad(current, await loadRows(source, current.records));
      await load();
    },
  };
}

const documentCalls = (logbook: ReturnType<typeof createInMemoryLogbook>, document: string) =>
  logbook.calls.filter((call) => call.operation === "document" && call.document === document);

const hasErrorLine = (lines: string[]) => lines.some((line) => /Error:/.test(plain(line)));

test("a recorded document listed as missing is not read through the Logbook", async () => {
  const logbook = createInMemoryLogbook({ changes: [listed("NBR-0001", "demo", "first")] });
  logbook.failures.document = "NBR-0001 has no tasks";
  const source = viewSource(logbook, "/tmp/nautilus-view-test");
  const [row] = await source.recorded();
  assert.deepEqual(await source.readDocument(row, "tasks"), { text: null });
  assert.deepEqual(documentCalls(logbook, "tasks"), []);
});

test("the reader shows a recorded tasks document listed as missing without an error", async () => {
  const logbook = createInMemoryLogbook({ changes: [listed("NBR-0001", "demo", "first")] });
  logbook.failures.document = "NBR-0001 has no tasks";
  const driver = viewerDriver(viewSource(logbook, "/tmp/nautilus-view-test"), state({ height: 24 }));
  await driver.refresh();
  await driver.key("enter");
  await driver.key("3");
  const reader = renderReader(driver.state);
  assert.match(plain(reader.join("\n")), /tasks\.md does not exist yet/);
  assert.equal(hasErrorLine(reader), false);
  assert.equal(driver.state.error, undefined);

  await driver.refresh();
  assert.match(plain(renderReader(driver.state).join("\n")), /tasks\.md does not exist yet/);
  assert.equal(hasErrorLine(renderReader(driver.state)), false);
  assert.equal(driver.state.error, undefined);

  await driver.key("escape");
  assert.equal(driver.state.screen, "list");
  assert.equal(hasErrorLine(renderList(driver.state)), false);
  assert.deepEqual(documentCalls(logbook, "tasks"), []);
});

test("the split layout shows a recorded tasks document listed as missing without an error", async () => {
  const ready = {
    ...listed("NBR-0001", "demo", "ready"),
    documents: { spec: "approved", plan: "approved", tasks: "draft" },
  };
  const logbook = createInMemoryLogbook({ changes: [ready, listed("NBR-0002", "demo", "open")] });
  const driver = viewerDriver(viewSource(logbook, "/tmp/nautilus-view-test"), state({ width: 120, height: 24 }));
  await driver.refresh();
  await driver.key("3");
  assert.equal(driver.state.selectedId, "NBR-0001");
  assert.equal(documentCalls(logbook, "tasks").length, 1);

  logbook.failures.document = "NBR-0002 has no tasks";
  await driver.key("j");
  assert.equal(driver.state.selectedId, "NBR-0002");
  assert.equal(driver.state.documentKind, "tasks");
  await driver.refresh();
  const split = renderSplit(driver.state);
  assert.match(plain(split.join("\n")), /tasks\.md does not exist yet/);
  assert.equal(hasErrorLine(split), false);
  assert.equal(driver.state.error, undefined);
  assert.deepEqual(
    documentCalls(logbook, "tasks").map(({ changeId }) => changeId),
    ["NBR-0001"],
  );
});

test("an abandoned change shown with a reads no missing tasks document", async () => {
  const abandoned = {
    ...listed("NBR-0003", "demo", "dropped"),
    documents: { spec: "abandoned", plan: "missing", tasks: "missing" },
  };
  const logbook = createInMemoryLogbook({ changes: [abandoned] });
  logbook.failures.document = "NBR-0003 has no tasks";
  const driver = viewerDriver(viewSource(logbook, "/tmp/nautilus-view-test"), state({ width: 120, height: 24 }));
  await driver.refresh();
  assert.equal(driver.state.selectedId, null);
  await driver.key("a");
  assert.equal(driver.state.selectedId, "NBR-0003");
  await driver.key("3");
  await driver.refresh();
  const split = renderSplit(driver.state);
  assert.match(plain(split.join("\n")), /tasks\.md does not exist yet/);
  assert.equal(hasErrorLine(split), false);
  assert.equal(driver.state.error, undefined);
  assert.deepEqual(documentCalls(logbook, "tasks"), []);
});

test("a refresh reads a tasks document once the list no longer marks it missing", async () => {
  const logbook = createInMemoryLogbook({ changes: [listed("NBR-0001", "demo", "first")] });
  const driver = viewerDriver(viewSource(logbook, "/tmp/nautilus-view-test"), state({ height: 24 }));
  await driver.refresh();
  await driver.key("enter");
  await driver.key("3");
  assert.deepEqual(documentCalls(logbook, "tasks"), []);

  logbook.changes[0].documents.tasks = "draft";
  logbook.documents["NBR-0001"] = {
    tasks: {
      text: "---\nstatus: draft\n---\n\n# Recorded tasks\n",
      body: "# Recorded tasks\n",
      status: "draft",
      frontmatter: { status: "draft" },
    },
  };
  await driver.refresh();
  assert.deepEqual(documentCalls(logbook, "tasks"), [
    { operation: "document", changeId: "NBR-0001", document: "tasks" },
  ]);
  const reader = renderReader(driver.state);
  assert.match(plain(reader.join("\n")), /◆ Recorded tasks/);
  assert.equal(hasErrorLine(reader), false);
  assert.equal(driver.state.error, undefined);
});

test("a failing read of a recorded plan listed as draft still shows the Logbook's error", async () => {
  const logbook = createInMemoryLogbook({ changes: [listed("NBR-0001", "demo", "first")] });
  logbook.failures.document = "Logbook show --document failed: plan read failed";
  const driver = viewerDriver(viewSource(logbook, "/tmp/nautilus-view-test"), state({ width: 120, height: 24 }));
  await driver.refresh();
  await driver.key("2");
  await driver.refresh();
  assert.equal(documentCalls(logbook, "plan").length, 2);
  assert.match(plain(renderSplit(driver.state).join("\n")), /Error: Logbook show --document failed: plan read failed/);
  assert.match(driver.state.error ?? "", /plan read failed/);
});

// Runs the viewer as if in a terminal, recording what it writes. Raw mode
// would only be set once the screen is drawn.
// What the running viewer has written so far, for tests that look at the
// screen before quitting.
let writtenSoFar = (): string => "";

type TerminalOptions = Omit<ViewerOptions, "processes"> & { processes?: ViewerProcesses };

// Process ports that start nothing: each start or command is recorded and
// fails, so a test sees any process the viewer tries to reach.
function refusingProcesses(starts: string[] = []): ViewerProcesses {
  return {
    start: (command, args) => {
      starts.push([command, ...args].join(" "));
      throw new Error("the viewer must not start a process here");
    },
    commandRunner: () => async (command, args) => {
      starts.push([command, ...args].join(" "));
      return { code: 1, stdout: "", stderr: "the viewer must not run a command here" };
    },
  };
}

async function runInTerminal(
  options: TerminalOptions,
  onRawMode?: () => void,
): Promise<{ code: number; stdout: string; stderr: string; raw: boolean }> {
  const saved = {
    inputTTY: process.stdin.isTTY,
    outputTTY: process.stdout.isTTY,
    inputRaw: process.stdin.isRaw,
    setRawMode: process.stdin.setRawMode,
    stdout: process.stdout.write,
    stderr: process.stderr.write,
  };
  let stdout = "";
  let stderr = "";
  let raw = false;
  writtenSoFar = () => stdout;
  process.stdin.isTTY = true;
  process.stdout.isTTY = true;
  process.stdin.setRawMode = ((mode: boolean) => {
    raw = mode;
    process.stdin.isRaw = mode;
    if (mode) onRawMode?.();
    return process.stdin;
  }) as typeof process.stdin.setRawMode;
  process.stdout.write = ((chunk: string | Uint8Array) => {
    const text = String(chunk);
    if (text.includes("test:")) {
      return saved.stdout.call(process.stdout, chunk);
    }
    stdout += text;
    return true;
  }) as typeof process.stdout.write;
  process.stderr.write = ((chunk: string | Uint8Array) => {
    stderr += String(chunk);
    return true;
  }) as typeof process.stderr.write;
  try {
    const code = await runViewer({ processes: refusingProcesses(), ...options });
    return { code, stdout, stderr, raw };
  } finally {
    process.stdin.isTTY = saved.inputTTY;
    process.stdout.isTTY = saved.outputTTY;
    process.stdin.isRaw = saved.inputRaw;
    process.stdin.setRawMode = saved.setRawMode;
    process.stdout.write = saved.stdout;
    process.stderr.write = saved.stderr;
  }
}

test("the viewer reads the delegation pause on refresh and writes nothing to its state directory", async () => {
  const directory = await mkdtemp(join(tmpdir(), "bridge-view-pause-"));
  const pausePath = join(directory, "delegation-paused");
  await writeFile(pausePath, "2026-11-17T10:00:00.000Z\n");
  const beforeNames = await readdir(directory);
  const beforePause = await readFile(pausePath, "utf8");
  let reads = 0;
  const columns = process.stdout.columns;
  Object.defineProperty(process.stdout, "columns", { configurable: true, value: 150 });
  try {
    const result = await runInTerminal(
      {
        logbook: { command: "logbook", args: [], available: true, overridden: false },
        temporaryDirectory: "/nowhere/tmp",
        logbookApi: createInMemoryLogbook(),
        startWatcher: {
          command: "node",
          args: ["bridge.ts", "watch"],
          directory,
          enabled: false,
          watcherRunning: () => false,
        },
        readDelegationPaused: () => {
          reads += 1;
          return readDelegationPause(directory).paused;
        },
      },
      () => setTimeout(() => process.stdin.emit("keypress", "q", { name: "q" }), 2_200),
    );

    assert.equal(result.code, 0);
    assert.ok(reads >= 2, `read the pause at startup and on refresh; reads=${reads}`);
    assert.match(plain(result.stdout), /watcher off · delegation paused/);
    assert.deepEqual(await readdir(directory), beforeNames);
    assert.equal(await readFile(pausePath, "utf8"), beforePause);
  } finally {
    Reflect.deleteProperty(process.stdout, "columns");
    if (columns !== undefined) Object.defineProperty(process.stdout, "columns", { configurable: true, value: columns });
    await rm(directory, { recursive: true, force: true });
  }
});

// A settings command fake: it records each call's arguments and answers a
// read with the current report, a change with the changed report, and a
// failure for the flags that fail.
function settingsCommand(initial: SettingsReport, failures: Record<string, string> = {}) {
  let report = initial;
  const calls: string[][] = [];
  const run = async (args: string[]) => {
    calls.push(args);
    const flags = args.slice(1, -1);
    const failure = failures[flags.join(" ")];
    if (failure)
      return {
        code: 1,
        stdout: JSON.stringify({ error: { code: "usage", message: failure, details: {} } }),
        stderr: "",
      };
    if (flags.length > 0) report = { ...report, ...changedValues(flags), changed: true };
    return { code: 0, stdout: JSON.stringify(report), stderr: "" };
  };
  return { calls, run, report: () => report };
}

function changedValues(flags: string[]): Partial<SettingsReport> {
  const values: Partial<SettingsReport> = {};
  for (let index = 0; index < flags.length; index += 2) {
    const value = flags[index + 1] ?? "";
    if (value === "default") continue;
    if (flags[index] === "--interval") Object.assign(values, { interval: Number(value), interval_default: false });
    if (flags[index] === "--max-agents")
      Object.assign(values, { max_agents: Number(value), max_agents_default: false });
    if (flags[index] === "--harness-type") Object.assign(values, { harness_type: value, harness_type_default: false });
    if (flags[index] === "--model") Object.assign(values, { harness_model: value, harness_model_default: false });
  }
  return values;
}

function settingsCalls(
  run: (args: string[]) => Promise<{ code: number; stdout: string; stderr: string }>,
  initial: ViewState,
  models = { models: SETTINGS_MODELS, warnings: [] as string[] },
) {
  let current = initial;
  const call = createSettingsCalls({
    run,
    models: () => models,
    state: () => current,
    update: (next) => {
      current = next;
    },
  });
  return { call, state: () => current };
}

test("a settings change runs one call with its flags, then one read, and shows the read report", async () => {
  const cases = [
    ["--max-agents", "3"],
    ["--max-reviews", "2"],
    ["--interval", "120"],
    ["--harness-type", "pi"],
    ["--model", "opus"],
    ["--interval", "default"],
    ["--harness-type", "pi", "--model", "default"],
  ];
  for (const flags of cases) {
    const command = settingsCommand(settingsReport());
    const calls = settingsCalls(command.run, settingsState({ settingsRunning: true }));
    await calls.call(flags);
    assert.deepEqual(
      command.calls,
      [
        ["settings", ...flags, "--json"],
        ["settings", "--json"],
      ],
      flags.join(" "),
    );
    assert.deepEqual(calls.state().settings, command.report());
    assert.equal(calls.state().settingsRunning, false);
    assert.equal(calls.state().settingsMessage, undefined);
  }
});

test("toggling delegate untargeted writes the setting that bridge settings --json then reports", async () => {
  const configHome = await mkdtemp(join(tmpdir(), "bridge-view-settings-"));
  const environment = { XDG_CONFIG_HOME: configHome };
  try {
    const run = async (args: string[]) => {
      const result = runSettingsCommand(args.slice(1), environment, "/unused-home");
      if (result.kind !== "report") return { code: 1, stdout: JSON.stringify(result), stderr: "" };
      return { code: 0, stdout: JSON.stringify(result.report), stderr: "" };
    };
    const calls = settingsCalls(run, settingsState({ settingsRow: 5 }));
    await calls.call();
    assert.equal(calls.state().settings?.delegate_untargeted, false);
    const toggled = pressKeys(calls.state(), ["enter", "j", "enter"]);
    assert.ok(toggled.effect?.type === "change-setting");
    const flags = toggled.effect.flags;
    const after = settingsCalls(run, toggled.state);
    await after.call(flags);
    const reported = runSettingsCommand(["--json"], environment, "/unused-home");
    assert.ok(reported.kind === "report");
    assert.equal(reported.report.delegate_untargeted, true);
    assert.equal(reported.report.delegate_untargeted_default, false);
    assert.equal(after.state().settings?.delegate_untargeted, true);
    const body = renderLines(h(ViewerScreen, { state: { ...after.state(), width: 80, height: 16 } }), 80, 16)
      .map(plain)
      .join("\n");
    assert.match(body, /▸ Delegate untargeted +on *│?$/m);
  } finally {
    await rm(configHome, { recursive: true, force: true });
  }
});

test("opening settings reads them once with bridge settings --json", async () => {
  const command = settingsCommand(settingsReport({ interval: 90, interval_default: false }));
  const calls = settingsCalls(command.run, state({ screen: "settings" }));
  await calls.call();
  assert.deepEqual(command.calls, [["settings", "--json"]]);
  assert.equal(calls.state().settings?.interval, 90);
  assert.deepEqual(calls.state().settingsModels, SETTINGS_MODELS);
});

test("a second settings call while one runs starts no command", async () => {
  const command = settingsCommand(settingsReport());
  let release: () => void = () => undefined;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const calls = settingsCalls(async (args) => {
    await gate;
    return command.run(args);
  }, settingsState());
  const first = calls.call(["--interval", "120"]);
  await calls.call(["--max-agents", "4"]);
  await calls.call();
  release();
  await first;
  assert.deepEqual(command.calls, [
    ["settings", "--interval", "120", "--json"],
    ["settings", "--json"],
  ]);
});

test("a failing settings call shows its message and keeps the values last reported", async () => {
  const previous = settingsReport({ interval: 300 });
  const failure = "--interval must be a whole number at least 60, or default";
  const command = settingsCommand(previous, { "--interval 30": failure });
  const calls = settingsCalls(command.run, settingsState({ settings: previous, settingsRunning: true }));
  await calls.call(["--interval", "30"]);
  assert.deepEqual(command.calls, [["settings", "--interval", "30", "--json"]]);
  assert.equal(calls.state().settingsMessage, failure);
  assert.deepEqual(calls.state().settings, previous);
  assert.equal(calls.state().settingsRunning, false);
  assert.equal(calls.state().screen, "settings");

  const stderrOnly = settingsCalls(
    async () => ({ code: 4, stdout: "", stderr: "first\nbridge: command not found\n" }),
    settingsState({ settings: previous }),
  );
  await stderrOnly.call();
  assert.equal(stderrOnly.state().settingsMessage, "bridge: command not found");
  assert.deepEqual(stderrOnly.state().settings, previous);

  const thrown = settingsCalls(
    async () => {
      throw new Error("spawn bridge ENOENT");
    },
    settingsState({ settings: previous }),
  );
  await thrown.call();
  assert.equal(thrown.state().settingsMessage, "spawn bridge ENOENT");
  assert.deepEqual(thrown.state().settings, previous);
});

test("a report with warnings shows them inline with its values", async () => {
  const warning = "Cannot read settings file /config/nautilus-bridge/settings.json: bad JSON; using defaults.";
  const command = settingsCommand(settingsReport({ warnings: [warning] }));
  const calls = settingsCalls(command.run, settingsState({ settings: settingsReport({ interval: 120 }) }), {
    models: SETTINGS_MODELS,
    warnings: ["Harness model config is invalid; using default for pi."],
  });
  await calls.call();
  assert.equal(calls.state().settingsMessage, `${warning} Harness model config is invalid; using default for pi.`);
  assert.equal(calls.state().settings?.interval, 300);
});

test("the running viewer runs bridge settings on opening and after each change, and on no other key", async () => {
  const command = settingsCommand(settingsReport());
  const failure = "--interval must be a whole number at least 60, or default";
  const failing = settingsCommand(settingsReport(), { "--interval 30": failure });
  const runs: string[][] = [];
  const configHome = await mkdtemp(join(tmpdir(), "bridge-view-settings-"));
  const savedConfigHome = process.env.XDG_CONFIG_HOME;
  process.env.XDG_CONFIG_HOME = configHome;
  const columns = process.stdout.columns;
  Object.defineProperty(process.stdout, "columns", { configurable: true, value: 120 });
  const keys: Array<[string | undefined, string | undefined]> = [
    ["j", "j"],
    [",", undefined],
    ["j", "j"],
    ["j", "j"],
    [undefined, "return"],
    ["1", undefined],
    ["2", undefined],
    ["0", undefined],
    [undefined, "return"],
    ["r", "r"],
    [undefined, "return"],
    ["3", undefined],
    ["0", undefined],
    [undefined, "return"],
    ["k", "k"],
    [undefined, "escape"],
    ["q", "q"],
  ];
  try {
    let fail = false;
    const result = await runInTerminal(
      {
        logbook: { command: "logbook", args: [], available: true, overridden: false },
        temporaryDirectory: "/nowhere/tmp",
        logbookApi: createInMemoryLogbook(),
        processes: {
          start: () => assert.fail("the settings screen must not start a process"),
          commandRunner: () => async (commandName, args) => {
            assert.equal(commandName, "bridge");
            runs.push(args);
            if (args.includes("30")) fail = true;
            return fail ? failing.run(args) : command.run(args);
          },
        },
      },
      () => {
        let delay = 0;
        for (const [text, name] of keys) {
          delay += 40;
          setTimeout(() => process.stdin.emit("keypress", text, name ? { name } : {}), delay);
        }
      },
    );
    assert.equal(result.code, 0);
    assert.deepEqual(runs, [
      ["settings", "--json"],
      ["settings", "--interval", "120", "--json"],
      ["settings", "--json"],
      ["settings", "--interval", "default", "--json"],
      ["settings", "--json"],
      ["settings", "--interval", "30", "--json"],
    ]);
    const screen = plain(result.stdout);
    assert.match(screen, /Watcher settings/);
    assert.match(screen, /120 s/);
    assert.match(screen, /--interval must be a whole number at least 60, or default/);
  } finally {
    if (savedConfigHome === undefined) delete process.env.XDG_CONFIG_HOME;
    else process.env.XDG_CONFIG_HOME = savedConfigHome;
    Reflect.deleteProperty(process.stdout, "columns");
    if (columns !== undefined) Object.defineProperty(process.stdout, "columns", { configurable: true, value: columns });
    await rm(configHome, { recursive: true, force: true });
  }
});

test("d runs pause or resume with the watcher on, off, and with --no-watch", async () => {
  const cases = [
    { name: "watcher on", paused: false, watcher: "on" as const, expected: "--pause" },
    { name: "watcher off", paused: true, watcher: "off" as const, expected: "--resume" },
    { name: "--no-watch", paused: false, watcher: "no-watch" as const, expected: "--pause" },
  ];
  const columns = process.stdout.columns;
  Object.defineProperty(process.stdout, "columns", { configurable: true, value: 160 });
  try {
    for (const item of cases) {
      let paused = item.paused;
      const calls: Array<{ command: string; args: string[] }> = [];
      const result = await runInTerminal(
        {
          logbook: { command: "logbook", args: [], available: true, overridden: false },
          temporaryDirectory: "/nowhere/tmp",
          logbookApi: createInMemoryLogbook(),
          ...(item.watcher === "no-watch"
            ? {}
            : {
                startWatcher: {
                  command: "node",
                  args: ["bridge.ts", "watch"],
                  directory: "/state",
                  enabled: item.watcher === "on",
                  watcherRunning: () => item.watcher === "on",
                  spawn: () => assert.fail("the watcher must not start a child in this test"),
                },
              }),
          readDelegationPaused: () => paused,
          delegationPause: {
            spawn: (command, args) => {
              calls.push({ command, args });
              const child = new EventEmitter() as EventEmitter & { stderr: EventEmitter; kill: () => boolean };
              child.stderr = new EventEmitter();
              child.kill = () => true;
              setTimeout(() => {
                paused = !paused;
                child.emit("exit", 0, null);
                setTimeout(() => process.stdin.emit("keypress", "q", { name: "q" }), 100);
              }, 10);
              return child as unknown as import("../../../src/stations/viewer/delegation-pause.ts").DelegationPauseChild;
            },
          },
        },
        () =>
          setTimeout(() => {
            process.stdin.emit("keypress", "l", { name: "l" });
            process.stdin.emit("keypress", "d", { name: "d" });
            process.stdin.emit("keypress", "d", { name: "d" });
          }, 0),
      );

      assert.equal(result.code, 0, item.name);
      assert.deepEqual(calls, [{ command: "bridge", args: ["watch", item.expected] }], item.name);
      if (item.watcher === "on") assert.match(plain(result.stdout), /watcher on · delegation paused/);
      else assert.match(plain(result.stdout), /watcher off · delegation paused/);
    }
  } finally {
    Reflect.deleteProperty(process.stdout, "columns");
    if (columns !== undefined) Object.defineProperty(process.stdout, "columns", { configurable: true, value: columns });
  }
});

test("a failed d command stays visible and keeps a viewer error line after the next key", async () => {
  const directory = await mkdtemp(join(tmpdir(), "bridge-view-pause-failure-"));
  const beforeNames = await readdir(directory);
  const columns = process.stdout.columns;
  Object.defineProperty(process.stdout, "columns", { configurable: true, value: 160 });
  try {
    const result = await runInTerminal(
      {
        logbook: { command: "logbook", args: [], available: true, overridden: false },
        temporaryDirectory: "/nowhere/tmp",
        logbookApi: createInMemoryLogbook(),
        now: () => new Date("2026-11-24T10:00:00.000Z"),
        readWatcherLog: async () => undefined,
        startWatcher: {
          command: "node",
          args: ["bridge.ts", "watch"],
          directory,
          enabled: false,
          watcherRunning: () => false,
          spawn: () => {
            assert.fail("the disabled watcher must not start");
          },
        },
        delegationPause: {
          spawn: () => {
            const child = new EventEmitter() as EventEmitter & { stderr: EventEmitter; kill: () => boolean };
            child.stderr = new EventEmitter();
            child.kill = () => true;
            setTimeout(() => {
              child.stderr.emit("data", "first error\nlast pause failure\n");
              child.emit("exit", 1, null);
              setTimeout(() => process.stdin.emit("keypress", "down", { name: "down" }), 20);
              setTimeout(() => process.stdin.emit("keypress", "q", { name: "q" }), 60);
            }, 10);
            return child as unknown as import("../../../src/stations/viewer/delegation-pause.ts").DelegationPauseChild;
          },
        },
      },
      () =>
        setTimeout(() => {
          process.stdin.emit("keypress", "l", { name: "l" });
          process.stdin.emit("keypress", "d", { name: "d" });
        }, 0),
    );

    assert.equal(result.code, 0);
    assert.match(plain(result.stdout), /last pause failure/);
    assert.match(plain(result.stdout), /error\s+viewer last pause failure/);
    assert.deepEqual(await readdir(directory), beforeNames);
  } finally {
    Reflect.deleteProperty(process.stdout, "columns");
    if (columns !== undefined) Object.defineProperty(process.stdout, "columns", { configurable: true, value: columns });
    await rm(directory, { recursive: true, force: true });
  }
});

test("a watcher running elsewhere becomes a neutral viewer log line", async () => {
  const directory = await mkdtemp(join(tmpdir(), "bridge-view-foreign-watcher-"));
  const beforeNames = await readdir(directory);
  try {
    const result = await runInTerminal(
      {
        logbook: { command: "logbook", args: [], available: true, overridden: false },
        temporaryDirectory: "/nowhere/tmp",
        logbookApi: createInMemoryLogbook(),
        now: () => new Date("2026-11-24T10:00:00.000Z"),
        readWatcherLog: async () => undefined,
        startWatcher: {
          command: "node",
          args: ["bridge.ts", "watch"],
          directory,
          enabled: false,
          watcherRunning: () => true,
          spawn: () => {
            assert.fail("a foreign watcher must not start another child");
          },
        },
      },
      () =>
        setTimeout(() => {
          process.stdin.emit("keypress", "l", { name: "l" });
          process.stdin.emit("keypress", "w", { name: "w" });
          setTimeout(() => process.stdin.emit("keypress", "q", { name: "q" }), 30);
        }, 0),
    );

    assert.equal(result.code, 0);
    assert.match(plain(result.stdout), /notice\]?\s+viewer\s+The watcher runs elsewhere/);
    assert.deepEqual(await readdir(directory), beforeNames);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("the viewer keeps a watcher start failure in its log", async () => {
  const directory = await mkdtemp(join(tmpdir(), "bridge-view-watcher-start-"));
  const beforeNames = await readdir(directory);
  try {
    const result = await runInTerminal(
      {
        logbook: { command: "logbook", args: [], available: true, overridden: false },
        temporaryDirectory: "/nowhere/tmp",
        logbookApi: createInMemoryLogbook(),
        now: () => new Date("2026-11-24T10:00:00.000Z"),
        readWatcherLog: async () => undefined,
        startWatcher: {
          command: "node",
          args: ["bridge.ts", "watch"],
          directory,
          enabled: true,
          watcherRunning: () => false,
          spawn: () => {
            throw new Error("cannot spawn watcher");
          },
        },
      },
      () =>
        setTimeout(() => {
          process.stdin.emit("keypress", "l", { name: "l" });
          setTimeout(() => process.stdin.emit("keypress", "q", { name: "q" }), 30);
        }, 0),
    );

    assert.equal(result.code, 0);
    assert.match(plain(result.stdout), /error\s+viewer Watcher start failed: cannot spawn watcher/);
    assert.deepEqual(await readdir(directory), beforeNames);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("the viewer neither reads a stored readiness.json nor starts a readiness check", async () => {
  const stateHome = await mkdtemp(join(tmpdir(), "bridge-view-no-readiness-"));
  const directory = join(stateHome, "nautilus-bridge");
  await mkdir(directory, { recursive: true });
  const stored = join(directory, "readiness.json");
  await writeFile(stored, JSON.stringify({ checked_at: "2026-11-24T09:00:00.000Z", totals: {}, repositories: [] }));
  const previousStateHome = process.env.XDG_STATE_HOME;
  process.env.XDG_STATE_HOME = stateHome;
  const starts: string[] = [];
  try {
    const result = await runInTerminal(
      {
        logbook: { command: "logbook", args: [], available: true, overridden: false },
        processes: refusingProcesses(starts),
        temporaryDirectory: "/nowhere/tmp",
        logbookApi: createInMemoryLogbook(),
        now: () => new Date("2026-11-24T10:00:00.000Z"),
        readWatcherLog: async () => undefined,
      },
      () =>
        setTimeout(() => {
          for (const key of ["r", "s", "l", "r", "s"]) process.stdin.emit("keypress", key, { name: key });
          setTimeout(() => process.stdin.emit("keypress", "q", { name: "q" }), 30);
        }, 0),
    );

    assert.equal(result.code, 0);
    assert.deepEqual(starts, []);
    assert.doesNotMatch(plain(result.stdout), /readiness/i);
    const sources = await readdir(new URL("../../../src/", import.meta.url), { recursive: true });
    for (const source of sources.filter((name) => name.endsWith(".ts"))) {
      const text = await readFile(new URL(`../../../src/${source}`, import.meta.url), "utf8");
      assert.doesNotMatch(text, /readiness\.json/, `${source} names readiness.json`);
    }
  } finally {
    if (previousStateHome === undefined) delete process.env.XDG_STATE_HOME;
    else process.env.XDG_STATE_HOME = previousStateHome;
    await rm(stateHome, { recursive: true, force: true });
  }
});

test("each viewer refresh reads volumes and shows Logbook read warnings", async () => {
  const logbookApi = createInMemoryLogbook({
    readWarnings: { list: ["list sync warning"], volumes: ["volume sync warning"] },
    volumeRecords: [{ name: "private", sync: { state: "ahead", ahead: 1, behind: 0, lastFetchSecondsAgo: 12 } }],
  });
  const resultPromise = runInTerminal(
    {
      logbook: { command: "logbook", args: [], available: true, overridden: false },
      temporaryDirectory: "/nowhere/tmp",
      logbookApi,
    },
    () => setTimeout(() => process.stdin.emit("keypress", "q", { name: "q" }), 2_200),
  );

  const result = await resultPromise;

  assert.equal(result.code, 0);
  assert.deepEqual(
    logbookApi.calls.map(({ operation }) => operation),
    ["check", "list", "volumes", "list", "volumes"],
  );
  assert.match(result.stdout, /(?:⚠ |warning: )list sync warning; volume sync warning/);
});

// Runs the viewer with one synced volume whose age since the last fetch
// follows `ages`, one value per volumes read, and quits shortly after the
// `quitAfterReads`th read, so the test waits for refreshes, not a fixed time.
async function runWithSyncAges(ages: number[], quitAfterReads: number) {
  const logbookApi = createInMemoryLogbook({
    volumeRecords: [{ name: "private", sync: { state: "synced", ahead: 0, behind: 0, lastFetchSecondsAgo: ages[0] } }],
  });
  const originalVolumes = logbookApi.volumes.bind(logbookApi);
  let reads = 0;
  let beforeQuit = "";
  logbookApi.volumes = async () => {
    const result = await originalVolumes();
    const age = ages[Math.min(reads, ages.length - 1)];
    reads += 1;
    if (reads === quitAfterReads) {
      setTimeout(() => {
        beforeQuit = writtenSoFar();
        process.stdin.emit("keypress", "q", { name: "q" });
      }, 50);
    }
    if (!result.ok) return result;
    return {
      ...result,
      value: result.value.map((volume) => ({ ...volume, sync: { ...volume.sync!, lastFetchSecondsAgo: age } })),
    };
  };
  const columns = process.stdout.columns;
  Object.defineProperty(process.stdout, "columns", { configurable: true, value: 150 });
  try {
    const result = await runInTerminal({
      logbook: { command: "logbook", args: [], available: true, overridden: false },
      temporaryDirectory: "/nowhere/tmp",
      logbookApi,
    });
    return { ...result, reads, beforeQuit };
  } finally {
    Reflect.deleteProperty(process.stdout, "columns");
    if (columns !== undefined) Object.defineProperty(process.stdout, "columns", { configurable: true, value: columns });
  }
}

const SCREEN_ON = "\u001b[?1049h\u001b[?25l";
const SCREEN_OFF = "\u001b[?1049l\u001b[?25h";

// The synchronized updates written on the alternate screen, up to leaving it.
function framesOf(stdout: string): string[] {
  const start = stdout.indexOf(SCREEN_ON);
  assert.notEqual(start, -1);
  const off = stdout.lastIndexOf(SCREEN_OFF);
  const end = off < 0 ? stdout.length : off;
  return stdout
    .slice(start + SCREEN_ON.length, end)
    .split("\u001b[?2026h")
    .slice(1);
}

test("a running viewer redraws a changed frame without clearing the screen", async () => {
  const result = await runWithSyncAges([30, 90], 2);

  assert.equal(result.code, 0);
  assert.equal(result.reads, 2);
  const afterSwitch = result.stdout.slice(result.stdout.indexOf(SCREEN_ON));
  assert.doesNotMatch(afterSwitch, /\u001b\[[23]J/, "neither the viewport nor the scrollback is cleared");
  const frames = framesOf(result.beforeQuit);
  assert.equal(frames.length, 2);
  assert.match(plain(frames[0]), /private (✓|synced) <1m/);
  // The changed frame rewrites only what changed, here the age, inside a
  // synchronized update.
  assert.match(plain(frames[1]), /1m/);
  assert.doesNotMatch(plain(frames[1]), /<1m/);
  assert.ok(frames[1].endsWith("\u001b[?2026l"));
  assert.doesNotMatch(plain(frames[1]), /Changes \(open|╭─ Details/);
});

test("quiet refreshes within the same minute write nothing after the first frame", async () => {
  const result = await runWithSyncAges([70, 80], 3);

  assert.equal(result.code, 0);
  assert.equal(result.reads, 3);
  const frames = framesOf(result.beforeQuit);
  assert.equal(frames.length, 1);
  assert.match(plain(frames[0]), /private (✓|synced) 1m/);
  assert.ok(result.stdout.endsWith(SCREEN_OFF));
});

test("a forced sync runs once without blocking keys", async () => {
  const logbookApi = createInMemoryLogbook({
    changes: [listed("NBR-0001", "demo", "first"), listed("NBR-0002", "demo", "second")],
  });
  const originalList = logbookApi.list.bind(logbookApi);
  let releaseList!: () => void;
  let signalStarted!: () => void;
  const pendingList = new Promise<void>((resolve) => {
    releaseList = resolve;
  });
  const syncStarted = new Promise<void>((resolve) => {
    signalStarted = resolve;
  });
  logbookApi.list = async (options) => {
    if (options?.syncNow) {
      signalStarted();
      await pendingList;
    }
    return originalList(options);
  };
  const columns = process.stdout.columns;
  Object.defineProperty(process.stdout, "columns", { configurable: true, value: 150 });
  let forced = false;
  const resultPromise = runInTerminal(
    {
      logbook: { command: "logbook", args: [], available: true, overridden: false },
      temporaryDirectory: "/nowhere/tmp",
      logbookApi,
    },
    () => {
      setTimeout(() => process.stdin.emit("keypress", "s", { name: "s" }), 0);
      void syncStarted.then(() => {
        forced = true;
        process.stdin.emit("keypress", "j", { name: "j" });
        process.stdin.emit("keypress", "s", { name: "s" });
        setTimeout(() => {
          releaseList();
          setTimeout(() => process.stdin.emit("keypress", "q", { name: "q" }), 30);
        }, 20);
      });
      setTimeout(() => {
        if (!forced) {
          releaseList();
          process.stdin.emit("keypress", "q", { name: "q" });
        }
      }, 1_000);
    },
  );

  try {
    const result = await resultPromise;
    assert.equal(result.code, 0);
    assert.match(result.stdout, /syncing…/);
    assert.match(plain(result.stdout), /▌ NBR-0002/);
    assert.equal(logbookApi.calls.filter(({ operation, syncNow }) => operation === "list" && syncNow).length, 1);
    assert.equal(
      logbookApi.calls.some(({ operation }) => ["record", "done", "claim", "queue", "unqueue"].includes(operation)),
      false,
    );
  } finally {
    Reflect.deleteProperty(process.stdout, "columns");
    if (columns !== undefined) Object.defineProperty(process.stdout, "columns", { configurable: true, value: columns });
  }
});

test("a stale document load is dropped after the selected document changes", () => {
  const current = state({
    screen: "reader",
    records: [record({ id: "NBR-0001", repository: "demo", slug: "first" })],
    selectedId: "NBR-0001",
    documentKind: "plan",
    documentText: "current document",
  });
  const stale = applyDocumentLoad(
    current,
    2,
    {
      id: 1,
      selectedId: "NBR-0001",
      documentKind: "spec",
    },
    { text: "late document" },
  );
  assert.strictEqual(stale, current);
});

test("in the split layout a read for an earlier selection is dropped and the current one is applied", () => {
  const records = [
    record({ id: "NBR-0001", repository: "demo", slug: "first" }),
    record({ id: "NBR-0002", repository: "demo", slug: "second" }),
  ];
  let current = state({ records, width: 120, height: 30, documentFor: null, documentText: null });
  // The first selection's read starts, then j moves on and starts another.
  const first = { id: 1, selectedId: "NBR-0001", documentKind: "spec" as const };
  const moved = handleKey(current, "j");
  assert.deepEqual(moved.effect, { type: "load-document", changeId: "NBR-0002", documentKind: "spec" });
  current = moved.state;
  const second = { id: 2, selectedId: "NBR-0002", documentKind: "spec" as const };

  const late = applyDocumentLoad(current, 2, first, { text: "first spec" });
  assert.strictEqual(late, current);
  // Even a read with the latest ID is dropped when its change is no longer selected.
  assert.strictEqual(applyDocumentLoad(current, 1, first, { text: "first spec" }), current);

  const applied = applyDocumentLoad(current, 2, second, { text: "second spec" });
  assert.equal(applied.documentText, "second spec");
  assert.equal(applied.documentFor, "NBR-0002");
  assert.match(render(applied).map(plain).join("\n"), /second spec/);
  assert.doesNotMatch(render(applied).map(plain).join("\n"), /first spec/);
});

test("a document read keeps scroll and pan for unchanged text and resets them for new text or another change", () => {
  const records = [record({ id: "NBR-0001", repository: "demo", slug: "first" })];
  const current = state({
    records,
    width: 120,
    height: 30,
    documentText: "same",
    documentFor: "NBR-0001",
    scroll: 4,
    pan: 14,
  });
  const request = { id: 3, selectedId: "NBR-0001", documentKind: "spec" as const };
  assert.equal(applyDocumentLoad(current, 3, request, { text: "same" }).scroll, 4);
  assert.equal(applyDocumentLoad(current, 3, request, { text: "same" }).pan, 14);
  assert.equal(applyDocumentLoad(current, 3, request, { text: "changed" }).scroll, 0);
  assert.equal(applyDocumentLoad(current, 3, request, { text: "changed" }).pan, 0);
  assert.equal(applyDocumentLoad({ ...current, documentFor: "NBR-0009" }, 3, request, { text: "same" }).scroll, 0);
  assert.equal(applyDocumentLoad({ ...current, documentFor: "NBR-0009" }, 3, request, { text: "same" }).pan, 0);
  // In the single layout's list no document is shown, so a read is dropped.
  const list = { ...current, width: 80 };
  assert.strictEqual(applyDocumentLoad(list, 3, request, { text: "changed" }), list);
  const reader = { ...list, screen: "reader" as const };
  assert.equal(applyDocumentLoad(reader, 3, request, { text: "changed", error: "boom" }).error, "boom");
});

test("a resize across 100 columns switches the layout and keeps the selection", () => {
  const records = [
    record({ id: "NBR-0001", repository: "demo", slug: "first" }),
    record({ id: "NBR-0002", repository: "demo", slug: "second" }),
  ];
  const narrow = state({ records, selectedId: "NBR-0002", width: 80, height: 24 });
  const wide = { ...narrow, width: 120 };
  assert.equal(handleKey(wide, "x").state.layout, "split");
  assert.match(plain(render(wide)[1]), /^ \* Changes \(open, 2\) +NBR-0002 second/);
  assert.match(render(wide).map(plain).join("\n"), /^> NBR-0002/m);
  const back = { ...wide, width: 99 };
  assert.equal(plain(render(back)[1]).trimEnd(), " Changes (open, 2)");
  assert.match(render(back).map(plain).join("\n"), /^> NBR-0002/m);
});

test("PgDn and PgUp page by the rows the document panel shows", () => {
  const documentText = Array.from({ length: 100 }, (_, index) => `Line ${index}`).join("\n");
  // Single layout, 24 rows: 22 rows below the tab bar, one card row for an
  // unknown change, and the switcher.
  const single = state({ screen: "reader", selectedId: "none", documentText, width: 80, height: 24 });
  assert.equal(handleKey(single, "pagedown").state.scroll, 20);
  assert.equal(handleKey({ ...single, scroll: 30 }, "pageup").state.scroll, 10);
  const split = state({
    records: [record({ id: "NBR-0001", repository: "demo", slug: "first" })],
    screen: "reader",
    documentText,
    documentFor: "NBR-0001",
    width: 120,
    height: 24,
    error: "boom",
  });
  // 22 rows below the tab bar, minus three card rows, the switcher, and the
  // error line.
  assert.equal(handleKey(split, "pagedown").state.scroll, 17);
});

test("opening another document forgets which change the cleared text belonged to", () => {
  const records = [record({ id: "NBR-0001", repository: "demo", slug: "first" })];
  const opened = handleKey(state({ records, documentText: "spec", documentFor: "NBR-0001" }), "enter").state;
  assert.equal(opened.documentFor, null);
  const back = handleKey(opened, "escape").state;
  assert.equal(back.documentFor, null, "a resize to the split layout then reads the document again");
  assert.equal(handleKey({ ...back, width: 120, documentFor: "NBR-0001" }, "2").state.documentFor, null);
});

test("tabs and control characters in a document cannot move the layout", () => {
  const documentText = "a\tb\u001b[2Jc\u0007d\u001b[31mred";
  for (const current of [
    state({ screen: "reader", documentText, width: 80, raw: true }),
    state({
      records: [record({ id: "NBR-0001", repository: "demo", slug: "first" })],
      documentText,
      documentFor: "NBR-0001",
      width: 120,
      height: 20,
      color: true,
      raw: true,
    }),
  ]) {
    const lines = render(current);
    for (const line of lines) assert.equal(Array.from(plain(line)).length, current.width);
    assert.doesNotMatch(lines.join("\n"), /\u001b\[2J|\u001b\[31m|\u0007|\t/);
    assert.match(lines.map(plain).join("\n"), / a   bcdred +$/m);
  }
});

test("view reports an unsupported Logbook version with the external exit code", async () => {
  const calls: Array<{ command: string; args: string[] }> = [];
  const result = await runInTerminal({
    logbook: { command: "logbook", args: [], available: true, overridden: false },
    temporaryDirectory: "/nowhere/tmp",
    run: async (command, args) => {
      calls.push({ command, args });
      return { code: 0, stdout: JSON.stringify({ module: "logbook", version: "1.3.0" }), stderr: "" };
    },
  });

  assert.equal(result.code, 4);
  assert.match(result.stderr, /1\.3\.0/);
  assert.match(result.stderr, /\^0\.1/);
  assert.match(result.stderr, /brew upgrade nautilus-logbook/);
  assert.deepEqual(calls, [{ command: "logbook", args: ["--version", "--json"] }]);
  assert.equal(result.stdout, "");
});

test("without the Logbook the viewer exits with code 4, names the command, and draws no screen", async () => {
  const logbookApi = createInMemoryLogbook();
  const result = await runInTerminal({
    logbook: { command: "logbook", args: [], available: false, overridden: false },
    temporaryDirectory: "/nowhere/tmp",
    logbookApi,
  });
  assert.equal(result.code, 4);
  assert.equal(result.stderr, "The Logbook command was not found.\n");
  assert.equal(result.stdout, "");
  assert.equal(result.raw, false);
  assert.deepEqual(logbookApi.calls, []);
});

test("quitting waits for the watcher and ignores another quit key and SIGHUP", async () => {
  class Child extends EventEmitter {
    readonly stderr = new EventEmitter();
  }
  const child = new Child();
  let kills = 0;
  const resultPromise = runInTerminal({
    logbook: { command: "logbook", args: [], available: true, overridden: false },
    temporaryDirectory: "/nowhere/tmp",
    logbookApi: createInMemoryLogbook(),
    startWatcher: {
      command: "node",
      args: ["bridge.ts", "watch"],
      directory: "/state",
      watcherRunning: () => false,
      spawn: () => {
        queueMicrotask(() => process.stdin.emit("keypress", "q", { name: "q" }));
        return child as unknown as import("../../../src/stations/viewer/watcher.ts").WatcherChild;
      },
      kill: () => {
        kills += 1;
        setTimeout(() => {
          process.stdin.emit("keypress", "q", { name: "q" });
          process.emit("SIGHUP");
          child.emit("exit", 0, null);
        }, 20);
      },
    },
  });

  const result = await resultPromise;

  assert.equal(result.code, 0);
  assert.match(result.stdout, /stopping…/);
  assert.equal(kills, 1);
  assert.equal(result.raw, false);
});

// Runs the viewer with a fake watcher child. The child's SIGTERM records
// what the viewer had written by then, and the child exits soon after.
async function runWithChild(options: Partial<TerminalOptions>, onStart: () => void) {
  class Child extends EventEmitter {
    readonly stderr = new EventEmitter();
  }
  const child = new Child();
  const kills: string[] = [];
  const result = await runInTerminal({
    logbook: { command: "logbook", args: [], available: true, overridden: false },
    temporaryDirectory: "/nowhere/tmp",
    logbookApi: createInMemoryLogbook(),
    ...options,
    startWatcher: {
      command: "node",
      args: ["bridge.ts", "watch"],
      directory: "/state",
      watcherRunning: () => false,
      spawn: () => {
        setTimeout(onStart, 20);
        return child as unknown as WatcherChild;
      },
      kill: (_child, signal) => {
        kills.push(`${signal} after ${JSON.stringify(writtenSoFar().slice(-40))}`);
        assert.doesNotMatch(writtenSoFar(), /\u001b\[\?1049l/, "the child is stopped before the screen is restored");
        setTimeout(() => child.emit("exit", 0, null), 5);
      },
    },
  });
  return { ...result, kills };
}

// After the viewer ends, the terminal is on the main screen with the cursor
// shown and raw mode off.
function assertRestored(result: { stdout: string; raw: boolean; kills: string[] }): void {
  assert.equal(result.kills.length, 1, "the watcher child received SIGTERM once");
  assert.match(result.kills[0], /^SIGTERM /);
  assert.ok(result.stdout.includes(SCREEN_ON));
  assert.ok(result.stdout.endsWith(SCREEN_OFF), JSON.stringify(result.stdout.slice(-40)));
  assert.equal(result.raw, false);
}

test("after q the watcher is stopped first, then the terminal is restored", async () => {
  const result = await runWithChild({}, () => process.stdin.emit("keypress", "q", { name: "q" }));
  assert.equal(result.code, 0);
  assertRestored(result);
});

test("after SIGTERM the watcher is stopped first, then the terminal is restored", async () => {
  const result = await runWithChild({}, () => process.emit("SIGTERM"));
  assert.equal(result.code, 143);
  assertRestored(result);
});

test("an error while drawing stops the watcher and restores the terminal before it is reported", async () => {
  // Reading the watcher's failures for a row throws while the list is drawn.
  const failing = new Proxy({} as WatcherFailures, {
    get: (_target, property) => {
      if (property === "needsOwner") throw new Error("drawing failed");
      return undefined;
    },
  });
  const result = await runWithChild(
    {
      logbookApi: createInMemoryLogbook({ changes: [listed("NBR-0001", "demo", "first")] }),
      readWatcherFailures: () => failing,
    },
    () => {},
  );
  assert.equal(result.code, 4);
  assertRestored(result);
  assert.match(result.stderr, /ERROR: drawing failed\n$/);
});

test("the log screen steps through kept days, skips gaps, and stays on an earlier day at midnight", async () => {
  const directory = await mkdtemp(join(tmpdir(), "bridge-view-log-days-"));
  for (const day of ["2026-11-18", "2026-11-19", "2026-11-20", "2026-11-24"]) {
    await writeFile(join(directory, `watch-${day}.jsonl`), `${day} fixture\n`);
  }
  // Plain-text days of Bridge 3.5 are not listed, so [ and ] skip them.
  for (const day of ["2026-11-17", "2026-11-21", "2026-11-23"]) {
    await writeFile(join(directory, `watch-${day}.log`), `${day}T10:00:00Z watch started\n`);
  }
  let currentDate = new Date("2026-11-25T23:59:59Z");
  const requested: string[] = [];
  const press = (key: string) => process.stdin.emit("keypress", key, { name: key });
  const waitForDate = async (day: string, requestCount: number) => {
    const deadline = Date.now() + 2_000;
    while (
      requested.length < requestCount ||
      requested[requestCount - 1] !== day ||
      !writtenSoFar().includes(`Watcher log ${day}`)
    ) {
      if (Date.now() >= deadline) throw new Error(`viewer did not show ${day}; reads=${requested.join(",")}`);
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
  };
  let sequenceFailure: unknown;
  try {
    const resultPromise = runInTerminal(
      {
        logbook: { command: "logbook", args: [], available: true, overridden: false },
        temporaryDirectory: "/nowhere/tmp",
        logbookApi: createInMemoryLogbook(),
        now: () => currentDate,
        startWatcher: {
          command: "node",
          args: ["bridge.ts", "watch"],
          directory,
          enabled: false,
          watcherRunning: () => false,
          spawn: () => {
            assert.fail("--no-watch must not spawn a watcher");
          },
        },
        readWatcherLog: async (date) => {
          const day = date.toISOString().slice(0, 10);
          requested.push(day);
          return `${day} log line\n`;
        },
      },
      () => {
        void (async () => {
          try {
            await new Promise((resolve) => setTimeout(resolve, 0));
            press("l");
            await waitForDate("2026-11-25", 1);
            press("[");
            await waitForDate("2026-11-24", 2);
            press("[");
            await waitForDate("2026-11-20", 3);
            press("[");
            await waitForDate("2026-11-19", 4);
            press("[");
            await waitForDate("2026-11-18", 5);
            press("[");
            await new Promise((resolve) => setTimeout(resolve, 20));
            press("]");
            await waitForDate("2026-11-19", 6);
            press("]");
            await waitForDate("2026-11-20", 7);
            press("]");
            await waitForDate("2026-11-24", 8);
            currentDate = new Date("2026-11-26T00:00:01Z");
            await new Promise((resolve) => setTimeout(resolve, 2_100));
            assert.ok(!requested.includes("2026-11-26"), "an earlier day does not refresh to today");
            press("]");
            await waitForDate("2026-11-26", 9);
            press("]");
            await new Promise((resolve) => setTimeout(resolve, 20));
            press("q");
          } catch (error) {
            sequenceFailure = error;
            press("q");
          }
        })();
      },
    );

    const result = await resultPromise;

    assert.equal(result.code, 0);
    assert.equal(sequenceFailure, undefined, String(sequenceFailure));
    assert.deepEqual(requested, [
      "2026-11-25",
      "2026-11-24",
      "2026-11-20",
      "2026-11-19",
      "2026-11-18",
      "2026-11-19",
      "2026-11-20",
      "2026-11-24",
      "2026-11-26",
    ]);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("the log screen reads the new UTC day's file after midnight with --no-watch", async () => {
  let currentDate = new Date("2026-11-20T23:59:59Z");
  const requested: string[] = [];
  const resultPromise = runInTerminal(
    {
      logbook: { command: "logbook", args: [], available: true, overridden: false },
      temporaryDirectory: "/nowhere/tmp",
      logbookApi: createInMemoryLogbook(),
      now: () => currentDate,
      startWatcher: {
        command: "node",
        args: ["bridge.ts", "watch"],
        directory: "/state",
        enabled: false,
        watcherRunning: () => false,
        spawn: () => {
          assert.fail("--no-watch must not spawn a watcher");
        },
      },
      readWatcherLog: async (date) => {
        const day = date.toISOString().slice(0, 10);
        requested.push(day);
        if (requested.length === 1) currentDate = new Date("2026-11-21T00:00:01Z");
        else setTimeout(() => process.stdin.emit("keypress", "q", { name: "q" }), 0);
        return `${day} log line\n`;
      },
    },
    () => queueMicrotask(() => process.stdin.emit("keypress", "l", { name: "l" })),
  );

  const result = await resultPromise;

  assert.equal(result.code, 0);
  assert.deepEqual(requested, ["2026-11-20", "2026-11-21"]);
  assert.match(result.stdout, /Watcher log 2026-11-20/);
  assert.match(result.stdout, /Watcher log 2026-11-21/);
});

test("a startup problem returns before the viewer starts its watcher", async () => {
  const logbookApi = createInMemoryLogbook({
    checkResult: {
      ok: true,
      errors: [],
      warnings: ["no volumes are registered. Create one with: logbook init <name> <path>"],
    },
  });
  let spawns = 0;
  const result = await runInTerminal({
    logbook: { command: "logbook", args: [], available: true, overridden: false },
    temporaryDirectory: "/nowhere/tmp",
    logbookApi,
    startWatcher: {
      command: "node",
      args: ["bridge.ts", "watch"],
      directory: "/state",
      spawn: () => {
        spawns += 1;
        throw new Error("must not spawn");
      },
    },
  });
  assert.equal(result.code, 3);
  assert.equal(spawns, 0);
  assert.equal(result.stdout, "");
});

test("without a Logbook volume the viewer exits with code 3, names logbook init, and draws no screen", async () => {
  const logbookApi = createInMemoryLogbook({
    checkResult: {
      ok: true,
      errors: [],
      warnings: ["no volumes are registered. Create one with: logbook init <name> <path>"],
    },
  });
  const result = await runInTerminal({
    logbook: { command: "logbook", args: [], available: true, overridden: false },
    temporaryDirectory: "/nowhere/tmp",
    logbookApi,
  });
  assert.equal(result.code, 3);
  assert.equal(result.stderr, "The Logbook has no volume. Create one with `logbook init <name> <path>`.\n");
  assert.equal(result.stdout, "");
  assert.equal(result.raw, false);
  assert.deepEqual(
    logbookApi.calls.map(({ operation }) => operation),
    ["check"],
  );
});

test("the viewer starts with an old changes/ folder, other warnings, Logbook errors, or when check cannot run", async () => {
  const location = { command: "logbook", args: [], available: true, overridden: false };
  for (const checkResult of [
    { ok: true, errors: [], warnings: ["changes/ still exists; move it using docs/migrating-to-volumes.md"] },
    { ok: true, errors: [], warnings: ["volume 'work' is not a Git repository", "volume 'private' is not available"] },
    { ok: false, errors: ["volume 'work': demo/x: invalid change folder name"], warnings: [] },
  ]) {
    assert.equal(await startupProblem(location, createInMemoryLogbook({ checkResult })), undefined);
  }
  const unavailable = createInMemoryLogbook();
  unavailable.failures.check = "Logbook check failed";
  assert.equal(await startupProblem(location, unavailable), undefined);
});

test("a volume that is not a Git repository still shows its changes", async () => {
  const temporary = await temporaryFolder();
  try {
    const logbook = createInMemoryLogbook({
      changes: [listed("NBR-0001", "demo", "first")],
      checkResult: { ok: true, errors: [], warnings: ["volume 'work' is not a Git repository"] },
    });
    assert.equal(
      await startupProblem({ command: "logbook", args: [], available: true, overridden: false }, logbook),
      undefined,
    );
    const rows = await loadRows(viewSource(logbook, temporary), []);
    const expected = {
      ...record({ id: "NBR-0001", repository: "demo", slug: "first", tasks: "missing", plan: "draft" }),
      mergeRequestStatus: null,
      mergeRequest: null,
      branch: null,
      remote: null,
      volume: null,
      queued: false,
      targetMachine: null,
      claimedBy: null,
      harnessType: null,
    };
    assert.deepEqual(rows, { records: [expected], errors: [], warnings: [] });
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
});

test("the reader stays on its change when a refresh hides it from the list", () => {
  const records = [
    record({ id: "NBR-0001", repository: "repo", slug: "first" }),
    record({ id: "NBR-0002", repository: "repo", slug: "second" }),
  ];
  const reading = state({ records, screen: "reader", selectedId: "NBR-0002", documentText: "text" });
  const done = [records[0], record({ id: "NBR-0002", repository: "repo", slug: "second", spec: "done" })];
  const refreshed = applyRefresh(reading, done);
  assert.equal(refreshed.selectedId, "NBR-0002");
  const back = handleKey(refreshed, "escape").state;
  assert.equal(back.screen, "list");
  assert.equal(applyRefresh(back, done).selectedId, "NBR-0001");
  assert.equal(applyRefresh(state({ records, selectedId: "NBR-0002" }), done).selectedId, "NBR-0001");
});

test("opening a change or another document clears the previous document and error", () => {
  const records = [record({ id: "NBR-0001", repository: "repo", slug: "first" })];
  const opened = handleKey(state({ records, documentText: "old tasks", error: "old error" }), "enter").state;
  assert.equal(opened.documentText, "");
  assert.equal(opened.error, undefined);
  const switched = handleKey({ ...opened, documentText: "spec text", error: "read error" }, "2").state;
  assert.equal(switched.documentText, "");
  assert.equal(switched.error, undefined);
  assert.doesNotMatch(plain(renderReader(switched).join("\n")), /spec text|does not exist yet/);
});

test("a long or multi-line error stays on one header line within the pane", async () => {
  const records = [record({ id: "NBR-0001", repository: "repo", slug: "first" })];
  const source: ViewSource = {
    recorded: async () => {
      throw new Error(`Logbook list failed: ${"x".repeat(200)}\n    at stack line`);
    },
    unrecorded: async () => [],
    readDocument: async () => ({ text: null }),
  };
  const current = applyLoad(state({ records, height: 8 }), await loadRows(source, records));
  assert.doesNotMatch(current.error ?? "", /\n/);
  const lines = renderList({ ...current, filter: "f".repeat(200) });
  assert.equal(lines.length, 8);
  for (const line of lines) assert.ok(Array.from(plain(line)).length <= 80);
});

test("the unrecorded loader skips a linked nautilus-bridge folder and folders it cannot read", async () => {
  const temporary = await temporaryFolder();
  try {
    const elsewhere = await temporaryFolder();
    try {
      await seedUnrecorded(elsewhere, "demo/sample", { spec: frontmatter("draft") });
      await symlink(join(elsewhere, "nautilus-bridge"), join(temporary, "nautilus-bridge"));
      assert.deepEqual(await loadUnrecorded(temporary), []);
    } finally {
      await rm(elsewhere, { recursive: true, force: true });
    }
    await rm(join(temporary, "nautilus-bridge"));
    await seedUnrecorded(temporary, "demo/sample", { spec: frontmatter("draft") });
    await mkdir(join(temporary, "nautilus-bridge", "closed", "hidden"), { recursive: true });
    await chmod(join(temporary, "nautilus-bridge", "closed"), 0o000);
    try {
      assert.deepEqual(
        (await loadUnrecorded(temporary)).map(({ id }) => id),
        ["demo/sample"],
      );
    } finally {
      await chmod(join(temporary, "nautilus-bridge", "closed"), 0o700);
    }
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
});
