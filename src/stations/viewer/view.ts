import { execFile } from "node:child_process";
import { readdir, readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { bridgeError } from "../../shared/errors.ts";
import type { BridgeError } from "../../shared/errors.ts";
import { readFrontmatter } from "../../shared/frontmatter.ts";
import type { WatcherState as WatcherFailures } from "../../shared/watcher-files.ts";
import { remoteLocation } from "../../shared/remote.ts";
import type { CheckKind, ReadinessReport, ReadinessRepository, ReadinessStatus } from "../../shared/readiness-file.ts";
import type { ChangeSummary, Logbook, LogbookRunner, LogbookVolume } from "../../shared/logbook.ts";
import { blockingPrerequisites, type BlockingPrerequisite } from "../../shared/prerequisites.ts";
import { pathIsWithin, unsafeUnrecordedPath } from "../../shared/paths.ts";
import { latestReview, REVIEWS_FOLDER, type Review, type Verdict } from "../../shared/review-report.ts";
import type { ModuleLocation } from "../../shared/types.ts";
import { getColorDepth, paint, type Style, type Token, type Tone } from "./ui/palette.ts";
import {
  cardText,
  docCellsText,
  docPillsText,
  fillLine,
  headingText,
  pillText,
  selectedRowText,
  stackedBarText,
  statusBarText,
  stripText,
  wrapItems,
  type Focus,
} from "./ui/style.ts";
import {
  CHECKED_STATUSES,
  checkPassCounts,
  fixHint,
  isChecked,
  kindCounts,
  OTHER_SECTION_TITLE,
  readinessRows,
  STATUS_ORDER,
} from "./readiness-screen.ts";
import { fitText, RESET, sliceColumns, visibleWidth } from "./ui/text.ts";
import { printable, renderMarkdown, type RenderedLine } from "./markdown.ts";
import { syncItems } from "./sync-status.ts";
import type { WatcherControllerOptions, WatcherState } from "./watcher.ts";
import type { DelegationPauseControllerOptions } from "./delegation-pause.ts";
import type { ReadinessCheckControllerOptions, ReadinessCheckState } from "./readiness-check.ts";

export type DocumentKind = "spec" | "plan" | "tasks";
// What the reader shows: one of the change's documents, or the axis files of
// its latest review.
export type ReaderDocument = DocumentKind | "review";
// In the single layout the screen is the list or the reader. In the split
// layout both are shown, and the screen names the focused side: "list" the
// changes list and "reader" the card and document.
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
  // A recorded change's queue flag, target machine, claim, harness type,
  // harness model, and review request.
  queued?: boolean;
  targetMachine?: string | null;
  claimedBy?: string | null;
  harnessType?: string | null;
  harnessModel?: string | null;
  reviewRequest?: boolean;
  // The change's latest review, when it has one.
  review?: ReviewSummary;
  source: RowSource;
};

// The latest review's verdict, commit, and report folder.
export type ReviewSummary = { verdict: Verdict; commit: string; folder: string };

export type DocumentResult = { text: string | null; error?: string; warnings?: string[] };

export type RecordedRows = { records: ChangeRow[]; warnings: string[]; error?: string };

export type ViewSource = {
  recorded(): Promise<ChangeRow[]>;
  recordedWithWarnings?(options?: { syncNow?: true }): Promise<RecordedRows>;
  unrecorded(): Promise<ChangeRow[]>;
  readDocument(row: ChangeRow, documentKind: ReaderDocument): Promise<DocumentResult>;
};

export type ViewerNotice = { time: string; tone: Tone; text: string };

export type ViewState = {
  screen: ViewScreen;
  // Derived from the width on every key, resize, and render.
  layout: ViewLayout;
  records: ChangeRow[];
  showAll: boolean;
  filter: string;
  filterEditing: boolean;
  selectedId: string | null;
  documentKind: ReaderDocument;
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
  delegationPaused: boolean;
  delegationPauseRunning: boolean;
  // The running watcher's failures from its state file, read on each refresh.
  failures?: WatcherFailures;
  logLines: string[];
  viewerNotices?: ViewerNotice[];
  logDay?: "today" | string;
  logChangeId?: string | null;
  logChangeFilter?: string | null;
  logProblemsOnly?: boolean;
  logDate: string;
  logExists: boolean;
  logReturn: "list" | "reader";
  logScroll: number;
  logNotice?: string;
  logError?: string;
  readiness: ReadinessReport | undefined;
  // The selected repository's ID on the readiness screen.
  readinessSelected: string | null;
  // Whether the single layout shows the selected repository's detail.
  readinessDetail: boolean;
  readinessDetailScroll: number;
  readinessReturn: "list" | "reader";
  readinessCheck: ReadinessCheckState;
  error?: string;
};

export type ViewEffect =
  | { type: "quit" }
  | { type: "load-document"; changeId: string; documentKind: ReaderDocument }
  | { type: "load-log"; step?: -1 | 1 }
  | { type: "load-readiness" }
  | { type: "start-readiness" }
  | { type: "toggle-watcher" }
  | { type: "toggle-delegation"; paused: boolean }
  | { type: "force-sync" };

type KeyResult = { state: ViewState; effect?: ViewEffect };
type DisplayLine = { text: string; id?: string; section?: boolean };

const DOCUMENT_KINDS: DocumentKind[] = ["spec", "plan", "tasks"];
const DIM = "\u001b[2m";
const BOLD = "\u001b[1m";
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

function openReadiness(state: ViewState): KeyResult {
  return {
    state: { ...state, screen: "readiness", readinessReturn: state.screen as "list" | "reader", readinessDetail: false, readinessDetailScroll: 0 },
    effect: { type: "load-readiness" },
  };
}

// Moves the selection to the row at index, kept within the rows.
function selectReadinessRow(state: ViewState, index: (current: number, count: number) => number): ViewState {
  const rows = readinessRows(state.readiness);
  if (rows.length === 0) return state;
  const current = Math.max(0, rows.findIndex((row) => row.repository.id === readinessSelectedId(state)));
  const next = Math.max(0, Math.min(rows.length - 1, index(current, rows.length)));
  return { ...state, readinessSelected: rows[next].repository.id, readinessDetailScroll: 0 };
}

