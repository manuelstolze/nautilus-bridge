import { harnessModels } from "../../shared/harness-models.ts";
import { printable } from "./markdown.ts";
import {
  type DocumentKind,
  type ReaderDocument,
  type ChangeRow,
  type ViewState,
  type KeyResult,
  type SettingsEdit,
  DOCUMENT_KINDS,
  HARNESS_TYPES,
  SETTING_FLAGS,
  SETTING_NAMES,
  SWITCH_VALUES,
  visibleRows,
  keepVisibleSelection,
  moveSelection,
} from "./view-state.ts";
import { logPageSize, maxLogScroll } from "./view-log.ts";
import { withLayout, documentArea, maxDocumentPan, styledDocumentLines } from "./view-screens.ts";

// How each key changes the viewer's state.

function maxReaderScroll(state: ViewState): number {
  const area = documentArea(state);
  return Math.max(0, styledDocumentLines(state, area.width).length - area.height);
}

// A page is the number of document rows the screen shows.
function pageSize(state: ViewState): number {
  return Math.max(1, documentArea(state).height);
}

// Clears the previous document, so it never shows under the new title.
function openDocument(state: ViewState, documentKind: ReaderDocument): ViewState {
  return { ...state, documentKind, documentText: "", documentFor: null, error: undefined, scroll: 0, pan: 0 };
}

// 1, 2, and 3 pick a document; [ and ] cycle through them; v opens the
// latest review.
function documentForKey(state: ViewState, key: string): ReaderDocument | undefined {
  if (key === "1" || key === "2" || key === "3") return DOCUMENT_KINDS[Number(key) - 1];
  if (key === "v") return "review";
  const index = DOCUMENT_KINDS.indexOf(state.documentKind as DocumentKind);
  if (key === "[") return DOCUMENT_KINDS[(index + DOCUMENT_KINDS.length - 1) % DOCUMENT_KINDS.length];
  if (key === "]") return DOCUMENT_KINDS[(index + 1) % DOCUMENT_KINDS.length];
  return undefined;
}

function switchDocument(state: ViewState, documentKind: ReaderDocument): KeyResult {
  if (!state.selectedId) return { state: openDocument(state, documentKind) };
  return {
    state: openDocument(state, documentKind),
    effect: { type: "load-document", changeId: state.selectedId, documentKind },
  };
}

export function handleKey(input: ViewState, key: string): KeyResult {
  const state = withLayout(input);
  if (key === "ctrl-c") return { state, effect: { type: "quit" } };
  if (state.screen === "log") return logKey(state, key);
  if (state.screen === "settings") return settingsKey(state, key);
  if (state.screen === "list") {
    const result = listKey(state, key);
    return state.layout === "split" ? followSelection(state, result) : result;
  }
  return readerKey(state, key);
}

// In the split layout the document follows the selection: a new selection
// loads its document of the same kind, scrolled to the top.
function followSelection(before: ViewState, result: KeyResult): KeyResult {
  const next = result.state;
  if (result.effect || next.selectedId === before.selectedId) return result;
  if (!next.selectedId) return { state: openDocument(next, next.documentKind) };
  return switchDocument(next, next.documentKind);
}

