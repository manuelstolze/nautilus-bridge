import { execFile } from "node:child_process";
import { readdir, readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { emitKeypressEvents } from "node:readline";
import { join, resolve } from "node:path";
import { bridgeError, errorExitCode } from "../../shared/errors.ts";
import type { BridgeError } from "../../shared/errors.ts";
import { readFrontmatter } from "../../shared/frontmatter.ts";
import { logFileName, stateDirectory, type WatcherState as WatcherFailures } from "../../shared/watcher-files.ts";
import { remoteLocation } from "../../shared/remote.ts";
import { readReadiness as readStoredReadiness, READINESS_CHECK_NAMES, type ReadinessReport, type ReadinessStatus } from "../../shared/readiness-file.ts";
import { createLogbook, type ChangeSummary, type Logbook, type LogbookRunner, type LogbookVolume } from "../../shared/logbook.ts";
import { moduleTransport } from "../../shared/modules.ts";
import { checkModuleVersion, logbookVersionMessage, MODULE_VERSION_RANGES } from "../../shared/versions.ts";
import { blockingPrerequisites, type BlockingPrerequisite } from "../../shared/prerequisites.ts";
import { pathIsWithin, unsafeUnrecordedPath } from "../../shared/paths.ts";
import type { ModuleLocation } from "../../shared/types.ts";
import React from "react";
import { renderToString } from "ink";
import { reverseVideo } from "./ui/parts.ts";
import { SplitScreen } from "./ui/screens/split.ts";
import { ListScreen } from "./ui/screens/list.ts";
import { ReaderScreen } from "./ui/screens/reader.ts";
import { LogScreen } from "./ui/screens/log.ts";
import { ReadinessScreen } from "./ui/screens/readiness.ts";
import { fitText, RESET, sliceColumns, visibleWidth } from "./ui/text.ts";
import { printable, renderMarkdown, type RenderedLine } from "./markdown.ts";
import { syncItems } from "./sync-status.ts";
import { createWatcherController, liveWatcherFailures, type WatcherControllerOptions, type WatcherState } from "./watcher.ts";
import { createReadinessCheckController, type ReadinessCheckControllerOptions, type ReadinessCheckState } from "./readiness-check.ts";

export type DocumentKind = "spec" | "plan" | "tasks";
// In the single layout the screen is the list or the reader. In the split
// layout both are shown, and the screen names the focused panel: "list" the
// changes panel and "reader" the document panel.
export type ViewScreen = "list" | "reader" | "log" | "readiness";
export type ViewLayout = "split" | "single";

// A recorded change is read by its ID through the Logbook. An unrecorded
// change is a folder in the temporary folder.
export type RowSource =
  | { type: "recorded" }
  | { type: "unrecorded"; folder: string };

export type ChangeRow = {
  id: string;
  repository: string;
  slug: string;
  ticket: string | null;
  statuses: Record<DocumentKind, string>;
  // A recorded change's Logbook volume. Unrecorded changes have none.
  volume?: string | null;
  // A recorded change's merge request status, merge request link, branch,
  // and remote from `logbook list`. Unrecorded changes have none.
  mergeRequestStatus?: string | null;
  mergeRequest?: string | null;
  branch?: string | null;
  remote?: string | null;
  blockedBy: BlockingPrerequisite[];
  // A recorded change's queue flag, claim, and harness type.
  queued?: boolean;
  claimedBy?: string | null;
  harnessType?: string | null;
  source: RowSource;
};

export type DocumentResult = { text: string | null; error?: string; warnings?: string[] };

export type RecordedRows = { records: ChangeRow[]; warnings: string[]; error?: string };

export type ViewSource = {
  recorded(): Promise<ChangeRow[]>;
  recordedWithWarnings?(options?: { syncNow?: true }): Promise<RecordedRows>;
  unrecorded(): Promise<ChangeRow[]>;
  readDocument(row: ChangeRow, documentKind: DocumentKind): Promise<DocumentResult>;
};

export type ViewState = {
  screen: ViewScreen;
  // Derived from the width on every key, resize, and render.
  layout: ViewLayout;
  records: ChangeRow[];
  showAll: boolean;
  filter: string;
  filterEditing: boolean;
  selectedId: string | null;
  documentKind: DocumentKind;
  documentText: string | null;
  // The change whose document is in documentText.
  documentFor: string | null;
  scroll: number;
  raw: boolean;
  pan: number;
  width: number;
  height: number;
  color: boolean;
  syncVolumes?: LogbookVolume[];
  syncing?: boolean;
  warning?: string;
  watcher: WatcherState;
  // The running watcher's failures from its state file, read on each refresh.
  failures?: WatcherFailures;
  logLines: string[];
  logDate: string;
  logExists: boolean;
  logReturn: "list" | "reader";
  logScroll: number;
  logNotice?: string;
  logError?: string;
  readiness: ReadinessReport | undefined;
  readinessScroll: number;
  readinessReturn: "list" | "reader";
  readinessCheck: ReadinessCheckState;
  error?: string;
};

export type ViewEffect =
  | { type: "quit" }
  | { type: "load-document"; changeId: string; documentKind: DocumentKind }
  | { type: "load-log" }
  | { type: "load-readiness" }
  | { type: "start-readiness" }
  | { type: "toggle-watcher" }
  | { type: "force-sync" };

type KeyResult = { state: ViewState; effect?: ViewEffect };
type DisplayLine = { text: string; id?: string };

const DOCUMENT_KINDS: DocumentKind[] = ["spec", "plan", "tasks"];
const ALT_SCREEN_ON = "\u001b[?1049h";
const ALT_SCREEN_OFF = "\u001b[?1049l";
const CURSOR_HIDE = "\u001b[?25l";
const CURSOR_SHOW = "\u001b[?25h";
const SYNC_UPDATE_ON = "\u001b[?2026h";
const SYNC_UPDATE_OFF = "\u001b[?2026l";
const CURSOR_HOME = "\u001b[H";
const ERASE_LINE_END = "\u001b[K";
const ERASE_BELOW = "\u001b[J";
const DIM = "\u001b[2m";
const BOLD = "\u001b[1m";
const SECTION_STYLE = "\u001b[1;2m";
const RENDERED_DOCUMENT_CACHE = new Map<string, RenderedLine[]>();
const MAX_DOCUMENT_CACHE = 64;

export function visibleRows(state: Pick<ViewState, "records" | "showAll" | "filter">): ChangeRow[] {
  const filter = state.filter.toLocaleLowerCase();
  return state.records
    .filter((record) => state.showAll || !["done", "abandoned"].includes(record.statuses.spec))
    .filter((record) => {
      if (!filter) return true;
      return [record.id, record.slug, record.repository, record.ticket ?? "", record.volume ?? ""].some((value) =>
        value.toLocaleLowerCase().includes(filter),
      );
    })
    .sort((left, right) =>
      Number(isUnrecorded(left)) - Number(isUnrecorded(right)) ||
      left.repository.localeCompare(right.repository) ||
      (left.volume ?? "").localeCompare(right.volume ?? "") ||
      (isUnrecorded(left) ? left.slug.localeCompare(right.slug) : left.id.localeCompare(right.id)));
}

function isUnrecorded(record: ChangeRow): boolean {
  return record.source.type === "unrecorded";
}

function selectedIndex(rows: ChangeRow[], id: string | null): number {
  return rows.findIndex((record) => record.id === id);
}

function keepVisibleSelection(previous: ViewState, next: ViewState): ViewState {
  const rows = visibleRows(next);
  if (rows.some((record) => record.id === next.selectedId)) return next;
  // The reader stays on its change while the change exists, even when a
  // refresh hides it from the list, for example once its spec is done.
  if (next.screen === "reader" && next.records.some((record) => record.id === next.selectedId)) return next;
  const oldIndex = Math.max(0, selectedIndex(visibleRows(previous), previous.selectedId));
  return { ...next, selectedId: rows[Math.min(oldIndex, rows.length - 1)]?.id ?? null };
}

function moveSelection(state: ViewState, direction: -1 | 1): ViewState {
  const rows = visibleRows(state);
  if (rows.length === 0) return { ...state, selectedId: null };
  const index = selectedIndex(rows, state.selectedId);
  const next = index < 0 ? (direction > 0 ? 0 : rows.length - 1) : Math.max(0, Math.min(rows.length - 1, index + direction));
  return { ...state, selectedId: rows[next].id };
}

function wrapLine(line: string, width: number): string[] {
  const characters = Array.from(line);
  const safeWidth = Math.max(1, width);
  if (characters.length === 0) return [""];
  const result: string[] = [];
  for (let offset = 0; offset < characters.length; offset += safeWidth) {
    result.push(characters.slice(offset, offset + safeWidth).join(""));
  }
  return result;
}

function maxReaderScroll(state: ViewState): number {
  const area = documentArea(state);
  return Math.max(0, area.prefix.length + styledDocumentLines(state, area.width).length - area.height);
}

// A page is the number of document rows the panel shows.
function pageSize(state: ViewState): number {
  return Math.max(1, documentArea(state).height);
}

// Clears the previous document, so it never shows under the new title.
function openDocument(state: ViewState, documentKind: DocumentKind): ViewState {
  return { ...state, documentKind, documentText: "", documentFor: null, error: undefined, scroll: 0, pan: 0 };
}

export function layoutFor(width: number): ViewLayout {
  return width >= SPLIT_MIN_WIDTH ? "split" : "single";
}

export function withLayout(state: ViewState): ViewState {
  const layout = layoutFor(state.width);
  const next = state.layout === layout ? state : { ...state, layout };
  if (!next.raw && next.pan > 0) {
    const area = documentArea(next);
    const pan = Math.min(next.pan, maxDocumentPan(next, area.width));
    return pan === next.pan ? next : { ...next, pan };
  }
  return next;
}

// Whether the screen shows a document: always in the split layout, and in
// the reader of the single layout.
export function showsDocument(state: ViewState): boolean {
  return state.screen !== "log" && state.screen !== "readiness" && (layoutFor(state.width) === "split" || state.screen === "reader");
}

// 1, 2, and 3 pick a document; [ and ] cycle through them.
function documentForKey(state: ViewState, key: string): DocumentKind | undefined {
  if (key === "1" || key === "2" || key === "3") return DOCUMENT_KINDS[Number(key) - 1];
  const index = DOCUMENT_KINDS.indexOf(state.documentKind);
  if (key === "[") return DOCUMENT_KINDS[(index + DOCUMENT_KINDS.length - 1) % DOCUMENT_KINDS.length];
  if (key === "]") return DOCUMENT_KINDS[(index + 1) % DOCUMENT_KINDS.length];
  return undefined;
}

function switchDocument(state: ViewState, documentKind: DocumentKind): KeyResult {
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
  if (state.screen === "readiness") return readinessKey(state, key);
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
  if (lower === "r") return openReadiness(state);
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
  } else if (lower === "enter" || lower === "return") {
    const record = visibleRows(state).find((item) => item.id === state.selectedId);
    if (!record) return { state };
    const next = { ...openDocument(state, "spec"), screen: "reader" as const };
    return {
      state: next,
      effect: { type: "load-document", changeId: record.id, documentKind: "spec" },
    };
  }
  if (lower === "q") return { state, effect: { type: "quit" } };
  return { state };
}