function readinessKey(state: ViewState, key: string): KeyResult {
  const lower = key.toLocaleLowerCase();
  const back = lower === "escape" || key === "\u001b" || lower === "q";
  // l switches to the log tab, which returns to the screen that opened
  // the readiness screen.
  if (lower === "l") {
    return { state: { ...state, screen: "log", logReturn: state.readinessReturn }, effect: { type: "load-log" } };
  }
  if (lower === "s") {
    if (state.readinessCheck.status === "checking") return { state };
    return { state: { ...state, readinessCheck: { status: "checking" } }, effect: { type: "start-readiness" } };
  }
  if (readinessDetailOpen(state)) {
    // Esc and q leave the single layout's detail screen first.
    if (back) return { state: { ...state, readinessDetail: false, readinessDetailScroll: 0 } };
    if (lower === "r") return { state: { ...state, screen: state.readinessReturn, readinessDetail: false, readinessDetailScroll: 0 } };
    const scroll = (value: number) => ({
      state: { ...state, readinessDetailScroll: Math.max(0, Math.min(maxReadinessDetailScroll(state), value)) },
    });
    const page = Math.max(1, screenArea(state).height - 1);
    if (lower === "up" || lower === "k") return scroll(state.readinessDetailScroll - 1);
    if (lower === "down" || lower === "j") return scroll(state.readinessDetailScroll + 1);
    if (lower === "pageup" || lower === "pgup") return scroll(state.readinessDetailScroll - page);
    if (lower === "pagedown" || lower === "pgdn") return scroll(state.readinessDetailScroll + page);
    if (key === "g") return scroll(0);
    if (key === "G") return scroll(maxReadinessDetailScroll(state));
    return { state };
  }
  if (back || lower === "r") {
    return { state: { ...state, screen: state.readinessReturn, readinessDetail: false, readinessDetailScroll: 0 } };
  }
  if (lower === "enter" || lower === "return") {
    if (layoutFor(state.width) !== "single" || !readinessSelectedId(state)) return { state };
    return { state: { ...state, readinessSelected: readinessSelectedId(state), readinessDetail: true, readinessDetailScroll: 0 } };
  }
  const page = readinessPageSize(state);
  if (lower === "up" || lower === "k") return { state: selectReadinessRow(state, (current) => current - 1) };
  if (lower === "down" || lower === "j") return { state: selectReadinessRow(state, (current) => current + 1) };
  if (lower === "pageup" || lower === "pgup") return { state: selectReadinessRow(state, (current) => current - page) };
  if (lower === "pagedown" || lower === "pgdn") return { state: selectReadinessRow(state, (current) => current + page) };
  if (key === "g") return { state: selectReadinessRow(state, () => 0) };
  if (key === "G") return { state: selectReadinessRow(state, (_current, count) => count - 1) };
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

// One watcher log line: its time, subject, event label, remaining text, and tone.
export type LogLine = { time: string; subject: string; event: string; rest: string; tone: Tone };

const LOG_LINE = /^\d{4}-\d{2}-\d{2}T(\d{2}:\d{2}:\d{2})(?:\.\d+)?Z\s+(\S+)\s+(\S.*)$/;

type EventPhrase = { pattern: RegExp; event: string; tone: Tone };

const EVENT_PHRASES: EventPhrase[] = [
  { pattern: /^merged\b/i, event: "merged", tone: "success" },
  { pattern: /^draft(?=\s+https?:\/\/\S+)/i, event: "mr draft", tone: "info" },
  { pattern: /^open(?=\s+https?:\/\/\S+)/i, event: "mr open", tone: "info" },
  { pattern: /^closed(?=\s+https?:\/\/\S+)/i, event: "mr closed", tone: "info" },
  { pattern: /^closed\b/i, event: "closed", tone: "neutral" },
  { pattern: /^done\b/i, event: "done", tone: "success" },
  { pattern: /^delegated\b/i, event: "delegated", tone: "info" },
  { pattern: /^not claimed\b/i, event: "not claimed", tone: "warning" },
  { pattern: /^claimed for 24 h\b/i, event: "claimed for 24 h", tone: "warning" },
  { pattern: /^claimed\b/i, event: "claimed", tone: "info" },
  { pattern: /^delegation paused\b/i, event: "delegation paused", tone: "info" },
  { pattern: /^delegation resumed\b/i, event: "delegation resumed", tone: "info" },
  { pattern: /^review started\b/i, event: "review started", tone: "info" },
  { pattern: /^review clean\b/i, event: "review clean", tone: "success" },
  { pattern: /^review findings\b/i, event: "review findings", tone: "warning" },
  { pattern: /^review incomplete\b/i, event: "review incomplete", tone: "warning" },
  { pattern: /^took over the lock\b/i, event: "takeover", tone: "warning" },
  { pattern: /^cleanup skipped\b/i, event: "cleanup skipped", tone: "neutral" },
  { pattern: /^skipped\b/i, event: "skipped", tone: "warning" },
  { pattern: /^kept local\b/i, event: "kept local", tone: "warning" },
  { pattern: /^kept\b/i, event: "kept", tone: "neutral" },
  { pattern: /^cleaned up\b/i, event: "cleaned up", tone: "success" },
  { pattern: /^retrying\b/i, event: "retrying", tone: "warning" },
  { pattern: /^warning\b/i, event: "warning", tone: "warning" },
  { pattern: /^recovered\b/i, event: "recovered", tone: "success" },
  { pattern: /^error\b/i, event: "error", tone: "danger" },
  { pattern: /^stopped on an error\b/i, event: "stopped", tone: "danger" },
  { pattern: /^stopped\b/i, event: "stopped", tone: "neutral" },
  { pattern: /^started\b/i, event: "started", tone: "neutral" },
];

// Splits a watcher log line and maps known text to the watcher's event label.
// An unknown event keeps its first word with a neutral tone. Other line forms
// stay plain text.
export function parseLogLine(line: string): LogLine | null {
  const match = LOG_LINE.exec(line);
  if (!match) return null;
  const text = match[3];
  const phrase = EVENT_PHRASES.find((item) => item.pattern.test(text));
  if (phrase) {
    const consumed = phrase.pattern.exec(text)![0].length;
    return {
      time: match[1],
      subject: match[2],
      event: phrase.event,
      rest: text.slice(consumed).replace(/^[\s:,.]+/, ""),
      tone: phrase.tone,
    };
  }
  const fallback = /^(\S+)(?:\s+(.*))?$/.exec(text);
  if (!fallback) return null;
  const event = fallback[1].replace(/[:,.]+$/, "");
  if (!event) return null;
  return {
    time: match[1],
    subject: match[2],
    event,
    rest: fallback[2] ?? "",
    tone: "neutral",
  };
}

export function eventTone(line: Pick<LogLine, "tone">): Tone {
  return line.tone;
}

export function addViewerNotice(state: ViewState, notice: ViewerNotice): ViewState {
  const viewerNotices = [...(state.viewerNotices ?? []), notice]
    .map((item, index) => ({ item, index, time: Date.parse(item.time) }))
    .sort((left, right) => {
      const leftTime = Number.isFinite(left.time) ? left.time : Number.POSITIVE_INFINITY;
      const rightTime = Number.isFinite(right.time) ? right.time : Number.POSITIVE_INFINITY;
      return leftTime - rightTime || left.index - right.index;
    })
    .slice(-200)
    .map(({ item }) => item);
  return { ...state, viewerNotices };
}

// A log line wrapped to the width. A parsed line shows a dim time, an event
// pill, then the subject and the rest; any other line is plain text.
function logLineRows(line: string, width: number, color: boolean): string[] {
  const parsed = parseLogLine(line);
  if (!parsed) return wrapLine(line, width);
  const prefix = `${parsed.time} [${parsed.event}] `;
  const rows = wrapLine(`${prefix}${parsed.subject}${parsed.rest ? ` ${parsed.rest}` : ""}`, width);
  if (!color || Array.from(rows[0]).length < Array.from(prefix).length) return rows;
  const styled = `${paint(parsed.time, ["subtext"], true)} ${pillText(parsed.event, eventTone(parsed), true)} `;
  return [`${styled}${Array.from(rows[0]).slice(Array.from(prefix).length).join("")}`, ...rows.slice(1)];
}

const LOG_TIMESTAMP = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?Z)(?:\s|$)/;

function logTimestamp(line: string): number {
  const timestamp = LOG_TIMESTAMP.exec(line)?.[1];
  const time = timestamp ? Date.parse(timestamp) : Number.NaN;
  return Number.isFinite(time) ? time : Number.POSITIVE_INFINITY;
}

