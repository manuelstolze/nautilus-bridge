import type { WatcherState as WatcherFailures } from "../../shared/watcher-files.ts";
import type { LogbookVolume } from "../../shared/logbook.ts";
import { getColorDepth, paint, type Token, type Tone } from "./ui/palette.ts";
import { fillLine, headingText, statusBarText, type Focus } from "./ui/style.ts";
import { RESET, sliceColumns, visibleWidth } from "./ui/text.ts";
import { printable, renderMarkdown, type RenderedLine } from "./markdown.ts";
import { syncItems } from "./sync-status.ts";
import type { WatcherState } from "./watcher.ts";
import {
  type ViewLayout,
  type ViewState,
  RENDERED_DOCUMENT_CACHE,
  MAX_DOCUMENT_CACHE,
  selectedRecord,
} from "./view-state.ts";
import { DIM, BOLD, wrapLine, clockTime, errorMessage } from "./view-text.ts";
import { cardLines, changesContent, changesTitle, switcherText } from "./view-list.ts";

// The screens' geometry, documents, surfaces, and status bar.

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
  return (
    state.screen !== "log" &&
    state.screen !== "settings" &&
    (layoutFor(state.width) === "split" || state.screen === "reader")
  );
}

const LIST_HELP = "↑↓ j/k move · s sync · Enter open · a all · / filter · q quit";

const LIST_HELP_COMPACT = "j/k · a q s sync";

const LIST_HELP_MEDIUM = "j/k Enter open a q s sync";

const READER_HELP = "s sync · 1-3 [ ] docs · v review · ↑↓ j/k · ←/→ pan · m raw · PgUp/Dn · g/G · Esc/q list";

const READER_HELP_COMPACT = "s sync · ←/→ pan · m raw";

const SPLIT_LIST_HELP = "↑↓ j/k · Tab/Enter doc · 1-3 · a all · / filter · s sync";

const SPLIT_READER_HELP = "↑↓ j/k · ←/→ pan · m raw · PgUp/Dn · 1-3 · v review · s sync · Shift-Tab/h/Esc/q";

export const SETTINGS_HELP = "↑↓ j/k · Enter edit · r reset";

export const SETTINGS_NUMBER_HELP = "0-9 type · Backspace delete · Enter confirm";

export const SETTINGS_CHOICE_HELP = "↑↓ j/k · Enter confirm";

// The watcher pill: on, retrying since a time, stopped on error, off, or
// stopping.
export function watcherPill(watcher: WatcherState, failures?: WatcherFailures): { label: string; tone: Tone } {
  switch (watcher.status) {
    case "on":
      return failures?.watcher
        ? { label: `retrying since ${clockTime(failures.watcher.since)}`, tone: "warning" }
        : { label: "watcher on", tone: "success" };
    case "off":
      return { label: "watcher off", tone: "neutral" };
    case "error":
      return { label: "stopped on error", tone: "danger" };
    case "stopping":
      return { label: "stopping…", tone: "neutral" };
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
    volumes?: LogbookVolume[] | undefined;
    syncing?: boolean | undefined;
    failures?: WatcherFailures | undefined;
    delegationPaused?: boolean;
  } = { color: true },
): string {
  const keys = width < 40 ? (base.startsWith("j/k") || base.startsWith("s sync") ? "s sync q" : "↑↓ j/k") : base;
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

export function stateHelpLine(state: ViewState, base: string, action = "l log"): string {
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
export function screenArea(state: ViewState): { width: number; height: number } {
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
export function splitSizes(
  width: number,
  height: number,
  cardHeight: number,
  reservedRows = 0,
  split = true,
): SplitSizes {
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

export function documentArea(state: ViewState, geometry?: { sizes: SplitSizes }): DocumentArea {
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
export type LayoutView =
  SurfaceView | { direction: "row" | "column"; width: number; height: number; children: LayoutView[] };

// A screen between the tab bar and the status bar: its surfaces and the
// status bar's text.
export type ScreenView = { body: LayoutView; help: string };

export function column(width: number, height: number, children: LayoutView[]): LayoutView {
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
    {
      lines: [switcherText(state.documentKind, right, state.color, selectedRecord(state)?.review !== undefined)],
      width: right,
      height: Math.min(SWITCHER_ROWS, area),
      tone: "surface0",
      padding: 0,
    },
    {
      lines: documentContent(state, documentArea(state, geometry)),
      width: right,
      height: document,
      tone: "base",
      padding: 1,
    },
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
    else if (inFrontmatter)
      result.push(...wrapped.map((part) => ({ text: `${DIM}${part}${RESET}`, mode: "wrap" as const })));
    else if (/^#{1,6}\s/.test(line))
      result.push(...wrapped.map((part) => ({ text: `${BOLD}${part}${RESET}`, mode: "wrap" as const })));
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
  const text =
    documentText ??
    (state.documentKind === "review"
      ? "This change has no review. Run `bridge review` for it."
      : `${state.documentKind}.md does not exist yet`);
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

export function maxDocumentPan(state: ViewState, width: number): number {
  if (state.raw) return 0;
  const widest = Math.max(
    0,
    ...cachedDocumentLines(state, width)
      .filter((line) => line.mode === "pan")
      .map((line) => visibleWidth(line.text)),
  );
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

export function styledDocumentLines(state: ViewState, width: number): string[] {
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
// split layout, then the log, then the settings.
export function screenTab(state: Pick<ViewState, "screen">): number {
  if (state.screen === "settings") return 2;
  return state.screen === "log" ? 1 : 0;
}

// The warning line's message, if there is a warning.
export function warningMessage(state: Pick<ViewState, "warning">): string | undefined {
  return state.warning ? printable(errorMessage(state.warning)) : undefined;
}

export type TerminalKey = { name?: string | undefined; ctrl?: boolean; shift?: boolean };

export function terminalKey(text: string | undefined, key: TerminalKey): string {
  if (key.ctrl && key.name === "c") return "ctrl-c";
  if (key.name === "tab") return key.shift ? "shift-tab" : "tab";
  if (key.name === "left" || key.name === "right") return key.name;
  switch (key.name ?? "") {
    case "up":
    case "down":
    case "pageup":
    case "pagedown":
    case "escape":
    case "return":
    case "backspace":
      return key.name === "return" ? "enter" : (key.name ?? "");
    default:
      return text || key.name || "";
  }
}