function listKey(state: ViewState, key: string): KeyResult {
  const lower = key.toLocaleLowerCase();
  if (state.filterEditing) {
    if (lower === "enter" || lower === "return") return { state: { ...state, filterEditing: false } };
    if (lower === "escape" || key === "\u001b") {
      const next = { ...state, filter: "", filterEditing: false };
      return { state: keepVisibleSelection(state, next) };
    }
    if (lower === "backspace" || key === "\u007f" || key === "\b") {
      const next = { ...state, filter: Array.from(state.filter).slice(0, -1).join("") };
      return { state: keepVisibleSelection(state, next) };
    }
    if (Array.from(key).length === 1 && key >= " ") {
      const next = { ...state, filter: state.filter + key };
      return { state: keepVisibleSelection(state, next) };
    }
    return { state };
  }

  if (lower === "escape" || key === "\u001b") {
    const next = { ...state, filter: "" };
    return state.filter ? { state: keepVisibleSelection(state, next) } : { state };
  }
  if (lower === "s") {
    if (state.syncing) return { state };
    return { state: { ...state, syncing: true }, effect: { type: "force-sync" } };
  }
  if (key === "/") return { state: { ...state, filterEditing: true } };
  if (lower === "l") return openLog(state);
  if (key === ",") return openSettings(state);
  if (lower === "a") {
    const next = { ...state, showAll: !state.showAll };
    return { state: keepVisibleSelection(state, next) };
  }
  if (lower === "up" || lower === "k") return { state: moveSelection(state, -1) };
  if (lower === "down" || lower === "j") return { state: moveSelection(state, 1) };
  if (state.layout === "split") {
    if (lower === "enter" || lower === "return" || lower === "tab" || lower === "l") {
      return { state: { ...state, screen: "reader" } };
    }
    const documentKind = documentForKey(state, key);
    if (documentKind) return switchDocument(state, documentKind);
  } else if (lower === "enter" || lower === "return" || key === "v") {
    const record = visibleRows(state).find((item) => item.id === state.selectedId);
    if (!record) return { state };
    const documentKind: ReaderDocument = key === "v" ? "review" : "spec";
    const next = { ...openDocument(state, documentKind), screen: "reader" as const };
    return {
      state: next,
      effect: { type: "load-document", changeId: record.id, documentKind },
    };
  }
  if (lower === "q") return { state, effect: { type: "quit" } };
  return { state };
}

function openLog(state: ViewState): KeyResult {
  return {
    state: {
      ...state,
      screen: "log",
      logReturn: state.screen as "list" | "reader",
      logChangeId: state.selectedId,
      logChangeFilter: null,
      logProblemsOnly: false,
    },
    effect: { type: "load-log" },
  };
}

// Opens the settings screen and loads the settings. The screen it was
// opened from keeps its state for the return.
function openSettings(state: ViewState): KeyResult {
  const from = state.screen === "settings" ? state.settingsReturn : state.screen;
  return {
    state: { ...state, screen: "settings", settingsReturn: from, settingsEdit: undefined, settingsMessage: undefined },
    effect: { type: "load-settings" },
  };
}

function readerKey(state: ViewState, key: string): KeyResult {
  const lower = key.toLocaleLowerCase();
  if (lower === "s") {
    if (state.syncing) return { state };
    return { state: { ...state, syncing: true }, effect: { type: "force-sync" } };
  }
  if (lower === "l") return openLog(state);
  if (key === ",") return openSettings(state);
  const back =
    lower === "escape" ||
    key === "\u001b" ||
    lower === "q" ||
    (state.layout === "split" && (lower === "shift-tab" || lower === "h"));
  if (back) return { state: { ...state, screen: "list" } };
  const documentKind = documentForKey(state, key);
  if (documentKind) return switchDocument(state, documentKind);

  if (lower === "up" || lower === "k") return { state: { ...state, scroll: Math.max(0, state.scroll - 1) } };
  if (lower === "down" || lower === "j") {
    return { state: { ...state, scroll: Math.min(maxReaderScroll(state), state.scroll + 1) } };
  }
  if (lower === "pageup" || lower === "pgup") {
    return { state: { ...state, scroll: Math.max(0, state.scroll - pageSize(state)) } };
  }
  if (lower === "pagedown" || lower === "pgdn") {
    return {
      state: { ...state, scroll: Math.min(maxReaderScroll(state), state.scroll + pageSize(state)) },
    };
  }
  if (key === "g") return { state: { ...state, scroll: 0 } };
  if (key === "G") return { state: { ...state, scroll: maxReaderScroll(state) } };
  if (lower === "m") {
    const next = { ...state, raw: !state.raw, scroll: 0 };
    if (!next.raw) {
      const area = documentArea(next);
      next.pan = Math.min(next.pan, maxDocumentPan(next, area.width));
    }
    return { state: next };
  }
  if (!state.raw && (key === "left" || key === "right")) {
    const area = documentArea(state);
    const maxPan = maxDocumentPan(state, area.width);
    const currentPan = Math.min(maxPan, state.pan);
    const step = Math.max(1, Math.floor(area.width / 2));
    const pan = key === "right" ? Math.min(maxPan, currentPan + step) : Math.max(0, currentPan - step);
    return { state: { ...state, pan } };
  }
  return { state };
}