function openLog(state: ViewState): KeyResult {
  return {
    state: { ...state, screen: "log", logReturn: state.screen as "list" | "reader" },
    effect: { type: "load-log" },
  };
}

function openReadiness(state: ViewState): KeyResult {
  return {
    state: { ...state, screen: "readiness", readinessReturn: state.screen as "list" | "reader", readinessScroll: 0 },
    effect: { type: "load-readiness" },
  };
}

function readinessKey(state: ViewState, key: string): KeyResult {
  const lower = key.toLocaleLowerCase();
  // l switches to the log tab, which returns to the screen that opened
  // the readiness screen.
  if (lower === "l") {
    return { state: { ...state, screen: "log", logReturn: state.readinessReturn }, effect: { type: "load-log" } };
  }
  if (lower === "s") {
    if (state.readinessCheck.status === "checking") return { state };
    return { state: { ...state, readinessCheck: { status: "checking" } }, effect: { type: "start-readiness" } };
  }
  if (lower === "escape" || key === "\u001b" || lower === "r" || lower === "q") {
    return { state: { ...state, screen: state.readinessReturn } };
  }
  if (lower === "up" || lower === "k") return { state: { ...state, readinessScroll: Math.max(0, state.readinessScroll - 1) } };
  if (lower === "down" || lower === "j") {
    return { state: { ...state, readinessScroll: Math.min(maxReadinessScroll(state), state.readinessScroll + 1) } };
  }
  const page = readinessPageSize(state);
  if (lower === "pageup" || lower === "pgup") {
    return { state: { ...state, readinessScroll: Math.max(0, state.readinessScroll - page) } };
  }
  if (lower === "pagedown" || lower === "pgdn") {
    return { state: { ...state, readinessScroll: Math.min(maxReadinessScroll(state), state.readinessScroll + page) } };
  }
  if (key === "g") return { state: { ...state, readinessScroll: 0 } };
  if (key === "G") return { state: { ...state, readinessScroll: maxReadinessScroll(state) } };
  return { state };
}