function logLinesForDisplay(state: ViewState): string[] {
  const lines = state.logLines.map((line, index) => ({ line, index, time: logTimestamp(line) }));
  if ((state.logDay ?? "today") === "today") {
    const notices = (state.viewerNotices ?? []).filter((notice) => notice.time.slice(0, 10) === state.logDate);
    for (const [index, notice] of notices.entries()) {
      const text = notice.tone === "danger" ? `error: ${notice.text}` : notice.text;
      const line = `${notice.time} viewer ${text}`;
      lines.push({ line, index: state.logLines.length + index, time: logTimestamp(line) });
    }
  }
  return lines.sort((left, right) => left.time - right.time || left.index - right.index).map(({ line }) => line);
}

function logContent(state: ViewState, width: number): string[] {
  const filtered = logLinesForDisplay(state).filter((line) => {
    const parsed = parseLogLine(line);
    if (state.logChangeFilter && parsed?.subject !== state.logChangeFilter) return false;
    if (state.logProblemsOnly && (!parsed || !["warning", "danger"].includes(parsed.tone))) return false;
    return true;
  });
  const filtersOn = Boolean(state.logChangeFilter || state.logProblemsOnly);
  if (filtered.length === 0 && filtersOn) return wrapLine(`No lines match the filter for ${state.logDate}.`, width);
  if (!state.logExists && filtered.length === 0) return wrapLine(`No watcher log for ${state.logDate} yet.`, width);
  return filtered.flatMap((line) => logLineRows(line, width, state.color));
}

function logHeaders(state: ViewState): string[] {
  const headers: string[] = [];
  const width = Math.max(1, state.width - 2);
  if (state.logNotice) headers.push(...wrapLine(state.logNotice, width));
  const watcherReason = "reason" in state.watcher ? state.watcher.reason : undefined;
  if (state.watcher.status === "error" || watcherReason) {
    headers.push(...wrapLine(`Watcher stopped on error: ${errorMessage(watcherReason ?? "unknown error")}`, width)
      .map((line) => paint(line, ["danger"], state.color)));
  }
  if (state.logError) {
    headers.push(...wrapLine(`Log read error: ${errorMessage(state.logError)}`, width).map((line) => paint(line, ["danger"], state.color)));
  }
  return headers;
}

// The rows the log shows below its strip and headers.
function logPageSize(state: ViewState): number {
  return Math.max(0, screenArea(state).height - LOG_STRIP_ROWS - logHeaders(state).length);
}

function maxLogScroll(state: ViewState): number {
  const width = Math.max(1, state.width - 2);
  return Math.max(0, logContent(state, width).length - logPageSize(state));
}

function withLogScroll(state: ViewState, next: ViewState): ViewState {
  const wasAtEnd = state.logScroll >= maxLogScroll(state);
  const maxScroll = maxLogScroll(next);
  return { ...next, logScroll: wasAtEnd ? maxScroll : Math.min(state.logScroll, maxScroll) };
}