function withLogScroll(state: ViewState, next: ViewState): ViewState {
  const wasAtEnd = state.logScroll >= maxLogScroll(state);
  const maxScroll = maxLogScroll(next);
  return { ...next, logScroll: wasAtEnd ? maxScroll : Math.min(state.logScroll, maxScroll) };
}

export function applyLog(state: ViewState, date: string, text: string | undefined, error?: string): ViewState {
  const lines =
    text === undefined
      ? []
      : printable(text)
          .replace(/\r?\n$/, "")
          .split(/\r?\n/);
  const next = { ...state, logDate: date, logExists: text !== undefined, logLines: lines, logError: error };
  return withLogScroll(state, next);
}

function logKey(state: ViewState, key: string): KeyResult {
  const next = state.logNotice ? { ...state, logNotice: undefined } : state;
  const lower = key.toLocaleLowerCase();
  if (lower === "escape" || key === "\u001b" || lower === "l") {
    return { state: { ...next, screen: next.logReturn } };
  }
  if (lower === "q") return { state: next, effect: { type: "quit" } };
  if (key === ",") return openSettings(next);
  if (lower === "c") {
    if (!state.logChangeId) return { state: next };
    const logChangeFilter = state.logChangeFilter ? null : state.logChangeId;
    return { state: withLogScroll(state, { ...next, logChangeFilter }) };
  }
  if (lower === "e") return { state: withLogScroll(state, { ...next, logProblemsOnly: !state.logProblemsOnly }) };
  if (key === "[") return { state: next, effect: { type: "load-log", step: -1 } };
  if (key === "]") return { state: next, effect: { type: "load-log", step: 1 } };
  if (lower === "w") return { state: next, effect: { type: "toggle-watcher" } };
  if (lower === "d") {
    if (state.delegationPauseRunning) return { state: next };
    return {
      state: { ...next, delegationPauseRunning: true },
      effect: { type: "toggle-delegation", paused: state.delegationPaused },
    };
  }
  if (lower === "up" || lower === "k") return { state: { ...next, logScroll: Math.max(0, next.logScroll - 1) } };
  if (lower === "down" || lower === "j")
    return { state: { ...next, logScroll: Math.min(maxLogScroll(next), next.logScroll + 1) } };
  if (lower === "pageup" || lower === "pgup") {
    return { state: { ...next, logScroll: Math.max(0, next.logScroll - Math.max(1, logPageSize(next))) } };
  }
  if (lower === "pagedown" || lower === "pgdn") {
    return {
      state: { ...next, logScroll: Math.min(maxLogScroll(next), next.logScroll + Math.max(1, logPageSize(next))) },
    };
  }
  if (key === "g") return { state: { ...next, logScroll: 0 } };
  if (key === "G") return { state: { ...next, logScroll: maxLogScroll(next) } };
  return { state: next };
}

// The settings screen: j/k and the arrows select a row, Enter starts an
// edit, and Esc or q returns to the screen it was opened from. Each edit
// takes its own keys until Enter confirms or Esc cancels it.
function settingsKey(state: ViewState, key: string): KeyResult {
  const lower = key.toLocaleLowerCase();
  if (state.settingsEdit) return settingsEditKey(state, state.settingsEdit, key);
  if (lower === "escape" || key === "\u001b" || lower === "q") {
    return { state: { ...state, screen: state.settingsReturn } };
  }
  if (lower === "up" || lower === "k") return { state: { ...state, settingsRow: Math.max(0, state.settingsRow - 1) } };
  if (lower === "down" || lower === "j") {
    return { state: { ...state, settingsRow: Math.min(SETTING_NAMES.length - 1, state.settingsRow + 1) } };
  }
  if (lower === "enter" || lower === "return") return startSettingsEdit(state);
  if (lower === "r") {
    const setting = SETTING_NAMES[state.settingsRow];
    if (!state.settings || state.settingsRunning || !setting) return { state };
    return changeSetting(state, [SETTING_FLAGS[setting], setting === "delegateUntargeted" ? "off" : "default"]);
  }
  return { state };
}