function readerKey(state: ViewState, key: string): KeyResult {
  const lower = key.toLocaleLowerCase();
  if (lower === "s") {
    if (state.syncing) return { state };
    return { state: { ...state, syncing: true }, effect: { type: "force-sync" } };
  }
  if (lower === "l") return openLog(state);
  if (lower === "r") return openReadiness(state);
  const back = lower === "escape" || key === "\u001b" || lower === "q" ||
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

function logContent(state: ViewState, width: number): string[] {
  const source = state.logExists ? state.logLines : [`No watcher log for ${state.logDate} yet.`];
  return source.flatMap((line) => wrapLine(line, width));
}

function logHeaders(state: ViewState): string[] {
  const headers: string[] = [];
  const width = Math.max(1, state.width - 2);
  if (state.logNotice) headers.push(...wrapLine(state.logNotice, width));
  const watcherReason = "reason" in state.watcher ? state.watcher.reason : undefined;
  if (state.watcher.status === "error" || watcherReason) {
    headers.push(...wrapLine(`Watcher stopped on error: ${errorMessage(watcherReason ?? "unknown error")}`, width));
  }
  if (state.logError) headers.push(...wrapLine(`Log read error: ${errorMessage(state.logError)}`, width));
  return headers;
}

function maxLogScroll(state: ViewState): number {
  const width = Math.max(1, state.width - 2);
  const contentHeight = Math.max(0, fullPanel(state).height - 2 - logHeaders(state).length);
  return Math.max(0, logContent(state, width).length - contentHeight);
}

export function applyLog(state: ViewState, date: string, text: string | undefined, error?: string): ViewState {
  const wasAtEnd = state.logScroll >= maxLogScroll(state);
  const lines = text === undefined ? [] : printable(text).replace(/\r?\n$/, "").split(/\r?\n/);
  const next = { ...state, logDate: date, logExists: text !== undefined, logLines: lines, logError: error };
  const maxScroll = maxLogScroll(next);
  return { ...next, logScroll: wasAtEnd ? maxScroll : Math.min(state.logScroll, maxScroll) };
}

function logKey(state: ViewState, key: string): KeyResult {
  const next = state.logNotice ? { ...state, logNotice: undefined } : state;
  const lower = key.toLocaleLowerCase();
  if (lower === "escape" || key === "\u001b" || lower === "l") {
    return { state: { ...next, screen: next.logReturn } };
  }
  // r switches to the readiness tab, which returns to the screen that
  // opened the log.
  if (lower === "r") {
    return {
      state: { ...next, screen: "readiness", readinessReturn: next.logReturn, readinessScroll: 0 },
      effect: { type: "load-readiness" },
    };
  }
  if (lower === "q") return { state: next, effect: { type: "quit" } };
  if (lower === "w") return { state: next, effect: { type: "toggle-watcher" } };
  if (lower === "up" || lower === "k") return { state: { ...next, logScroll: Math.max(0, next.logScroll - 1) } };
  if (lower === "down" || lower === "j") return { state: { ...next, logScroll: Math.min(maxLogScroll(next), next.logScroll + 1) } };
  if (lower === "pageup" || lower === "pgup") {
    return { state: { ...next, logScroll: Math.max(0, next.logScroll - Math.max(1, fullPanel(next).height - 2)) } };
  }
  if (lower === "pagedown" || lower === "pgdn") {
    return { state: { ...next, logScroll: Math.min(maxLogScroll(next), next.logScroll + Math.max(1, fullPanel(next).height - 2)) } };
  }
  if (key === "g") return { state: { ...next, logScroll: 0 } };
  if (key === "G") return { state: { ...next, logScroll: maxLogScroll(next) } };
  return { state: next };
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

// The ID of an unrecorded change already holds its repository and slug.
function rowName(record: ChangeRow): string {
  if (isUnrecorded(record)) return record.id;
  const ticket = record.ticket ? ` ${record.ticket}` : "";
  return `${record.id} ${record.slug}${ticket}`;
}

function isBlocked(record: ChangeRow): boolean {
  return !isUnrecorded(record) && record.blockedBy.length > 0 &&
    !["done", "abandoned"].includes(record.statuses.spec);
}

// The queue and claim state of an open recorded change.
function isOpenRecorded(record: ChangeRow): boolean {
  return !isUnrecorded(record) && !["done", "abandoned"].includes(record.statuses.spec);
}

function workflowMarker(record: ChangeRow): string {
  if (!isOpenRecorded(record)) return "";
  if (record.claimedBy) return `  @${record.claimedBy}`;
  return record.queued ? "  queued" : "";
}

function workflowLine(record: ChangeRow): string | undefined {
  if (!isOpenRecorded(record)) return undefined;
  if (record.claimedBy) return `Claimed by ${record.claimedBy}, branch ${record.branch ?? "(none)"}`;
  if (record.queued) return `Queued: branch ${record.branch ?? "(none)"}, harness type ${record.harnessType ?? "(none)"}`;
  return undefined;
}

// The facts about one change, one per line, without the ones that are not
// set. Every line wraps to the width.
export function detailLines(record: ChangeRow | undefined, width: number): string[] {
  if (!record) return ["No change selected"];
  const facts: Array<[string, string | null | undefined]> = [
    ["Change", record.id],
    ["Slug", record.slug],
    ["Repository", record.repository],
    ["Volume", isUnrecorded(record) ? null : record.volume],
    ["Ticket", record.ticket],
    ["Spec", record.statuses.spec],
    ["Plan", record.statuses.plan],
    ["Tasks", record.statuses.tasks],
  ];
  if (!isUnrecorded(record)) {
    facts.push(
      ["MR status", record.mergeRequestStatus],
      ["MR", record.mergeRequest],
      ["Branch", record.branch],
      ["Remote", record.remote],
    );
  }
  const lines = facts
    .filter((fact): fact is [string, string] => typeof fact[1] === "string" && fact[1] !== "")
    .map(([label, value]) => `${label.padEnd(11)}${value}`);
  if (isBlocked(record)) lines.push(...record.blockedBy.map(({ id, reason }) => `Blocked by ${id} (${reason})`));
  const workflow = workflowLine(record);
  if (workflow) lines.push(workflow);
  return lines.flatMap((line) => wrapLine(line, width));
}

const MARKERS: Record<string, { symbol: string; style: string }> = {
  draft: { symbol: "○", style: "\u001b[33m" },
  approved: { symbol: "●", style: "\u001b[32m" },
  done: { symbol: "✓", style: "\u001b[34m" },
  abandoned: { symbol: "✗", style: "\u001b[2m" },
  missing: { symbol: "·", style: "\u001b[2m" },
};

// One marker for a document status. The symbols tell the statuses apart
// without colour; with colour, each is coloured by its status.
export function statusMarker(status: string, color: boolean): string {
  const marker = Object.hasOwn(MARKERS, status) ? MARKERS[status] : undefined;
  if (!marker) return "?";
  return color ? `${marker.style}${marker.symbol}${RESET}` : marker.symbol;
}

// The markers for spec, plan, and tasks, in that order.
function markersText(record: ChangeRow, color: boolean): string {
  return DOCUMENT_KINDS.map((kind) => statusMarker(record.statuses[kind], color)).join(" ");
}

function statusText(record: ChangeRow, color: boolean, marker = ""): string {
  const markers = markersText(record, color);
  if (isUnrecorded(record)) return markers;
  const blocked = isBlocked(record) ? "  blocked" : "";
  return `${markers}${blocked}${workflowMarker(record)}  mr=${record.mergeRequestStatus ?? "-"}${marker ? `  ${marker}` : ""}`;
}

function fullRow(record: ChangeRow, color: boolean, marker = ""): string {
  return `${rowName(record)}  ${statusText(record, color, marker)}`;
}

function shortRow(record: ChangeRow, color: boolean, marker = ""): string {
  return `${record.id}  ${markersText(record, color)}${marker ? `  ${marker}` : ""}`;
}

// A time from the watcher's state file as HH:MM in local time.
function clockTime(iso: string): string {
  const date = new Date(iso);
  return `${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`;
}

function oneLine(text: string): string {
  return printable(text).replace(/\s+/g, " ").trim();
}

// The watcher's marker for a recorded change: it needs the change owner, it
// is retried, or its host is retried. The short form is for narrow layouts.
export function failureMarker(record: ChangeRow, failures: WatcherFailures | undefined, short: boolean): string {
  if (!failures || isUnrecorded(record)) return "";
  const owner = failures.needsOwner[record.id];
  if (owner) return short ? "needs you" : `needs you: ${oneLine(owner.reason)}`;
  const change = failures.changes[record.id];
  if (change) return short ? "retrying" : `retrying since ${clockTime(change.since)} (${oneLine(change.reason)})`;
  if (!isOpenRecorded(record)) return "";
  const host = remoteLocation(record.remote ?? "")?.host;
  const failing = host === undefined ? undefined : failures.hosts[host];
  if (!failing) return "";
  return short ? "retrying" : `retrying since ${clockTime(failing.since)} (${host}: ${oneLine(failing.reason)})`;
}

// The section heading of a recorded change's repository, with its volume when
// the Logbook gives one.
function repositoryHeading(record: ChangeRow): string {
  return record.volume ? `${record.repository} · ${record.volume}` : record.repository;
}

// The changes panel's rows. The row rules follow ruleWidth: below 40
// columns no rows, from 40 to 59 the ID and markers, and from 60 all fields.
// A row wider than fitWidth drops its name in the compact form of the split
// layout, and otherwise puts its status on lines of its own.
function listBody(state: ViewState, rows: ChangeRow[], ruleWidth: number, fitWidth: number, compact = false): DisplayLine[] {
  if (ruleWidth < 40) return [{ text: "Pane too narrow" }];
  const section = (text: string) => (state.color ? `${SECTION_STYLE}${text}${RESET}` : text);
  const body: DisplayLine[] = [];
  let heading = "";
  let unrecorded = false;
  for (const record of rows) {
    if (isUnrecorded(record)) {
      if (!unrecorded) {
        unrecorded = true;
        body.push({ text: section("Unrecorded") });
      }
    } else if (repositoryHeading(record) !== heading) {
      heading = repositoryHeading(record);
      body.push({ text: section(heading) });
    }
    const pointer = record.id === state.selectedId ? "> " : "  ";
    const marker = failureMarker(record, state.failures, false);
    const shortMarker = failureMarker(record, state.failures, true);
    if (ruleWidth < 60) {
      body.push({ text: `${pointer}${shortRow(record, state.color, shortMarker)}`, id: record.id });
    } else {
      const row = `${pointer}${fullRow(record, state.color)}`;
      const markedRow = `${pointer}${fullRow(record, state.color, marker)}`;
      const compactRow = `${pointer}${record.id}  ${statusText(record, state.color, shortMarker)}`;
      // A marker that does not fit on the row gets a line of its own.
      const markerLine = { text: `    ${marker}` };
      if (visibleWidth(markedRow) <= fitWidth) {
        body.push({ text: markedRow, id: record.id });
      } else if (visibleWidth(row) <= fitWidth) {
        body.push({ text: row, id: record.id }, markerLine);
      } else if (compact && visibleWidth(compactRow) <= fitWidth) {
        body.push({ text: compactRow, id: record.id });
      } else {
        body.push({ text: `${pointer}${rowName(record)}`, id: record.id });
        if (isBlocked(record) || workflowMarker(record)) {
          body.push({ text: `  ${markersText(record, state.color)}${isBlocked(record) ? "  blocked" : ""}${workflowMarker(record)}` });
          body.push({ text: `  mr=${record.mergeRequestStatus ?? "-"}` });
        } else {
          body.push({ text: `  ${statusText(record, state.color)}` });
        }
        if (marker) body.push(markerLine);
      }
    }
  }
  if (body.length === 0) body.push({ text: "No changes match." });
  return body;
}

// The content of the changes panel: an optional error line, then the rows,
// scrolled so the selected row stays in view and shown in reverse video.
function changesContent(state: ViewState, ruleWidth: number, width: number, height: number, error: boolean, compact = false): string[] {
  const headers = error && state.error ? [`Error: ${state.error}`] : [];
  let body = listBody(state, visibleRows(state), ruleWidth, width, compact);
  const bodyHeight = Math.max(0, height - headers.length);
  const selectedAt = body.findIndex((line) => line.id === state.selectedId);
  if (bodyHeight > 0 && body.length > bodyHeight && selectedAt >= 0) {
    const start = Math.max(0, Math.min(selectedAt - Math.floor(bodyHeight / 2), body.length - bodyHeight));
    body = body.slice(start, start + bodyHeight);
  } else {
    body = body.slice(0, bodyHeight);
  }
  return [...headers, ...body.map((line) => {
    if (line.id !== state.selectedId || !state.color) return line.text;
    return reverseVideo(fitText(line.text, width));
  })];
}

function changesTitle(state: ViewState): string {
  const filter = state.filter || state.filterEditing ? ` /${state.filter}${state.filterEditing ? "▌" : ""}` : "";
  return `Changes (${state.showAll ? "all" : "open"}, ${visibleRows(state).length})${filter}`;
}

// Names the three documents and marks the current one: [spec] plan tasks.
function documentTitle(documentKind: DocumentKind): string {
  return DOCUMENT_KINDS.map((kind) => (kind === documentKind ? `[${kind}]` : kind)).join(" ");
}

function selectedRecord(state: ViewState): ChangeRow | undefined {
  return state.records.find((item) => item.id === state.selectedId);
}

const LIST_HELP = "↑↓ j/k move · s sync · Enter open · a all · / filter · r ready · q quit";
const LIST_HELP_COMPACT = "j/k · a q s sync";
const LIST_HELP_MEDIUM = "j/k Enter open a q s sync r ready";
const READER_HELP = "s sync · 1-3 [ ] docs · ↑↓ j/k · ←/→ pan · r ready · m raw · PgUp/Dn · g/G · Esc/q list";
const READER_HELP_COMPACT = "s sync · ←/→ pan · m raw";
const SPLIT_LIST_HELP = "↑↓ j/k · Tab/Enter doc · 1-3 · a all · / filter · r ready · s sync";
const SPLIT_READER_HELP = "↑↓ j/k · ←/→ pan · r ready · m raw · PgUp/Dn · 1-3 · s sync · Shift-Tab/h/Esc/q";
const READINESS_HELP = "↑/↓ or j/k scroll · PgUp/PgDn · g/G";

function watcherLabel(watcher: WatcherState, failures?: WatcherFailures): string {
  switch (watcher.status) {
    case "on": return failures?.watcher
      ? `watcher retrying since ${clockTime(failures.watcher.since)} (${oneLine(failures.watcher.reason)})`
      : "watcher on";
    case "off": return "watcher off";
    case "error": return "watcher stopped on error";
    case "stopping": return "stopping watcher…";
  }
}

function helpLine(
  base: string,
  watcher: WatcherState,
  width: number,
  action = "l log",
  options: { color: boolean; volumes?: LogbookVolume[]; syncing?: boolean; failures?: WatcherFailures } = { color: true },
): string {
  const label = watcherLabel(watcher, options.failures);
  const suffix = watcher.status === "error" || width < 60 ? `${action} ${label}` : `${action} · ${label}`;
  if (width < visibleWidth(suffix)) {
    const required = watcher.status === "error" && action === "l log" ? `${action} ${label}` : label;
    return fitText(required, width);
  }
  const room = width - visibleWidth(suffix) - 3;
  if (room <= 0) return suffix;
  const compact = width < 40
    ? (base.startsWith("j/k") || base.startsWith("s sync") ? "s sync q" : "↑↓ j/k")
    : base;
  const prefix = fitText(compact, room).trimEnd();
  const keyHelp = prefix ? `${prefix} · ${suffix}` : suffix;
  const syncRoom = width - visibleWidth(keyHelp) - 3;
  const items = syncItems(options.volumes ?? [], {
    color: options.color,
    width: syncRoom,
    syncing: options.syncing,
  });
  return items ? `${keyHelp} · ${items}` : keyHelp;
}

function stateHelpLine(state: ViewState, base: string, action = "l log"): string {
  return helpLine(base, state.watcher, state.width, action, {
    color: state.color,
    volumes: state.syncVolumes,
    syncing: state.syncing,
    failures: state.failures,
  });
}

// The size of a screen's one panel: the full width, and the rows between the
// tab bar and the help line, without the warning line.
function fullPanel(state: ViewState): { width: number; height: number } {
  const footerRows = state.warning ? 2 : 1;
  return { width: Math.max(0, state.width), height: Math.max(0, Math.max(1, state.height) - footerRows - TAB_ROWS) };
}

export const SPLIT_MIN_WIDTH = 100;
const LEFT_MIN_WIDTH = 44;
const CHANGES_MIN_CONTENT = 3;
// The tab bar takes the first row of every screen.
export const TAB_ROWS = 1;

// The sizes of the split layout's panels. The left column holds the changes
// panel above the details panel, and the document panel fills the rest.
export type SplitSizes = { left: number; right: number; area: number; changes: number; details: number };

// Splits the rows between the tab bar and the help line, without reserved
// rows such as the warning line, into the panels. The left column is a third
// of the width and at least 44 columns. The details panel fits its content
// and shrinks first when the screen is short; the changes panel keeps at
// least three content rows.
export function splitSizes(width: number, height: number, detailsHeight: number, reservedRows = 0): SplitSizes {
  const screenWidth = Math.max(0, width);
  const area = Math.max(0, height - TAB_ROWS - 1 - Math.max(0, reservedRows));
  const left = Math.min(screenWidth, Math.max(LEFT_MIN_WIDTH, Math.floor(screenWidth / 3)));
  const room = area - (CHANGES_MIN_CONTENT + 2);
  let details = Math.min(Math.max(0, detailsHeight) + 2, room);
  if (details < 3) details = 0;
  return { left, right: screenWidth - left, area, changes: area - details, details };
}

// The split layout, with the details panel sized to the selected change.
function splitGeometry(state: ViewState): { sizes: SplitSizes; details: string[] } {
  const warningRows = state.warning ? 1 : 0;
  const left = splitSizes(state.width, state.height, 0, warningRows).left;
  const details = detailLines(selectedRecord(state), left - 2);
  return { sizes: splitSizes(state.width, state.height, details.length, warningRows), details };
}

// Where the document goes. headers stay in place; prefix scrolls with the
// document, which gets width columns and height rows below the headers.
type DocumentArea = { headers: string[]; prefix: string[]; width: number; height: number };

function documentArea(state: ViewState, geometry?: { sizes: SplitSizes }): DocumentArea {
  const headers = state.error ? [`Error: ${state.error}`] : [];
  if (layoutFor(state.width) === "split") {
    const { right, area } = (geometry ?? splitGeometry(state)).sizes;
    return { headers, prefix: [], width: Math.max(0, right - 2), height: Math.max(0, area - 2 - headers.length) };
  }
  const panel = fullPanel(state);
  const width = Math.max(0, panel.width - 2);
  const separator = "─".repeat(width);
  const prefix = [...detailLines(selectedRecord(state), width), state.color ? `${DIM}${separator}${RESET}` : separator];
  return { headers, prefix, width, height: Math.max(0, panel.height - 2 - headers.length) };
}

function documentContent(state: ViewState, area: DocumentArea): string[] {
  const lines = [...area.prefix, ...styledDocumentLines(state, area.width)];
  const maxScroll = Math.max(0, lines.length - area.height);
  const start = Math.min(Math.max(0, state.scroll), maxScroll);
  return [...area.headers, ...lines.slice(start, start + area.height)];
}

// A screen with one panel: its content and size, and the help line.
export type SingleView = { panel: PanelView; width: number; height: number; help: string };

// The list of the single layout: the changes panel over the whole screen.
export function listView(state: ViewState): SingleView {
  const { width, height } = fullPanel(state);
  const base = state.width < 60 ? LIST_HELP_COMPACT : state.width < 100 ? LIST_HELP_MEDIUM : LIST_HELP;
  return {
    panel: { title: changesTitle(state), lines: changesContent(state, state.width, width - 2, height - 2, true), focused: true },
    width,
    height,
    help: stateHelpLine(state, base),
  };
}

function rawDocumentLines(text: string, width: number, color: boolean): RenderedLine[] {
  const source = printable(text).split("\n");
  let frontmatter = source[0] === "---";
  const result: RenderedLine[] = [];
  for (let index = 0; index < source.length; index += 1) {
    const line = source[index];
    const inFrontmatter = frontmatter;
    const wrapped = wrapLine(line, width);
    if (!color) result.push(...wrapped.map((part) => ({ text: part, mode: "wrap" as const })));
    else if (inFrontmatter) result.push(...wrapped.map((part) => ({ text: `${DIM}${part}${RESET}`, mode: "wrap" as const })));
    else if (/^#{1,6}\s/.test(line)) result.push(...wrapped.map((part) => ({ text: `${BOLD}${part}${RESET}`, mode: "wrap" as const })));
    else result.push(...wrapped.map((part) => ({ text: part, mode: "wrap" as const })));
    if (frontmatter && index > 0 && line === "---") frontmatter = false;
  }
  return result;
}

// In the split layout the document panel shows only the selected change's
// document; until it arrives the panel stays empty.
export function cachedDocumentLines(state: ViewState, width: number): RenderedLine[] {
  const split = layoutFor(state.width) === "split";
  if (split && !state.selectedId) return [{ text: "No change selected", mode: "wrap" }];
  const documentText = split && state.documentFor !== state.selectedId ? "" : state.documentText;
  const text = documentText ?? `${state.documentKind}.md does not exist yet`;
  const key = JSON.stringify([text, width, state.color, state.raw]);
  const cached = RENDERED_DOCUMENT_CACHE.get(key);
  if (cached) return cached;
  const lines = state.raw ? rawDocumentLines(text, width, state.color) : renderMarkdown(text, width, state.color);
  if (RENDERED_DOCUMENT_CACHE.size >= MAX_DOCUMENT_CACHE) {
    const oldest = RENDERED_DOCUMENT_CACHE.keys().next().value;
    if (oldest !== undefined) RENDERED_DOCUMENT_CACHE.delete(oldest);
  }
  RENDERED_DOCUMENT_CACHE.set(key, lines);
  return lines;
}

function maxDocumentPan(state: ViewState, width: number): number {
  if (state.raw) return 0;
  const widest = Math.max(0, ...cachedDocumentLines(state, width)
    .filter((line) => line.mode === "pan")
    .map((line) => visibleWidth(line.text)));
  return Math.max(0, widest - width);
}

function panHint(text: string, color: boolean): string {
  return color ? `${DIM}${text}${RESET}` : text;
}

function panLine(line: string, start: number, width: number, color: boolean): string {
  if (width <= 0) return "";
  const lineWidth = visibleWidth(line);
  const left = start > 0 && lineWidth > 0;
  const right = start + width < lineWidth;
  if (width === 1) return left ? panHint("‹", color) : right ? panHint("›", color) : sliceColumns(line, start, 1);
  const leftWidth = left ? 1 : 0;
  const rightWidth = right ? 1 : 0;
  const contentStart = Math.min(lineWidth, start + leftWidth);
  const contentWidth = Math.max(0, width - leftWidth - rightWidth);
  return `${left ? panHint("‹", color) : ""}${sliceColumns(line, contentStart, contentWidth)}${right ? panHint("›", color) : ""}`;
}

function styledDocumentLines(state: ViewState, width: number): string[] {
  const lines = cachedDocumentLines(state, width);
  const offset = Math.min(state.pan, maxDocumentPan(state, width));
  return lines.map((line) => line.mode === "pan" ? panLine(line.text, offset, width, state.color) : line.text);
}

// The reader of the single layout: the change's details above its document,
// in one panel over the whole screen.
export function readerView(state: ViewState): SingleView {
  const record = selectedRecord(state);
  const name = record
    ? (isUnrecorded(record) ? record.id : `${record.repository}/${record.id}-${record.slug}`)
    : state.selectedId ?? "Logbook";
  const { width, height } = fullPanel(state);
  const base = state.width < 100 ? READER_HELP_COMPACT : READER_HELP;
  return {
    panel: { title: `${name} · ${documentTitle(state.documentKind)}`, lines: documentContent(state, documentArea(state)), focused: true },
    width,
    height,
    help: stateHelpLine(state, base),
  };
}

const LOG_HELP = "↑/↓ or j/k scroll · PgUp/PgDn · g/G · w watcher on/off · q quit";

// The watcher log over the whole screen, scrolled to logScroll, below its
// notice and error lines.
export function logView(state: ViewState): SingleView {
  const { width, height } = fullPanel(state);
  const headers = logHeaders(state);
  const content = logContent(state, Math.max(1, width - 2));
  const contentHeight = Math.max(0, height - 2 - headers.length);
  const start = Math.min(state.logScroll, Math.max(0, content.length - contentHeight));
  return {
    panel: { title: `Watcher log ${state.logDate}`, lines: [...headers, ...content.slice(start, start + contentHeight)], focused: true },
    width,
    height,
    help: stateHelpLine(state, LOG_HELP, "Esc/l back"),
  };
}

const READINESS_STATUS_ORDER: Record<ReadinessStatus, number> = {
  "not ready": 0,
  "partly ready": 1,
  ready: 2,
  "check failed": 3,
  "not checked": 4,
};

export function readinessAge(checkedAt: string, now = new Date()): string {
  const elapsed = Math.max(0, now.getTime() - Date.parse(checkedAt));
  if (elapsed < 60_000) return "<1m";
  if (elapsed < 3_600_000) return `${Math.floor(elapsed / 60_000)}m`;
  if (elapsed < 86_400_000) return `${Math.floor(elapsed / 3_600_000)}h`;
  return `${Math.floor(elapsed / 86_400_000)}d`;
}

function readinessContent(state: ViewState, width: number): string[] {
  const report = state.readiness;
  const checking = state.readinessCheck.status === "checking";
  const error = state.readinessCheck.status === "error"
    ? [`Readiness check failed: ${state.readinessCheck.reason}`]
    : [];
  if (!report) {
    const lines = checking
      ? ["Checking agent readiness…"]
      : ["No readiness result is stored.", ...error, "Press s to start a check."];
    return lines.flatMap((line) => wrapLine(line, width));
  }
  const totals = report.totals;
  const rows = [...report.repositories].sort((left, right) =>
    READINESS_STATUS_ORDER[left.status] - READINESS_STATUS_ORDER[right.status] || left.id.localeCompare(right.id));
  const headers = [
    ...(checking ? ["Checking agent readiness… showing the last result."] : []),
    `Last result age: ${readinessAge(report.checked_at)} · checked ${report.checked_at}`,
    `Totals: ready ${totals.ready}, partly ready ${totals.partly_ready}, not ready ${totals.not_ready}, check failed ${totals.check_failed}, not checked ${totals.not_checked}`,
    ["Repository ID", "Status", "Passed", ...READINESS_CHECK_NAMES].join(" | "),
  ];
  const mark = (passed: boolean): string => state.color ? (passed ? "✓" : "✗") : (passed ? "yes" : "no");
  const lines = rows.map((repository) => [
    repository.id,
    repository.status,
    `${repository.passed}/${repository.total}`,
    ...repository.checks.map((check) => mark(check.passed)),
  ].join(" | "));
  return [...headers, ...error, ...lines].flatMap((line) => wrapLine(line, width));
}

function readinessPageSize(state: ViewState): number {
  return Math.max(1, fullPanel(state).height - 2);
}

function maxReadinessScroll(state: ViewState): number {
  const contentHeight = Math.max(0, fullPanel(state).height - 2);
  const content = readinessContent(state, Math.max(1, state.width - 2));
  return Math.max(0, content.length - contentHeight);
}

export function applyReadinessRefresh(state: ViewState, readiness: ReadinessReport | undefined): ViewState {
  const next = { ...state, readiness };
  return { ...next, readinessScroll: Math.min(state.readinessScroll, maxReadinessScroll(next)) };
}

// The last readiness result over the whole screen, scrolled to
// readinessScroll.
export function readinessView(state: ViewState): SingleView {
  const { width, height } = fullPanel(state);
  const content = readinessContent(state, Math.max(1, width - 2));
  const contentHeight = Math.max(0, height - 2);
  const start = Math.min(state.readinessScroll, Math.max(0, content.length - contentHeight));
  const help = state.readinessCheck.status === "checking"
    ? "checking… · ↑/↓ or j/k scroll · PgUp/PgDn · g/G"
    : READINESS_HELP;
  return {
    panel: { title: "Agent readiness", lines: content.slice(start, start + contentHeight), focused: true },
    width,
    height,
    help: stateHelpLine(state, help, "r/Esc back"),
  };
}

// What a panel shows: its title, its content lines, and whether it has focus.
export type PanelView = { title: string; lines: string[]; focused: boolean };

export type SplitView = { sizes: SplitSizes; changes: PanelView; details: PanelView; document: PanelView; help: string };

// The split layout: the changes panel top left, the details panel bottom
// left, the document panel on the right, and the help line last.
export function splitView(state: ViewState): SplitView {
  const geometry = splitGeometry(state);
  const { sizes, details } = geometry;
  return {
    sizes,
    changes: {
      title: changesTitle(state),
      // The split layout is at least 100 columns wide, so its rows keep the
      // blocked and mr= badges of today's wide rows.
      lines: changesContent(state, state.width, sizes.left - 2, sizes.changes - 2, false, true),
      focused: state.screen === "list",
    },
    details: { title: "Details", lines: details, focused: false },
    document: {
      title: documentTitle(state.documentKind),
      lines: documentContent(state, documentArea(state, geometry)),
      focused: state.screen === "reader",
    },
    help: stateHelpLine(state, state.screen === "list" ? SPLIT_LIST_HELP : SPLIT_READER_HELP),
  };
}

// The tab of the current screen: Changes for the list, the reader, and the
// split layout, then the log and the readiness screen.
export function screenTab(state: Pick<ViewState, "screen">): number {
  return state.screen === "log" ? 1 : state.screen === "readiness" ? 2 : 0;
}

// The warning line's message, if there is a warning.
export function warningMessage(state: Pick<ViewState, "warning">): string | undefined {
  return state.warning ? printable(errorMessage(state.warning)) : undefined;
}

// Draws an Ink screen as full screen lines for the terminal loop.
function inkLines(element: React.ReactElement, state: ViewState): string[] {
  const height = Math.max(1, state.height);
  const lines = renderToString(element, { columns: Math.max(1, state.width) }).split("\n").slice(0, height);
  while (lines.length < height) lines.push("");
  return lines;
}

// Draws the screen for the layout that fits the width.
export function render(state: ViewState): string[] {
  if (state.screen === "log") return inkLines(React.createElement(LogScreen, { state }), state);
  if (state.screen === "readiness") return inkLines(React.createElement(ReadinessScreen, { state }), state);
  if (layoutFor(state.width) === "split") return inkLines(React.createElement(SplitScreen, { state }), state);
  return inkLines(React.createElement(state.screen === "list" ? ListScreen : ReaderScreen, { state }), state);
}

export type TerminalKey = { name?: string; ctrl?: boolean; shift?: boolean };

export function terminalKey(text: string | undefined, key: TerminalKey): string {
  if (key.ctrl && key.name === "c") return "ctrl-c";
  if (key.name === "tab") return key.shift ? "shift-tab" : "tab";
  if (key.name === "left" || key.name === "right") return key.name;
  switch (key.name) {
    case "up":
    case "down":
    case "pageup":
    case "pagedown":
    case "escape":
    case "return":
    case "backspace":
      return key.name === "return" ? "enter" : key.name;
    default:
      return text || key.name || "";
  }
}

const COMMAND_TIMEOUT_MS = 30_000;

// Runs a command without blocking the screen while the viewer waits for it.
// The signal stops a running command when the viewer quits; the timeout ends
// a hanging one, so later refreshes run again.
function commandRunner(signal?: AbortSignal): LogbookRunner {
  return (command, args, env) =>
    new Promise((resolveResult) => {
      const options = {
        encoding: "utf8" as const,
        maxBuffer: 64 * 1024 * 1024,
        env: { ...process.env, ...env },
        timeout: COMMAND_TIMEOUT_MS,
        signal,
      };
      execFile(command, args, options, (error, stdout, stderr) => {
        const code = error ? (typeof error.code === "number" ? error.code : 1) : 0;
        resolveResult({ code, stdout, stderr: error && !stderr ? error.message : stderr });
      });
    });
}

function recordedRow(item: ChangeSummary): ChangeRow | undefined {
  const statuses = {} as Record<DocumentKind, string>;
  for (const kind of DOCUMENT_KINDS) {
    const status = item.documents[kind];
    if (typeof status !== "string") return undefined;
    statuses[kind] = status;
  }
  return {
    id: item.id,
    repository: item.repository,
    slug: item.slug,
    ticket: item.ticket,
    statuses,
    volume: item.volume,
    mergeRequestStatus: item.mergeRequestStatus,
    mergeRequest: item.mergeRequest,
    branch: item.branch,
    remote: item.remote,
    blockedBy: blockingPrerequisites(item.prerequisites),
    queued: item.queued,
    claimedBy: item.claimedBy,
    harnessType: item.harnessType,
    source: { type: "recorded" },
  };
}

// Records without all three document statuses are dropped from the list.
async function loadRecordedWithWarnings(logbook: Logbook, options?: { syncNow?: true }): Promise<RecordedRows> {
  const result = await logbook.list(options);
  return result.ok
    ? { records: result.value.flatMap((item) => recordedRow(item) ?? []), warnings: result.warnings }
    : { records: [], warnings: result.warnings, error: result.error };
}

export async function loadRecorded(logbook: Logbook): Promise<ChangeRow[]> {
  const result = await loadRecordedWithWarnings(logbook);
  if (result.error) throw new Error(result.error);
  return result.records;
}

// Lists the subfolders of a folder that is the user's own and not a link. A
// folder that is missing or cannot be read has no subfolders.
async function folders(root: string, path: string): Promise<string[]> {
  if (unsafeUnrecordedPath(root, path)) return [];
  try {
    const entries = await readdir(path, { withFileTypes: true });
    return entries.filter((entry) => entry.isDirectory()).map((entry) => entry.name);
  } catch (error) {
    if (["ENOENT", "EACCES", "EPERM", "ENOTDIR"].includes((error as NodeJS.ErrnoException).code ?? "")) return [];
    throw error;
  }
}

// Lists <temporary folder>/nautilus-bridge/<repository-id>/<slug>/, the layout
// `bridge delegate --unrecorded` reads. Links and entries of another user are
// skipped, as `delegate` rejects them.
export async function loadUnrecorded(temporaryDirectory: string): Promise<ChangeRow[]> {
  const root = resolve(temporaryDirectory, "nautilus-bridge");
  const rows: ChangeRow[] = [];
  for (const repository of await folders(root, root)) {
    for (const slug of await folders(root, join(root, repository))) {
      const folder = join(root, repository, slug);
      if (unsafeUnrecordedPath(root, folder)) continue;
      const statuses = {} as Record<DocumentKind, string>;
      for (const kind of DOCUMENT_KINDS) {
        const fields = readFrontmatter(join(folder, `${kind}.md`));
        statuses[kind] = fields === undefined ? "missing" : fields.status || "invalid";
      }
      rows.push({
        id: `${repository}/${slug}`,
        repository,
        slug,
        ticket: null,
        statuses,
        blockedBy: [],
        source: { type: "unrecorded", folder },
      });
    }
  }
  return rows;
}

// Builds the viewer's source. Recorded documents use the Logbook command.
// Unrecorded documents are read only inside a folder that is still safe.
export function viewSource(logbook: Logbook, temporaryDirectory: string): ViewSource {
  const temporaryRoot = resolve(temporaryDirectory, "nautilus-bridge");
  return {
    recorded: () => loadRecorded(logbook),
    recordedWithWarnings: (options) => loadRecordedWithWarnings(logbook, options),
    unrecorded: () => loadUnrecorded(temporaryDirectory),
    async readDocument(row, documentKind) {
      if (row.source.type === "recorded") {
        // The list already reports the document as missing, so a read
        // would only fail; show it as missing, like an unrecorded one.
        if (row.statuses[documentKind] === "missing") return { text: null };
        const result = await logbook.document(row.id, documentKind);
        return result.ok
          ? { text: result.value.text, warnings: result.warnings }
          : { text: null, error: result.error, warnings: result.warnings };
      }
      const folder = row.source.folder;
      const unsafe = pathIsWithin(temporaryRoot, folder)
        ? unsafeUnrecordedPath(temporaryRoot, folder)
        : `${folder} is outside the temporary folder`;
      if (unsafe) return { text: null, error: `The unrecorded change is not safe to read: ${unsafe}` };
      try {
        return { text: await readFile(join(folder, `${documentKind}.md`), "utf8") };
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") return { text: null };
        return { text: null, error: errorMessage(error) };
      }
    },
  };
}

export type LoadedRows = { records: ChangeRow[]; errors: string[]; warnings: string[] };

// Errors are shown on one header line, so line breaks in a command's output
// must not break the screen layout.
function errorMessage(error: unknown): string {
  return (error instanceof Error ? error.message : String(error)).replace(/\s+/g, " ").trim();
}

// Loads recorded and unrecorded changes. A source that fails keeps its last
// rows and reports its error, so the other source is still shown.
export async function loadRows(
  source: ViewSource,
  previous: ChangeRow[],
  options?: { syncNow?: true },
): Promise<LoadedRows> {
  const recorded: Promise<RecordedRows> = source.recordedWithWarnings
    ? source.recordedWithWarnings(options)
    : source.recorded().then((records) => ({ records, warnings: [] }));
  const [recordedResult, unrecordedResult] = await Promise.allSettled([recorded, source.unrecorded()]);
  const errors: string[] = [];
  let warnings: string[] = [];
  let recordedRows = previous.filter((record) => record.source.type === "recorded");
  if (recordedResult.status === "fulfilled") {
    warnings = recordedResult.value.warnings;
    if (recordedResult.value.error) errors.push(recordedResult.value.error);
    else recordedRows = recordedResult.value.records;
  } else {
    errors.push(errorMessage(recordedResult.reason));
  }
  let unrecordedRows = previous.filter((record) => record.source.type === "unrecorded");
  if (unrecordedResult.status === "fulfilled") unrecordedRows = unrecordedResult.value;
  else errors.push(errorMessage(unrecordedResult.reason));
  return { records: [...recordedRows, ...unrecordedRows], errors, warnings };
}

export function applyLoad(state: ViewState, loaded: LoadedRows): ViewState {
  return { ...applyRefresh(state, loaded.records), error: loaded.errors.join("; ") || undefined };
}

export type LoadedVolumes = { volumes: LogbookVolume[]; warnings: string[]; error?: string };

export async function loadVolumes(logbook: Logbook, previous: LogbookVolume[]): Promise<LoadedVolumes> {
  const result = await logbook.volumes();
  return result.ok
    ? { volumes: result.value, warnings: result.warnings }
    : { volumes: previous, warnings: result.warnings, error: result.error };
}

export function applySyncRefresh(
  state: ViewState,
  listWarnings: string[],
  loaded: LoadedVolumes,
  extraWarnings: string[] = [],
): ViewState {
  const warnings = [...listWarnings, ...loaded.warnings, ...extraWarnings, ...(loaded.error ? [loaded.error] : [])]
    .map((warning) => errorMessage(warning))
    .filter(Boolean);
  return {
    ...state,
    syncVolumes: loaded.volumes,
    warning: warnings.join("; ") || undefined,
  };
}

export type DocumentLoad = { id: number; selectedId: string; documentKind: DocumentKind };

// Applies a document read only while it is the latest one and the screen
// still shows that change's document of that kind. Reads are not cancelled;
// a result for an earlier selection is dropped. The scroll position stays
// while the same change's text is unchanged.
export function applyDocumentLoad(
  state: ViewState,
  currentLoadId: number,
  request: DocumentLoad,
  result: DocumentResult,
): ViewState {
  if (request.id !== currentLoadId || !showsDocument(state) ||
    state.selectedId !== request.selectedId || state.documentKind !== request.documentKind) return state;
  const unchanged = state.documentFor === request.selectedId && state.documentText === result.text;
  return {
    ...state,
    documentText: result.text,
    documentFor: request.selectedId,
    error: result.error,
    ...(result.warnings === undefined ? {} : { warning: result.warnings.join("; ") || undefined }),
    scroll: unchanged ? state.scroll : 0,
    pan: unchanged ? state.pan : 0,
  };
}

async function readDocument(source: ViewSource, state: ViewState): Promise<DocumentResult> {
  const record = state.records.find((item) => item.id === state.selectedId);
  if (!record) return { text: null };
  return source.readDocument(record, state.documentKind);
}

export type ViewerOptions = {
  logbook: ModuleLocation;
  temporaryDirectory: string;
  logbookApi?: Logbook;
  run?: LogbookRunner;
  startWatcher?: WatcherControllerOptions;
  now?: () => Date;
  readWatcherLog?: (date: Date) => Promise<string | undefined>;
  renderError?: (error: BridgeError) => number;
  readReadiness?: () => ReadinessReport | undefined;
  // Reads the running watcher's failures; by default its state file while the
  // lock names a live watcher.
  readWatcherFailures?: () => WatcherFailures;
  readinessCheck?: ReadinessCheckControllerOptions;
};

export type ParsedViewArguments = {
  noWatch: boolean;
  interval?: number;
  maxAgents?: number;
};

const DEFAULT_VIEW_INTERVAL_SECONDS = 300;
const MINIMUM_VIEW_INTERVAL_SECONDS = 60;
const DEFAULT_VIEW_MAX_AGENTS = 3;
export const VIEW_OPTIONS = ["--no-watch", "--interval", "--max-agents", "--help", "-h"] as const;

export function viewUsage(): string {
  return [
    "Usage: bridge view [--no-watch] [--interval <seconds>] [--max-agents <n>]",
    "",
    "Shows recorded and unrecorded changes in a read-only terminal viewer.",
    "It starts a watcher unless --no-watch is set; press w on the log screen to start or stop it.",
    "",
    "Options:",
    "  --no-watch            Do not start the watcher.",
    `  --interval <seconds>  Time between watcher polls (default: ${DEFAULT_VIEW_INTERVAL_SECONDS}, minimum: ${MINIMUM_VIEW_INTERVAL_SECONDS}).`,
    `  --max-agents <n>      Changes this machine may hold at once (default: ${DEFAULT_VIEW_MAX_AGENTS}, minimum: 1).`,
    "  -h, --help            Show this help.",
  ].join("\n");
}

export function parseViewArguments(args: string[]): ParsedViewArguments | { help: true } | { error: string } {
  let noWatch = false;
  let interval: number | undefined;
  let maxAgents: number | undefined;
  for (let index = 0; index < args.length; index += 1) {
    const argument = args[index];
    if (argument === "--help" || argument === "-h") return { help: true };
    if (argument.startsWith("-") && !VIEW_OPTIONS.includes(argument as typeof VIEW_OPTIONS[number])) {
      return { error: `unknown option: ${argument}` };
    }
    if (argument === "--no-watch") {
      noWatch = true;
      continue;
    }
    if (argument !== "--interval" && argument !== "--max-agents") return { error: `unknown option: ${argument}` };
    const value = args[index + 1];
    index += 1;
    if (argument === "--max-agents") {
      if (value === undefined || !/^\d+$/.test(value) || !Number.isSafeInteger(Number(value)) || Number(value) < 1) {
        return { error: "--max-agents needs a whole number of at least 1" };
      }
      maxAgents = Number(value);
      continue;
    }
    if (value === undefined || !/^\d+$/.test(value) || Number(value) < MINIMUM_VIEW_INTERVAL_SECONDS) {
      return { error: `--interval needs a whole number of seconds of at least ${MINIMUM_VIEW_INTERVAL_SECONDS}` };
    }
    interval = Number(value);
  }
  if (noWatch && interval !== undefined) return { error: "--interval cannot be used with --no-watch" };
  if (noWatch && maxAgents !== undefined) return { error: "--max-agents cannot be used with --no-watch" };
  return { noWatch, ...(interval === undefined ? {} : { interval }), ...(maxAgents === undefined ? {} : { maxAgents }) };
}

// The viewer needs at least one registered Logbook volume. Other warnings and
// errors in the Logbook's content do not stop it. If check cannot run, refresh
// shows the list errors. The warning text comes from `logbook check` and is
// checked against its output (NBR-0036, T01).
export async function startupProblem(
  location: ModuleLocation,
  logbook: Logbook,
): Promise<BridgeError | undefined> {
  if (!location.available) return bridgeError("logbook-unavailable", "The Logbook command was not found.");
  const result = await logbook.check();
  if (!result.ok) return undefined;
  const noVolume = result.value.warnings.some((warning) => warning.startsWith("no volumes are registered"));
  return noVolume
    ? bridgeError("refused", "The Logbook has no volume. Create one with `logbook init <name>`.")
    : undefined;
}

// Draws a frame over the previous one without clearing the screen first,
// so the terminal never shows a blank between frames.
export function frameOutput(lines: string[]): string {
  const body = lines.map((line) => `${line}${ERASE_LINE_END}`).join("\r\n");
  return `${SYNC_UPDATE_ON}${CURSOR_HOME}${body}${ERASE_BELOW}${SYNC_UPDATE_OFF}`;
}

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
  const bridgeStateDirectory = stateDirectory(process.env, homedir());
  const logDirectory = options.startWatcher?.directory ?? bridgeStateDirectory;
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
    color: !Object.hasOwn(process.env, "NO_COLOR"),
    watcher: watcher?.state() ?? { status: "off" },
    failures: readFailures(),
    logLines: [],
    logDate: now().toISOString().slice(0, 10),
    logExists: false,
    logReturn: "list",
    logScroll: 0,
    readiness: readReadiness(),
    readinessScroll: 0,
    readinessReturn: "list",
    readinessCheck: readinessCheck.state(),
  };
  viewState = applyLoad(viewState, loaded);
  viewState = applySyncRefresh(viewState, loaded.warnings, loadedVolumes);

  return new Promise<number>((resolveResult) => {
    let restored = false;
    let finished = false;
    let stopping = false;
    let lastFrame = "";
    let documentLoad = 0;
    let polling = false;
    let forceSyncPending = false;
    let interval: NodeJS.Timeout;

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
      try {
        if (input.isRaw) input.setRawMode(false);
      } catch {
        // Keep cleanup going if the terminal has already closed.
      }
      try {
        output.write(`${CURSOR_SHOW}${ALT_SCREEN_OFF}`);
      } catch {
        // The terminal may be closed while the viewer exits.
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

    const draw = () => {
      // A load that ends after quitting must not draw on the restored terminal.
      if (finished) return;
      viewState = {
        ...viewState,
        watcher: watcher?.state() ?? { status: "off" },
        readinessCheck: readinessCheck.state(),
      };
      const lines = render(viewState);
      const frame = lines.join("\r\n");
      if (frame === lastFrame) return;
      lastFrame = frame;
      output.write(frameOutput(lines));
    };

    const requestStop = async (code: number, error?: unknown): Promise<void> => {
      if (finished || stopping) return;
      stopping = true;
      if (interval) clearInterval(interval);
      commands.abort();
      let pending: Promise<void>;
      let watcherPending: Promise<void> = Promise.resolve();
      let readinessPending: Promise<void> = Promise.resolve();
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
      pending = Promise.all([watcherPending, readinessPending]).then(() => undefined);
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

    const refreshWatcherLog = async (): Promise<void> => {
      if (viewState.screen !== "log") return;
      const date = now();
      const name = date.toISOString().slice(0, 10);
      try {
        const text = await readWatcherLog(date);
        if (viewState.screen === "log") viewState = applyLog(viewState, name, text);
      } catch (error) {
        if (viewState.screen === "log") viewState = applyLog(viewState, name, undefined, errorMessage(error));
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
        viewState = { ...applyLoad(viewState, loaded), failures: readFailures() };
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
        if (viewState.screen === "log") await refreshWatcherLog();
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
            viewState = { ...viewState, logNotice: "The watcher runs elsewhere; the viewer does not stop it." };
          }
          draw();
          if (toggled) void toggled.settled.then(draw).catch((error) => { void requestStop(4, error); });
        } catch (error) {
          void requestStop(4, error);
        }
        return;
      }
      if (result.effect?.type === "load-readiness") {
        viewState = applyReadinessRefresh(viewState, readReadiness());
        draw();
        return;
      }
      if (result.effect?.type === "start-readiness") {
        const completion = readinessCheck.start();
        viewState = { ...viewState, readinessCheck: readinessCheck.state() };
        draw();
        if (completion) void completion.then(() => {
          if (finished) return;
          viewState = { ...viewState, readinessCheck: readinessCheck.state() };
          viewState = applyReadinessRefresh(viewState, readReadiness());
          draw();
        }).catch((error) => { void requestStop(1, error); });
        return;
      }
      draw();
      if (result.effect?.type === "force-sync") {
        forceSyncPending = true;
        void refresh();
      }
      if (result.effect?.type === "load-document") void loadCurrentDocument().catch((error) => { void requestStop(4, error); });
      if (result.effect?.type === "load-log") void refreshWatcherLog().then(draw);
    };

    // The split layout shows the selected change's document, so it is read
    // when the viewer starts or a resize reaches the split layout.
    const syncDocument = () => {
      if (stopping || !showsDocument(viewState) || !viewState.selectedId || viewState.documentFor === viewState.selectedId) return;
      void loadCurrentDocument().catch((error) => { void requestStop(4, error); });
    };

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
      output.write(`${ALT_SCREEN_ON}${CURSOR_HIDE}`);
      watcher?.start();
      draw();
      syncDocument();
      interval = setInterval(() => void refresh(), 2_000);
    } catch (error) {
      void requestStop(4, error);
    }
  });
}