export function applyLog(state: ViewState, date: string, text: string | undefined, error?: string): ViewState {
  const lines = text === undefined ? [] : printable(text).replace(/\r?\n$/, "").split(/\r?\n/);
  const next = { ...state, logDate: date, logExists: text !== undefined, logLines: lines, logError: error };
  return withLogScroll(state, next);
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
      state: { ...next, screen: "readiness", readinessReturn: next.logReturn, readinessDetail: false, readinessDetailScroll: 0 },
      effect: { type: "load-readiness" },
    };
  }
  if (lower === "q") return { state: next, effect: { type: "quit" } };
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
  if (lower === "down" || lower === "j") return { state: { ...next, logScroll: Math.min(maxLogScroll(next), next.logScroll + 1) } };
  if (lower === "pageup" || lower === "pgup") {
    return { state: { ...next, logScroll: Math.max(0, next.logScroll - Math.max(1, logPageSize(next))) } };
  }
  if (lower === "pagedown" || lower === "pgdn") {
    return { state: { ...next, logScroll: Math.min(maxLogScroll(next), next.logScroll + Math.max(1, logPageSize(next))) } };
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

// The row names to try, longest first: the ID, slug, and ticket, then
// without the ticket. The ID of an unrecorded change already holds its
// repository and slug.
function rowNames(record: ChangeRow): string[] {
  if (isUnrecorded(record)) return [record.id];
  const name = `${record.id} ${record.slug}`;
  return record.ticket ? [`${name} ${record.ticket}`, name] : [name];
}

function isBlocked(record: ChangeRow): boolean {
  return !isUnrecorded(record) && record.blockedBy.length > 0 &&
    !["done", "abandoned"].includes(record.statuses.spec);
}

// The queue and claim state of an open recorded change.
function isOpenRecorded(record: ChangeRow): boolean {
  return !isUnrecorded(record) && !["done", "abandoned"].includes(record.statuses.spec);
}

const VIEWER_HARNESS_TYPES = ["claude", "pi", "copilot"] as const;

// The target machine or claim pill of an open recorded change.
function workflowPill(record: ChangeRow, color: boolean): string | undefined {
  if (!isOpenRecorded(record)) return undefined;
  if (record.claimedBy) return pillText(`@${record.claimedBy}`, "info", color);
  if (!record.queued || !record.targetMachine) return undefined;
  return pillText(`Queued for ${record.targetMachine}`, "info", color);
}

// The harness pill of an open, unclaimed queued change.
function harnessPill(record: ChangeRow, color: boolean): string | undefined {
  if (!isOpenRecorded(record) || record.claimedBy || !record.queued) return undefined;
  const harnessType = record.harnessType;
  if (!harnessType) return pillText("no harness", "warning", color);
  const tone = (VIEWER_HARNESS_TYPES as readonly string[]).includes(harnessType) ? "info" : "neutral";
  const model = record.harnessModel && record.harnessModel !== "none" ? ` · ${record.harnessModel}` : "";
  return pillText(`${harnessType}${model}`, tone, color);
}

function reviewRequestPill(record: ChangeRow, color: boolean): string | undefined {
  if (!isOpenRecorded(record) || record.claimedBy || !record.queued || !record.reviewRequest) return undefined;
  return pillText("review", "info", color);
}

const MERGE_REQUEST_TONES: Record<string, Tone> = { merged: "success", open: "info", draft: "warning", closed: "neutral" };
const VERDICT_TONES: Record<Verdict, Tone> = { clean: "success", findings: "warning", incomplete: "neutral" };

// The latest review's verdict as a pill; none for a change without a review.
function reviewPill(record: ChangeRow, color: boolean): string | undefined {
  return record.review ? pillText(`review ${record.review.verdict}`, VERDICT_TONES[record.review.verdict], color) : undefined;
}

// The merge request status as a pill; none without a merge request status.
function mergeRequestPill(record: ChangeRow, color: boolean): string | undefined {
  const status = isUnrecorded(record) ? undefined : record.mergeRequestStatus;
  if (!status) return undefined;
  return pillText(`mr ${status}`, Object.hasOwn(MERGE_REQUEST_TONES, status) ? MERGE_REQUEST_TONES[status] : "neutral", color);
}

// The pills of a change after its documents: blocked, queued or claimed,
// the merge request status, and the latest review's verdict.
function changePills(record: ChangeRow, color: boolean): string[] {
  return [
    isBlocked(record) ? pillText("blocked", "danger", color) : undefined,
    workflowPill(record, color),
    harnessPill(record, color),
    reviewRequestPill(record, color),
    mergeRequestPill(record, color),
    reviewPill(record, color),
  ].filter((pill): pill is string => pill !== undefined);
}

function workflowLine(record: ChangeRow): string | undefined {
  if (!isOpenRecorded(record)) return undefined;
  if (record.claimedBy) return `Claimed by ${record.claimedBy}`;
  if (record.queued) return record.targetMachine ? `Queued for ${record.targetMachine}` : "Queued";
  return undefined;
}

// The card of one change inside its padding: the ID and slug as its title,
// the document, blocked, queued or claimed, and merge request pills, then
// the facts that are set with dim labels, the Blocked by lines, and the
// queued or claimed line. Every line wraps to the width.
export function cardLines(record: ChangeRow | undefined, width: number, color = false, focus: Focus = "only"): string[] {
  if (!record) return [fitText(headingText("No change selected", focus, color), Math.max(1, width)).trimEnd()];
  const facts: Array<[string, string | null | undefined]> = [
    ["Repository", record.repository],
    ["Volume", isUnrecorded(record) ? null : record.volume],
    ["Ticket", record.ticket],
  ];
  if (!isUnrecorded(record)) {
    facts.push(
      ["Branch", record.branch],
      ["Remote", record.remote],
      ["MR", record.mergeRequest],
      ["Harness", record.harnessType
        ? record.harnessModel && record.harnessModel !== "none"
          ? `${record.harnessType}, model ${record.harnessModel}`
          : record.harnessType
        : null],
    );
  }
  if (record.reviewRequest) facts.push(["Review", "requested"]);
  if (record.review) facts.push(["Review", `${record.review.verdict} at ${record.review.commit.slice(0, 7)}`]);
  const notes = isBlocked(record) ? record.blockedBy.map(({ id, reason }) => `Blocked by ${id} (${reason})`) : [];
  const workflow = workflowLine(record);
  if (workflow) notes.push(workflow);
  return cardText({
    title: isUnrecorded(record) ? record.id : `${record.id} ${record.slug}`,
    pills: [
      ...docPillsText(DOCUMENT_KINDS.map((kind) => [kind, record.statuses[kind]]), color),
      ...changePills(record, color),
    ],
    facts: facts.filter((fact): fact is [string, string] => typeof fact[1] === "string" && fact[1] !== ""),
    notes,
    width,
    focus,
    color,
  });
}

// The document cells for spec, plan, and tasks, in that order.
function documentCells(record: ChangeRow, color: boolean): string {
  return docCellsText(DOCUMENT_KINDS.map((kind) => record.statuses[kind]), color);
}

// The cells and pills of a row.
function rowStatus(record: ChangeRow, color: boolean): string {
  return [documentCells(record, color), ...changePills(record, color)].join(" ");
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

// A failure marker in its tone: needs you in danger, retrying in warning.
function markerText(marker: string, color: boolean): string {
  return paint(marker, [marker.startsWith("needs you") ? "danger" : "warning"], color);
}

// The minimum slug that a cut row keeps, without the "…".
const MIN_SLUG = 8;

// One change as list lines of at most width columns, without the selection
// bar. From 60 columns a row shows the name, cells, pills, and the long
// marker; the marker goes on a line of its own when it does not fit. A name
// that does not fit drops the ticket, then cuts the slug to at least eight
// characters and "…", then leaves the slug out. From 40 to 59 columns a row
// shows the ID, cells, and the short marker.
export function changeRowLines(
  record: ChangeRow,
  failures: WatcherFailures | undefined,
  width: number,
  color: boolean,
  narrow = false,
): string[] {
  if (narrow) {
    const short = failureMarker(record, failures, true);
    return [`${record.id}  ${documentCells(record, color)}${short ? `  ${markerText(short, color)}` : ""}`];
  }
  const status = rowStatus(record, color);
  const marker = failureMarker(record, failures, false);
  const names = rowNames(record);
  const fits = (text: string) => visibleWidth(text) <= width;
  if (marker) {
    for (const name of names) {
      const row = `${name}  ${status}  ${markerText(marker, color)}`;
      if (fits(row)) return [row];
    }
  }
  const markerLines = marker ? [`  ${markerText(fitText(marker, Math.max(1, width - 2)).trimEnd(), color)}`] : [];
  for (const name of names) {
    const row = `${name}  ${status}`;
    if (fits(row)) return [row, ...markerLines];
  }
  if (!isUnrecorded(record)) {
    const room = width - visibleWidth(`${record.id}   ${status}`);
    if (room >= MIN_SLUG + 1) {
      const slug = Array.from(record.slug).slice(0, room - 1).join("");
      return [`${record.id} ${slug}…  ${status}`, ...markerLines];
    }
  }
  return [`${record.id}  ${status}`, ...markerLines];
}

// The section heading of a recorded change's repository, with its volume when
// the Logbook gives one.
function repositoryHeading(record: ChangeRow): string {
  return record.volume ? `${record.repository} · ${record.volume}` : record.repository;
}

// The list's lines below its heading. The row rules follow ruleWidth:
// below 40 columns no rows, from 40 to 59 the ID and cells, and from 60
// all fields. Rows are cut to width; the selection bar comes on top.
function listBody(state: ViewState, rows: ChangeRow[], ruleWidth: number, width: number): DisplayLine[] {
  if (ruleWidth < 40) return [{ text: "Pane too narrow" }];
  const section = (text: string) => ({ text, section: true });
  const body: DisplayLine[] = [];
  let heading = "";
  let unrecorded = false;
  for (const record of rows) {
    if (isUnrecorded(record)) {
      if (!unrecorded) {
        unrecorded = true;
        body.push(section("Unrecorded"));
      }
    } else if (repositoryHeading(record) !== heading) {
      heading = repositoryHeading(record);
      body.push(section(heading));
    }
    const [row, ...rest] = changeRowLines(record, state.failures, width, state.color, ruleWidth < 60);
    body.push({ text: row, id: record.id }, ...rest.map((text) => ({ text })));
  }
  if (body.length === 0) body.push({ text: "No changes match." });
  return body;
}

// The list's lines of the given width: an optional error line, then the
// rows, scrolled so the selected row stays in view. Section headings are
// strips on the darker surface, and the selected row is filled.
function changesContent(state: ViewState, ruleWidth: number, width: number, height: number, error: boolean): string[] {
  const headers = error && state.error ? [fitText(` ${paint(`Error: ${state.error}`, ["danger"], state.color)}`, width)] : [];
  const rowWidth = Math.max(1, width - 3);
  let body = listBody(state, visibleRows(state), ruleWidth, rowWidth);
  const bodyHeight = Math.max(0, height - headers.length);
  const selectedAt = body.findIndex((line) => line.id === state.selectedId);
  if (bodyHeight > 0 && body.length > bodyHeight && selectedAt >= 0) {
    const start = Math.max(0, Math.min(selectedAt - Math.floor(bodyHeight / 2), body.length - bodyHeight));
    body = body.slice(start, start + bodyHeight);
  } else {
    body = body.slice(0, bodyHeight);
  }
  return [...headers, ...body.map((line) => {
    if (line.section) return sectionText(line.text, width, state.color);
    return selectedRowText(fitText(line.text, rowWidth).trimEnd(), width, line.id !== undefined && line.id === state.selectedId, state.color);
  })];
}

// A section heading as a strip on the darker surface.
function sectionText(text: string, width: number, color: boolean): string {
  return fillLine(` ${paint(text, ["subtext", "bold"], color)}`, width, "base", color);
}

function changesTitle(state: ViewState): string {
  const filter = state.filter || state.filterEditing ? ` /${state.filter}${state.filterEditing ? "▌" : ""}` : "";
  return `Changes (${state.showAll ? "all" : "open"}, ${visibleRows(state).length})${filter}`;
}

// The document switcher: the three documents as tabs on a strip, with the
// current one filled in the accent colour, or [spec] plan tasks without
// colour.
function switcherText(documentKind: ReaderDocument, width: number, color: boolean, review = false): string {
  const kinds: ReaderDocument[] = review || documentKind === "review" ? [...DOCUMENT_KINDS, "review"] : DOCUMENT_KINDS;
  const tabs = kinds.map((kind) => {
    if (kind === documentKind) return pillText(kind, "accent", color);
    return color ? paint(` ${kind} `, ["subtext"], true) : kind;
  });
  return fillLine(` ${tabs.join(" ")}`, width, "surface0", color);
}

function selectedRecord(state: ViewState): ChangeRow | undefined {
  return state.records.find((item) => item.id === state.selectedId);
}

const LIST_HELP = "↑↓ j/k move · s sync · Enter open · a all · / filter · r ready · q quit";
const LIST_HELP_COMPACT = "j/k · a q s sync";
const LIST_HELP_MEDIUM = "j/k Enter open a q s sync r ready";
const READER_HELP = "s sync · 1-3 [ ] docs · v review · ↑↓ j/k · ←/→ pan · r ready · m raw · PgUp/Dn · g/G · Esc/q list";
const READER_HELP_COMPACT = "s sync · ←/→ pan · m raw";
const SPLIT_LIST_HELP = "↑↓ j/k · Tab/Enter doc · 1-3 · a all · / filter · r ready · s sync";
const SPLIT_READER_HELP = "↑↓ j/k · ←/→ pan · r ready · m raw · PgUp/Dn · 1-3 · v review · s sync · Shift-Tab/h/Esc/q";

// The watcher pill: on, retrying since a time, stopped on error, off, or
// stopping.
export function watcherPill(watcher: WatcherState, failures?: WatcherFailures): { label: string; tone: Tone } {
  switch (watcher.status) {
    case "on": return failures?.watcher
      ? { label: `retrying since ${clockTime(failures.watcher.since)}`, tone: "warning" }
      : { label: "watcher on", tone: "success" };
    case "off": return { label: "watcher off", tone: "neutral" };
    case "error": return { label: "stopped on error", tone: "danger" };
    case "stopping": return { label: "stopping…", tone: "neutral" };
  }
}

// The status bar: the screen's keys, the action, the watcher pill, and the
// sync pills in the room that is left.
function helpLine(
  base: string,
  watcher: WatcherState,
  width: number,
  action = "l log",
  options: {
    color: boolean;
    volumes?: LogbookVolume[];
    syncing?: boolean;
    failures?: WatcherFailures;
    delegationPaused?: boolean;
  } = { color: true },
): string {
  const keys = width < 40
    ? (base.startsWith("j/k") || base.startsWith("s sync") ? "s sync q" : "↑↓ j/k")
    : base;
  const status = watcherPill(watcher, options.failures);
  return statusBarText({
    keys,
    action,
    watcher: {
      ...status,
      label: `${status.label}${options.delegationPaused ? " · delegation paused" : ""}`,
    },
    sync: (room) => syncItems(options.volumes ?? [], { color: options.color, width: room, syncing: options.syncing }),
    keepAction: watcher.status === "error" && action === "l log",
    width,
    color: options.color,
  });
}

function stateHelpLine(state: ViewState, base: string, action = "l log"): string {
  return helpLine(base, state.watcher, state.width, action, {
    color: state.color,
    volumes: state.syncVolumes,
    syncing: state.syncing,
    failures: state.failures,
    delegationPaused: state.delegationPaused,
  });
}

// The size of a screen's area: the full width, and the rows between the tab
// bar and the status bar, without the warning line.
function screenArea(state: ViewState): { width: number; height: number } {
  const footerRows = state.warning ? 2 : 1;
  return { width: Math.max(0, state.width), height: Math.max(0, Math.max(1, state.height) - footerRows - TAB_ROWS) };
}

export const SPLIT_MIN_WIDTH = 100;
const LEFT_MIN_WIDTH = 44;
// The document keeps this many rows before the card shrinks below its
// content.
const DOCUMENT_MIN_ROWS = 3;
// The tab bar takes the first row of every screen.
export const TAB_ROWS = 1;
// The document switcher is one strip between the card and the document.
const SWITCHER_ROWS = 1;

// The sizes of the changes screen. In the split layout the list takes the
// left column, and the right column holds the card, the switcher, and the
// document. In the single layout left is 0 and the reader is right.
export type SplitSizes = { left: number; right: number; area: number; card: number; document: number };

// Splits the rows between the tab bar and the status bar, without reserved
// rows such as the warning line. The left column is a third of the width and
// at least 44 columns; with split false there is none. The card fits its
// content and shrinks first when the screen is short; the document keeps at
// least three rows.
export function splitSizes(width: number, height: number, cardHeight: number, reservedRows = 0, split = true): SplitSizes {
  const screenWidth = Math.max(0, width);
  const area = Math.max(0, height - TAB_ROWS - 1 - Math.max(0, reservedRows));
  const left = split ? Math.min(screenWidth, Math.max(LEFT_MIN_WIDTH, Math.floor(screenWidth / 3))) : 0;
  const switcher = Math.min(SWITCHER_ROWS, area);
  const card = Math.max(0, Math.min(Math.max(0, cardHeight), area - switcher - DOCUMENT_MIN_ROWS));
  return { left, right: screenWidth - left, area, card, document: area - switcher - card };
}

// The geometry of the changes screen with the card sized to the selected
// change.
function changesGeometry(state: ViewState): { sizes: SplitSizes; card: string[] } {
  const warningRows = state.warning ? 1 : 0;
  const split = layoutFor(state.width) === "split";
  const right = splitSizes(state.width, state.height, 0, warningRows, split).right;
  const focus: Focus = !split ? "only" : state.screen === "reader" ? "focused" : "unfocused";
  const card = cardLines(selectedRecord(state), Math.max(1, right - 2), state.color, focus);
  return { sizes: splitSizes(state.width, state.height, card.length, warningRows, split), card };
}

// Where the document goes: headers stay in place, and the document gets
// width columns and height rows below them.
type DocumentArea = { headers: string[]; width: number; height: number };

function documentArea(state: ViewState, geometry?: { sizes: SplitSizes }): DocumentArea {
  const headers = state.error ? [paint(`Error: ${state.error}`, ["danger"], state.color)] : [];
  const { right, document } = (geometry ?? changesGeometry(state)).sizes;
  return { headers, width: Math.max(0, right - 2), height: Math.max(0, document - headers.length) };
}

function documentContent(state: ViewState, area: DocumentArea): string[] {
  const lines = styledDocumentLines(state, area.width);
  const maxScroll = Math.max(0, lines.length - area.height);
  const start = Math.min(Math.max(0, state.scroll), maxScroll);
  return [...area.headers, ...lines.slice(start, start + area.height)];
}

// A filled area of a screen: its lines, size, tone, and the columns of
// padding on each side. Lines that fill themselves use no padding.
export type SurfaceView = { lines: string[]; width: number; height: number; tone: Token; padding: number };

// A screen's surfaces, side by side in a row or stacked in a column.
export type LayoutView = SurfaceView | { direction: "row" | "column"; width: number; height: number; children: LayoutView[] };

// A screen between the tab bar and the status bar: its surfaces and the
// status bar's text.
export type ScreenView = { body: LayoutView; help: string };

function column(width: number, height: number, children: LayoutView[]): LayoutView {
  return { direction: "column", width, height, children };
}

// The list: its heading, an optional error line, and the rows.
function listSurface(state: ViewState, width: number, height: number, focus: Focus): SurfaceView {
  const heading = fillLine(` ${headingText(changesTitle(state), focus, state.color)}`, width, "surface0", state.color);
  const rows = changesContent(state, state.width, width, Math.max(0, height - 1), true);
  return { lines: [heading, ...rows], width, height, tone: "surface0", padding: 0 };
}

// The reader: the card above the switcher and the document.
function readerColumn(state: ViewState, geometry: { sizes: SplitSizes; card: string[] }): LayoutView {
  const { right, area, card, document } = geometry.sizes;
  return column(right, area, [
    { lines: geometry.card, width: right, height: card, tone: "surface1", padding: 1 },
    { lines: [switcherText(state.documentKind, right, state.color, selectedRecord(state)?.review !== undefined)], width: right, height: Math.min(SWITCHER_ROWS, area), tone: "surface0", padding: 0 },
    { lines: documentContent(state, documentArea(state, geometry)), width: right, height: document, tone: "base", padding: 1 },
  ]);
}

// The list of the single layout over the whole screen.
export function listView(state: ViewState): ScreenView {
  const { width, height } = screenArea(state);
  const base = state.width < 60 ? LIST_HELP_COMPACT : state.width < 100 ? LIST_HELP_MEDIUM : LIST_HELP;
  return { body: listSurface(state, width, height, "only"), help: stateHelpLine(state, base) };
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

// In the split layout the document shows only the selected change's
// document; until it arrives the area stays empty.
export function cachedDocumentLines(state: ViewState, width: number): RenderedLine[] {
  const split = layoutFor(state.width) === "split";
  if (split && !state.selectedId) return [{ text: "No change selected", mode: "wrap" }];
  const documentText = split && state.documentFor !== state.selectedId ? "" : state.documentText;
  const text = documentText ?? (state.documentKind === "review" ? "This change has no review. Run `bridge review` for it." : `${state.documentKind}.md does not exist yet`);
  const key = JSON.stringify([text, width, state.color, state.color ? getColorDepth() : "none", state.raw]);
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
  return lines.map((line) => {
    const text = line.mode === "pan" ? panLine(line.text, offset, width, state.color) : line.text;
    return line.fill ? fillLine(text, width, line.fill, state.color) : text;
  });
}

// The reader of the single layout: the change's card above the switcher and
// its document, over the whole screen.
export function readerView(state: ViewState): ScreenView {
  const base = state.width < 100 ? READER_HELP_COMPACT : READER_HELP;
  return { body: readerColumn(state, changesGeometry(state)), help: stateHelpLine(state, base) };
}

const LOG_HELP = "[ ] day · c change · e problems · w watcher · d delegation";

// The log's strip with the date and the watcher pill takes its first row.
const LOG_STRIP_ROWS = 1;

// The watcher log over the whole screen: a strip with the log's date and
// the watcher pill, then the notice and error lines, then the log scrolled
// to logScroll.
export function logView(state: ViewState): ScreenView {
  const { width, height } = screenArea(state);
  const headers = logHeaders(state);
  const content = logContent(state, Math.max(1, width - 2));
  const contentHeight = logPageSize(state);
  const start = Math.min(state.logScroll, Math.max(0, content.length - contentHeight));
  const pill = watcherPill(state.watcher, state.failures);
  const filters = [state.logChangeFilter, state.logProblemsOnly ? "problems" : undefined].filter(Boolean).join(" · ");
  const title = `Watcher log ${state.logDate}${filters ? ` · ${filters}` : ""}`;
  const strip = stripText(` ${headingText(title, "only", state.color)}`, pillText(pill.label, pill.tone, state.color), width, "surface1", state.color);
  return {
    body: column(width, height, [
      { lines: [strip], width, height: Math.min(LOG_STRIP_ROWS, height), tone: "surface1", padding: 0 },
      { lines: [...headers, ...content.slice(start, start + contentHeight)], width, height: Math.max(0, height - LOG_STRIP_ROWS), tone: "surface0", padding: 1 },
    ]),
    help: stateHelpLine(state, LOG_HELP, "Esc/l back"),
  };
}

export function readinessAge(checkedAt: string, now = new Date()): string {
  const elapsed = Math.max(0, now.getTime() - Date.parse(checkedAt));
  if (elapsed < 60_000) return "<1m";
  if (elapsed < 3_600_000) return `${Math.floor(elapsed / 60_000)}m`;
  if (elapsed < 86_400_000) return `${Math.floor(elapsed / 3_600_000)}h`;
  return `${Math.floor(elapsed / 86_400_000)}d`;
}

const STATUS_TONE: Record<ReadinessStatus, Tone> = {
  ready: "success",
  "partly ready": "warning",
  "not ready": "danger",
  "check failed": "danger",
  "not checked": "neutral",
};

const STATUS_ICON: Record<ReadinessStatus, { icon: string; styles: Style[] }> = {
  ready: { icon: "●", styles: ["success"] },
  "partly ready": { icon: "◐", styles: ["warning"] },
  "not ready": { icon: "○", styles: ["danger"] },
  "check failed": { icon: "⚠", styles: ["danger"] },
  "not checked": { icon: "–", styles: ["subtext"] },
};

const TOTAL_KEY: Record<ReadinessStatus, keyof ReadinessReport["totals"]> = {
  ready: "ready",
  "partly ready": "partly_ready",
  "not ready": "not_ready",
  "check failed": "check_failed",
  "not checked": "not_checked",
};

// The list keeps this many content rows before the overview drops its
// per-check lines.
const READINESS_LIST_MIN_CONTENT = 8;

function readinessStatusLines(state: ViewState, width: number): string[] {
  const checking = state.readinessCheck.status === "checking";
  const lines = checking
    ? [state.readiness ? "Checking agent readiness… showing the last result." : "Checking agent readiness…"]
    : state.readinessCheck.status === "error" ? [`Readiness check failed: ${state.readinessCheck.reason}`] : [];
  return lines.flatMap((line) => wrapLine(line, width));
}

// The overview: the running or failed check, a badge per status, the
// report's age, a stacked bar of the checked statuses, and how many checked
// repositories pass each check. Without perCheck the last part is left out.
function readinessOverviewLines(state: ViewState, width: number, perCheck: boolean): string[] {
  const report = state.readiness;
  const status = readinessStatusLines(state, width);
  if (!report) {
    if (state.readinessCheck.status === "checking") return status;
    return [
      ...wrapLine("No readiness result is stored.", width),
      ...status,
      ...wrapLine("Press s to start a check.", width),
    ];
  }
  const badges = STATUS_ORDER.map((value) => pillText(`${value} ${report.totals[TOTAL_KEY[value]]}`, STATUS_TONE[value], state.color));
  const checked = CHECKED_STATUSES.map((value) => ({ count: report.totals[TOTAL_KEY[value]], tone: STATUS_TONE[value] }));
  const lines = [
    ...status,
    ...wrapItems("", badges, width, " "),
    ...wrapLine(`checked ${readinessAge(report.checked_at)} ago · ${report.checked_at}`, width),
  ];
  if (checked.some(({ count }) => count > 0)) lines.push(stackedBarText(checked, width, state.color));
  if (perCheck) {
    const counts = checkPassCounts(report);
    for (const [kind, prefix] of [["required", "Required: "], ["recommended", "Recommended: "]] as const) {
      const items = counts.filter((count) => count.kind === kind).map((count) => `${count.label} ${count.passed}/${count.total}`);
      if (items.length > 0) lines.push(...wrapItems(prefix, items, width));
    }
  }
  return lines;
}

// The selected repository ID: the stored one while the report has it,
// otherwise the first row.
export function readinessSelectedId(state: Pick<ViewState, "readiness" | "readinessSelected">): string | null {
  const rows = readinessRows(state.readiness);
  return rows.some((row) => row.repository.id === state.readinessSelected)
    ? state.readinessSelected
    : rows[0]?.repository.id ?? null;
}

function selectedRepository(state: ViewState): ReadinessRepository | undefined {
  const id = readinessSelectedId(state);
  return state.readiness?.repositories.find((repository) => repository.id === id);
}

function styled(text: string, styles: Style[], color: boolean): string {
  return paint(text, styles, color);
}

function checkMark(passed: boolean, kind: CheckKind, color: boolean): string {
  if (passed) return styled("●", ["success"], color);
  return styled("○", kind === "required" ? ["danger"] : ["subtext"], color);
}

// One list row: the status icon, the ID shortened to fit, and for a
// checked repository the required marks, a gap, and the recommended marks.
function readinessRowText(repository: ReadinessRepository, width: number, color: boolean): string {
  const { icon, styles } = STATUS_ICON[repository.status];
  const marks = isChecked(repository)
    ? `${repository.checks.filter((check) => check.kind === "required").map((check) => checkMark(check.passed, check.kind, color)).join("")} ${
      repository.checks.filter((check) => check.kind === "recommended").map((check) => checkMark(check.passed, check.kind, color)).join("")}`
    : "";
  const marksWidth = marks ? visibleWidth(marks) + 1 : 0;
  const idWidth = Math.max(1, width - 2 - marksWidth);
  const id = marks ? fitText(repository.id, idWidth) : fitText(repository.id, idWidth).trimEnd();
  return `${styled(icon, styles, color)} ${id}${marks ? ` ${marks}` : ""}`;
}

// The list's lines of the given width: a strip per section and one row per
// repository, scrolled so the selected row stays in view.
function readinessListLines(state: ViewState, width: number, height: number): string[] {
  const rows = readinessRows(state.readiness);
  if (rows.length === 0) return [];
  const selected = readinessSelectedId(state);
  // The row keeps the width it had before the readiness screen lost its
  // borders, so its text is the same.
  const rowWidth = Math.max(0, width - 4);
  const body: DisplayLine[] = [];
  let current: string | undefined;
  for (const row of rows) {
    if (row.section !== current) {
      if (current !== undefined) body.push({ text: "" });
      body.push({ text: row.section === "checked" ? "Checked" : OTHER_SECTION_TITLE, section: true });
      current = row.section;
    }
    body.push({ text: readinessRowText(row.repository, rowWidth, state.color), id: row.repository.id });
  }
  const selectedAt = body.findIndex((line) => line.id === selected);
  const start = height > 0 && body.length > height && selectedAt >= 0
    ? Math.max(0, Math.min(selectedAt - Math.floor(height / 2), body.length - height))
    : 0;
  return body.slice(start, start + Math.max(0, height)).map((line) => {
    if (line.section) return sectionText(line.text, width, state.color);
    return line.id === undefined ? line.text : selectedRowText(line.text, width, line.id === selected, state.color);
  });
}

// The selected repository's detail: its badge, and its checks with a fix
// hint under each failed one, or the reason it was not checked.
export function readinessDetailLines(repository: ReadinessRepository | undefined, width: number, color: boolean): string[] {
  if (!repository) return [];
  const lines = [pillText(repository.status, STATUS_TONE[repository.status], color)];
  if (!isChecked(repository)) {
    lines.push("", ...wrapLine(oneLine(repository.reason ?? "The report gives no reason."), width));
    return lines;
  }
  const counts = kindCounts(repository);
  lines.push(...wrapItems("", [
    `Required ${counts.required.passed}/${counts.required.total}`,
    `Recommended ${counts.recommended.passed}/${counts.recommended.total}`,
  ], width));
  for (const [kind, heading] of [["required", "Required"], ["recommended", "Recommended"]] as const) {
    lines.push("", styled(heading, ["bold"], color));
    for (const check of repository.checks.filter((item) => item.kind === kind)) {
      const mark = check.passed ? styled("✓", ["success"], color) : styled("✗", ["danger"], color);
      lines.push(...wrapItems(`${mark} `, [check.name], width));
      const hint = check.passed ? undefined : fixHint(check.name);
      if (hint) lines.push(...wrapLine(hint, Math.max(1, width - 4)).map((line) => styled(`    ${line}`, ["subtext"], color)));
    }
  }
  return lines;
}

// The readiness screen: the overview above the list, with the detail beside
// the list from 100 columns; or, below 100 columns, the detail alone once
// Enter opened it. An area that is not shown has no size.
export type ReadinessView = ScreenView & {
  detailOpen: boolean;
  overview: SurfaceView;
  list: SurfaceView;
  detail: SurfaceView;
};

const READINESS_LIST_HELP = "↑↓ j/k select · s check · l log";
const READINESS_LIST_HELP_SINGLE = "↑↓ j/k select · Enter detail · s check · l log";
const READINESS_DETAIL_HELP = "↑↓ j/k scroll";

// Whether the single layout's full detail screen is open.
function readinessDetailOpen(state: ViewState): boolean {
  return state.readinessDetail && layoutFor(state.width) === "single";
}

function maxReadinessDetailScroll(state: ViewState): number {
  const { width, height } = screenArea(state);
  return Math.max(0, readinessDetailLines(selectedRepository(state), Math.max(1, width - 2), state.color).length - Math.max(0, height - 1));
}

const NO_SURFACE: SurfaceView = { lines: [], width: 0, height: 0, tone: "base", padding: 0 };

export function readinessView(state: ViewState): ReadinessView {
  const { width, height: area } = screenArea(state);
  const inner = Math.max(1, width - 2);
  const repository = selectedRepository(state);
  const checking = state.readinessCheck.status === "checking" ? "checking… · " : "";
  if (readinessDetailOpen(state)) {
    const lines = readinessDetailLines(repository, inner, state.color);
    const contentHeight = Math.max(0, area - 1);
    const start = Math.min(state.readinessDetailScroll, Math.max(0, lines.length - contentHeight));
    const heading = headingText(repository?.id ?? "Repository", "only", state.color);
    const detail: SurfaceView = { lines: [heading, ...lines.slice(start, start + contentHeight)], width, height: area, tone: "base", padding: 1 };
    return {
      detailOpen: true,
      overview: NO_SURFACE,
      list: NO_SURFACE,
      detail,
      body: detail,
      help: stateHelpLine(state, `${checking}${READINESS_DETAIL_HELP}`, "Esc/q list"),
    };
  }
  const split = layoutFor(state.width) === "split";
  let overviewLines = readinessOverviewLines(state, inner, true);
  if (area - (overviewLines.length + 1) < READINESS_LIST_MIN_CONTENT + 1) overviewLines = readinessOverviewLines(state, inner, false);
  const overviewHeight = Math.min(area, overviewLines.length + 1);
  const rest = Math.max(0, area - overviewHeight);
  const left = split ? splitSizes(state.width, state.height, 0).left : width;
  const rows = readinessRows(state.readiness);
  const overview: SurfaceView = {
    lines: [headingText("Agent readiness", "only", state.color), ...overviewLines],
    width,
    height: overviewHeight,
    tone: "surface1",
    padding: 1,
  };
  const listHeading = fillLine(` ${headingText(`Repositories (${rows.length})`, split ? "focused" : "only", state.color)}`, left, "surface0", state.color);
  const list: SurfaceView = {
    lines: [listHeading, ...readinessListLines(state, left, Math.max(0, rest - 1))],
    width: left,
    height: rest,
    tone: "surface0",
    padding: 0,
  };
  const detail: SurfaceView = split
    ? {
      lines: [
        headingText(repository?.id ?? "Repository", "unfocused", state.color),
        ...readinessDetailLines(repository, Math.max(1, width - left - 2), state.color),
      ],
      width: width - left,
      height: rest,
      tone: "base",
      padding: 1,
    }
    : NO_SURFACE;
  return {
    detailOpen: false,
    overview,
    list,
    detail,
    body: column(width, area, [
      overview,
      { direction: "row", width, height: rest, children: split ? [list, detail] : [list] },
    ]),
    help: stateHelpLine(state, `${checking}${split ? READINESS_LIST_HELP : READINESS_LIST_HELP_SINGLE}`, "r/Esc back"),
  };
}

// The rows the list shows at once below its heading, for PgUp and PgDn.
function readinessPageSize(state: ViewState): number {
  return Math.max(1, readinessView(state).list.height - 1);
}

// Keeps the selected repository ID across reports, or selects the first
// row when the report no longer has it.
export function applyReadinessRefresh(state: ViewState, readiness: ReadinessReport | undefined): ViewState {
  const next = { ...state, readiness };
  const readinessSelected = readinessSelectedId(next);
  const moved = readinessSelected !== state.readinessSelected;
  const withSelection = { ...next, readinessSelected, readinessDetailScroll: moved ? 0 : state.readinessDetailScroll };
  return { ...withSelection, readinessDetailScroll: Math.min(withSelection.readinessDetailScroll, maxReadinessDetailScroll(withSelection)) };
}

// The split layout: the list on the left, and the card, the switcher, and
// the document on the right. The focused side's heading is in the accent
// colour.
export function splitView(state: ViewState): ScreenView & { sizes: SplitSizes } {
  const geometry = changesGeometry(state);
  const { sizes } = geometry;
  return {
    sizes,
    body: {
      direction: "row",
      width: state.width,
      height: sizes.area,
      children: [
        listSurface(state, sizes.left, sizes.area, state.screen === "list" ? "focused" : "unfocused"),
        readerColumn(state, geometry),
      ],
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
export function commandRunner(signal?: AbortSignal): LogbookRunner {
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
    targetMachine: item.targetMachine,
    claimedBy: item.claimedBy,
    harnessType: item.harnessType,
    ...(item.harnessModel && item.harnessModel !== "none" ? { harnessModel: item.harnessModel } : {}),
    ...(item.reviewRequest ? { reviewRequest: true } : {}),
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
    // Review reports share the temporary folder; they are no change.
    if (repository === REVIEWS_FOLDER) continue;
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
  const reviewed = (rows: ChangeRow[]) => withReviews(temporaryDirectory, rows);
  return {
    recorded: async () => reviewed(await loadRecorded(logbook)),
    recordedWithWarnings: async (options) => {
      const result = await loadRecordedWithWarnings(logbook, options);
      return { ...result, records: reviewed(result.records) };
    },
    unrecorded: async () => reviewed(await loadUnrecorded(temporaryDirectory)),
    async readDocument(row, documentKind) {
      if (documentKind === "review") return readReviewDocument(temporaryDirectory, row);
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

// The key of a change's reviews: its ID, or the slug of an unrecorded change.
function reviewKey(row: ChangeRow): string {
  return row.source.type === "unrecorded" ? row.slug : row.id;
}

function summary(review: Review): ReviewSummary {
  return { verdict: review.verdict, commit: review.record.commit, folder: review.folder };
}

// Adds each change's latest review from the temporary folder.
export function withReviews(temporaryDirectory: string, rows: ChangeRow[]): ChangeRow[] {
  return rows.map((row) => {
    const review = latestReview(temporaryDirectory, row.repository, reviewKey(row));
    if (review) return { ...row, review: summary(review) };
    if (!row.review) return row;
    const { review: _removed, ...rest } = row;
    return rest;
  });
}

const AXIS_STATE_TEXT = { missing: "missing", unreadable: "unreadable" } as const;

function withoutFrontmatter(text: string): string {
  const lines = text.split(/\r?\n/);
  if (lines[0]?.trim() !== "---") return text;
  const end = lines.findIndex((line, index) => index > 0 && line.trim() === "---");
  return end < 0 ? text : lines.slice(end + 1).join("\n");
}

// The axis files of the change's latest review as one document: the verdict,
// then each axis under its own heading.
export async function readReviewDocument(temporaryDirectory: string, row: ChangeRow): Promise<DocumentResult> {
  const review = latestReview(temporaryDirectory, row.repository, reviewKey(row));
  if (!review) return { text: null };
  const record = review.record;
  const parts = [
    `# Review: ${review.verdict}`,
    "",
    `Commit \`${record.commit}\` against merge base \`${record.merge_base}\` with \`${record.base}\`, started ${record.started_at}.`,
    ...(record.uncommitted_changes ? ["", "The worktree had uncommitted changes that this review does not cover."] : []),
    "",
    `Report folder: \`${review.folder}\``,
  ];
  for (const axis of review.axes) {
    const title = `${axis.axis.charAt(0).toUpperCase()}${axis.axis.slice(1)}`;
    if (axis.state !== "read") {
      parts.push("", `# ${title}: ${AXIS_STATE_TEXT[axis.state]}`, "", `The axis file \`${axis.path}\` is ${AXIS_STATE_TEXT[axis.state]}.`);
      continue;
    }
    let text: string;
    try {
      text = await readFile(axis.path, "utf8");
    } catch (error) {
      parts.push("", `# ${title}: unreadable`, "", errorMessage(error));
      continue;
    }
    const body = withoutFrontmatter(text).trim().replace(/^## /gm, "### ");
    parts.push("", `# ${title}: ${axis.report.verdict}`, "", body);
  }
  return { text: `${parts.join("\n")}\n` };
}

export type LoadedRows = { records: ChangeRow[]; errors: string[]; warnings: string[] };

// Errors are shown on one header line, so line breaks in a command's output
// must not break the screen layout.
export function errorMessage(error: unknown): string {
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

export type DocumentLoad = { id: number; selectedId: string; documentKind: ReaderDocument };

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

export async function readDocument(source: ViewSource, state: ViewState): Promise<DocumentResult> {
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
  readDelegationPaused?: () => boolean;
  delegationPause?: DelegationPauseControllerOptions;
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