// Ends the edit and runs one `bridge settings` call; no second call starts
// while one runs.
function changeSetting(state: ViewState, flags: string[]): KeyResult {
  if (state.settingsRunning) return { state: { ...state, settingsEdit: undefined } };
  return {
    state: { ...state, settingsEdit: undefined, settingsRunning: true, settingsMessage: undefined },
    effect: { type: "change-setting", flags },
  };
}

// A harness type that leaves the saved model invalid asks for a model of
// the new type first, since `bridge settings` rejects the type alone.
function confirmChoice(state: ViewState, edit: Exclude<SettingsEdit, { kind: "number" }>): KeyResult {
  const value = edit.options[edit.index];
  if (value === undefined) return { state: { ...state, settingsEdit: undefined } };
  if (edit.kind === "model-for-type") {
    return changeSetting(state, [SETTING_FLAGS.harnessType, edit.harnessType, SETTING_FLAGS.harnessModel, value]);
  }
  if (edit.setting === "harnessType" && state.settings) {
    const options = allowedModels(state, value);
    if (!options.includes(state.settings.harness_model)) {
      return { state: { ...state, settingsEdit: { kind: "model-for-type", harnessType: value, options, index: 0 } } };
    }
  }
  return changeSetting(state, [SETTING_FLAGS[edit.setting], value]);
}

// Number settings start with an empty input; harness type, model, and
// delegate untargeted offer only their allowed values, with the current
// value selected.
function startSettingsEdit(state: ViewState): KeyResult {
  const report = state.settings;
  const setting = SETTING_NAMES[state.settingsRow];
  if (!report || state.settingsRunning || !setting) return { state };
  if (setting === "harnessType" || setting === "harnessModel") {
    const options = setting === "harnessType" ? HARNESS_TYPES : allowedModels(state, report.harness_type);
    const current = setting === "harnessType" ? report.harness_type : report.harness_model;
    const index = Math.max(0, options.indexOf(current));
    return { state: { ...state, settingsEdit: { kind: "choice", setting, options, index } } };
  }
  if (setting === "delegateUntargeted") {
    const index = SWITCH_VALUES.indexOf(report.delegate_untargeted ? "on" : "off");
    return { state: { ...state, settingsEdit: { kind: "choice", setting, options: SWITCH_VALUES, index } } };
  }
  return { state: { ...state, settingsEdit: { kind: "number", setting, text: "" } } };
}

function allowedModels(state: ViewState, harnessType: string): string[] {
  const models = state.settingsModels ?? harnessModels().models;
  return [...(models[harnessType as keyof typeof models] ?? ["default"])];
}

function settingsEditKey(state: ViewState, edit: SettingsEdit, key: string): KeyResult {
  const lower = key.toLocaleLowerCase();
  if (lower === "escape" || key === "\u001b") return { state: { ...state, settingsEdit: undefined } };
  if (edit.kind === "number") {
    if (lower === "backspace" || key === "\u007f" || key === "\b") {
      return { state: { ...state, settingsEdit: { ...edit, text: edit.text.slice(0, -1) } } };
    }
    if (/^[0-9]$/.test(key)) return { state: { ...state, settingsEdit: { ...edit, text: edit.text + key } } };
    if (lower === "enter" || lower === "return") {
      if (!edit.text) return { state: { ...state, settingsEdit: undefined } };
      return changeSetting(state, [SETTING_FLAGS[edit.setting], edit.text]);
    }
    return { state };
  }
  if (lower === "enter" || lower === "return") return confirmChoice(state, edit);
  if (lower === "up" || lower === "k") {
    return { state: { ...state, settingsEdit: { ...edit, index: Math.max(0, edit.index - 1) } } };
  }
  if (lower === "down" || lower === "j") {
    return { state: { ...state, settingsEdit: { ...edit, index: Math.min(edit.options.length - 1, edit.index + 1) } } };
  }
  return { state };
}

export function applyRefresh(state: ViewState, records: ChangeRow[], documentText?: string | null): ViewState {
  const next = keepVisibleSelection(state, { ...state, records });
  const textChanged = documentText !== undefined && documentText !== state.documentText;
  const selectionChanged = next.selectedId !== state.selectedId;
  return {
    ...next,
    documentText: documentText === undefined ? state.documentText : documentText,
    scroll: textChanged ? 0 : state.scroll,
    pan: textChanged || selectionChanged ? 0 : state.pan,
  };
}
