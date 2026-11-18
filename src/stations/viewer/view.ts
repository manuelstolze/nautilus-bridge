import { execFile } from "node:child_process";
import { readdir, readFile } from "node:fs/promises";
import { emitKeypressEvents } from "node:readline";
import { join, resolve } from "node:path";
import { readFrontmatter } from "../../shared/frontmatter.ts";
import { createLogbook, npmTransport, type ChangeSummary, type Logbook, type LogbookRunner } from "../../shared/logbook.ts";
import { blockingPrerequisites, type BlockingPrerequisite } from "../../shared/prerequisites.ts";
import { pathIsWithin, unsafeUnrecordedPath } from "../../shared/paths.ts";
import type { ModuleLocation } from "../../shared/types.ts";
import { fitText, SPLIT_MIN_WIDTH, visibleWidth } from "./panels.ts";

export type DocumentKind = "spec" | "plan" | "tasks";
// In the single layout the screen is the list or the reader. In the split
// layout both are shown, and the screen names the focused panel: "list" the
// changes panel and "reader" the document panel.
export type ViewScreen = "list" | "reader";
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
  // A recorded change's merge request status, merge request link, branch,
  // and remote from `logbook list`. Unrecorded changes have none.
  mergeRequestStatus?: string | null;
  mergeRequest?: string | null;
  branch?: string | null;
  remote?: string | null;
  blockedBy: BlockingPrerequisite[];
  source: RowSource;
};

export type DocumentResult = { text: string | null; error?: string };

export type ViewSource = {
  recorded(): Promise<ChangeRow[]>;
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
  width: number;
  height: number;
  color: boolean;
  error?: string;
};

export type ViewEffect =
  | { type: "quit" }
  | { type: "load-document"; changeId: string; documentKind: DocumentKind };

type KeyResult = { state: ViewState; effect?: ViewEffect };
type DisplayLine = { text: string; id?: string };

const DOCUMENT_KINDS: DocumentKind[] = ["spec", "plan", "tasks"];
const ALT_SCREEN_ON = "\u001b[?1049h";
const ALT_SCREEN_OFF = "\u001b[?1049l";
const CURSOR_HIDE = "\u001b[?25l";
const CURSOR_SHOW = "\u001b[?25h";
const RESET = "\u001b[0m";

export function visibleRows(state: Pick<ViewState, "records" | "showAll" | "filter">): ChangeRow[] {
  const filter = state.filter.toLocaleLowerCase();
  return state.records
    .filter((record) => state.showAll || !["done", "abandoned"].includes(record.statuses.spec))
    .filter((record) => {
      if (!filter) return true;
      return [record.id, record.slug, record.repository, record.ticket ?? ""].some((value) =>
        value.toLocaleLowerCase().includes(filter),
      );
    })
    .sort((left, right) =>
      Number(isUnrecorded(left)) - Number(isUnrecorded(right)) ||
      left.repository.localeCompare(right.repository) ||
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

function readerHeader(state: ViewState): string[] {
  const record = state.records.find((item) => item.id === state.selectedId);
  const name = record && (isUnrecorded(record) ? record.id : `${record.repository}/${record.id}-${record.slug}`);
  const title = name
    ? `${name} · ${state.documentKind}.md`
    : `${state.selectedId ?? "Logbook"} · ${state.documentKind}.md`;
  const headers = [title];
  if (record && isBlocked(record)) {
    const blockedBy = `Blocked by ${record.blockedBy.map(({ id, reason }) => `${id} (${reason})`).join(", ")}`;
    headers.push(...wrapLine(blockedBy, state.width));
  }
  if (state.error) headers.push(`Error: ${state.error}`);
  return headers;
}

function maxReaderScroll(state: ViewState): number {
  const headerCount = readerHeader(state).length;
  const contentHeight = Math.max(0, Math.max(1, state.height) - headerCount - 1);
  return Math.max(0, styledDocumentLines(state).length - contentHeight);
}

// Clears the previous document, so it never shows under the new title.
function openDocument(state: ViewState, documentKind: DocumentKind): ViewState {
  return { ...state, documentKind, documentText: "", error: undefined, scroll: 0 };
}

export function layoutFor(width: number): ViewLayout {
  return width >= SPLIT_MIN_WIDTH ? "split" : "single";
}

export function withLayout(state: ViewState): ViewState {
  const layout = layoutFor(state.width);
  return state.layout === layout ? state : { ...state, layout };
}

// Whether the screen shows a document: always in the split layout, and in
// the reader of the single layout.
export function showsDocument(state: ViewState): boolean {
  return layoutFor(state.width) === "split" || state.screen === "reader";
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
  if (key === "/") return { state: { ...state, filterEditing: true } };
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

function readerKey(state: ViewState, key: string): KeyResult {
  const lower = key.toLocaleLowerCase();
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
    return { state: { ...state, scroll: Math.max(0, state.scroll - Math.max(1, state.height - 2)) } };
  }
  if (lower === "pagedown" || lower === "pgdn") {
    return {
      state: { ...state, scroll: Math.min(maxReaderScroll(state), state.scroll + Math.max(1, state.height - 2)) },
    };
  }
  if (key === "g") return { state: { ...state, scroll: 0 } };
  if (key === "G") return { state: { ...state, scroll: maxReaderScroll(state) } };
  return { state };
}

export function applyRefresh(state: ViewState, records: ChangeRow[], documentText?: string | null): ViewState {
  const next = keepVisibleSelection(state, { ...state, records });
  const textChanged = documentText !== undefined && documentText !== state.documentText;
  return {
    ...next,
    documentText: documentText === undefined ? state.documentText : documentText,
    scroll: textChanged ? 0 : state.scroll,
  };
}

// Cuts or pads a line to the width; style sequences take no width.
const fitLine = fitText;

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

// The facts about one change, one per line, without the ones that are not
// set. Every line wraps to the width.
export function detailLines(record: ChangeRow | undefined, width: number): string[] {
  if (!record) return ["No change selected"];
  const facts: Array<[string, string | null | undefined]> = [
    ["Change", record.id],
    ["Slug", record.slug],
    ["Repository", record.repository],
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

function statusText(record: ChangeRow, color: boolean): string {
  const markers = markersText(record, color);
  if (isUnrecorded(record)) return markers;
  const blocked = isBlocked(record) ? "  blocked" : "";
  return `${markers}${blocked}  mr=${record.mergeRequestStatus ?? "-"}`;
}

function fullRow(record: ChangeRow, color: boolean): string {
  return `${rowName(record)}  ${statusText(record, color)}`;
}

function shortRow(record: ChangeRow, color: boolean): string {
  return `${record.id}  ${markersText(record, color)}`;
}

// The row rules follow the width the rows get: below 40 columns no rows,
// from 40 to 59 the ID and markers, and from 60 all fields.
function listLines(state: ViewState, rows: ChangeRow[], width = state.width): { headers: string[]; body: DisplayLine[] } {
  const count = rows.length;
  const headers = [
    `Logbook · ${count} ${count === 1 ? "change" : "changes"} · ${state.showAll ? "All changes" : "Open changes only"}`,
  ];
  if (state.filter || state.filterEditing) headers.push(`Filter: ${state.filter}${state.filterEditing ? "▌" : ""}`);
  if (state.error) headers.push(`Error: ${state.error}`);
  if (width < 40) return { headers, body: [{ text: "Pane too narrow" }] };

  const body: DisplayLine[] = [];
  let repository = "";
  let unrecorded = false;
  for (const record of rows) {
    if (isUnrecorded(record)) {
      if (!unrecorded) {
        unrecorded = true;
        body.push({ text: "Unrecorded" });
      }
    } else if (record.repository !== repository) {
      repository = record.repository;
      body.push({ text: repository });
    }
    const pointer = record.id === state.selectedId ? "> " : "  ";
    if (width < 60) {
      body.push({ text: `${pointer}${shortRow(record, state.color)}`, id: record.id });
    } else {
      const row = `${pointer}${fullRow(record, state.color)}`;
      if (visibleWidth(row) <= width) {
        body.push({ text: row, id: record.id });
      } else {
        body.push({ text: `${pointer}${rowName(record)}`, id: record.id });
        if (isBlocked(record)) {
          body.push({ text: `  ${markersText(record, state.color)}  blocked` });
          body.push({ text: `  mr=${record.mergeRequestStatus ?? "-"}` });
        } else {
          body.push({ text: `  ${statusText(record, state.color)}` });
        }
      }
    }
  }
  if (body.length === 0) body.push({ text: "No changes match." });
  return { headers, body };
}

function screenLines(headers: string[], body: DisplayLine[], help: string, state: ViewState): string[] {
  const height = Math.max(1, state.height);
  const bodyHeight = Math.max(0, height - headers.length - 1);
  let selectedAt = body.findIndex((line) => line.id === state.selectedId);
  if (bodyHeight > 0 && body.length > bodyHeight && selectedAt >= 0) {
    const start = Math.max(0, Math.min(selectedAt - Math.floor(bodyHeight / 2), body.length - bodyHeight));
    body = body.slice(start, start + bodyHeight);
  } else {
    body = body.slice(0, bodyHeight);
  }

  const lines = [...headers.map((line) => fitLine(line, state.width)), ...body.map((line) => {
    const fitted = fitLine(line.text, state.width);
    return line.id === state.selectedId && state.color ? reverse(fitted) : fitted;
  })];
  while (lines.length < height - 1) lines.push(" ".repeat(Math.max(0, state.width)));
  lines.push(fitLine(help, state.width));
  return lines.slice(0, height - 1).concat(lines.at(-1) ?? fitLine(help, state.width));
}

const REVERSE = "\u001b[7m";

// Reverse video across a whole line, also after the resets of styled parts.
function reverse(text: string): string {
  return `${REVERSE}${text.replaceAll(RESET, `${RESET}${REVERSE}`)}${RESET}`;
}

const LIST_HELP = "↑/↓ or j/k move · Enter open · a all/open · / filter · q quit";
const LIST_HELP_COMPACT = "j/k ↑↓ Enter / a q";
const READER_HELP = "1/2/3 documents · ↑/↓ or j/k scroll · PgUp/PgDn · g/G · Esc or q list";
const READER_HELP_COMPACT = "1-3 ↑↓ j/k PgUp/Dn g/G Esc q";

export function renderList(state: ViewState): string[] {
  const rows = visibleRows(state);
  const { headers, body } = listLines(state, rows);
  const help = state.width < 60 ? LIST_HELP_COMPACT : LIST_HELP;
  return screenLines(headers, body, help, state);
}

function styledDocumentLines(state: ViewState): string[] {
  const text = state.documentText ?? `${state.documentKind}.md does not exist yet`;
  const source = text.split(/\r?\n/);
  let frontmatter = source[0] === "---";
  const result: string[] = [];
  for (let index = 0; index < source.length; index += 1) {
    const line = source[index];
    const inFrontmatter = frontmatter;
    const wrapped = wrapLine(line, state.width);
    if (!state.color) result.push(...wrapped);
    else if (inFrontmatter) result.push(...wrapped.map((part) => `\u001b[2m${part}${RESET}`));
    else if (/^#{1,6}\s/.test(line)) result.push(...wrapped.map((part) => `\u001b[1m${part}${RESET}`));
    else result.push(...wrapped);
    if (frontmatter && index > 0 && line === "---") frontmatter = false;
  }
  return result;
}

export function renderReader(state: ViewState): string[] {
  const headers = readerHeader(state).map((line) => fitLine(line, state.width));
  const height = Math.max(1, state.height);
  const contentHeight = Math.max(0, height - headers.length - 1);
  const lines = styledDocumentLines(state);
  const maxScroll = Math.max(0, lines.length - contentHeight);
  const start = Math.min(Math.max(0, state.scroll), maxScroll);
  const content = lines.slice(start, start + contentHeight);
  while (content.length < contentHeight) content.push("");
  const help = state.width < 60 ? READER_HELP_COMPACT : READER_HELP;
  const result = [...headers, ...content, fitLine(help, state.width)];
  return result.slice(0, height - 1).concat(result.at(-1) ?? fitLine(READER_HELP, state.width));
}

export type TerminalKey = { name?: string; ctrl?: boolean; shift?: boolean };

export function terminalKey(text: string | undefined, key: TerminalKey): string {
  if (key.ctrl && key.name === "c") return "ctrl-c";
  if (key.name === "tab") return key.shift ? "shift-tab" : "tab";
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
  return (command, args) =>
    new Promise((resolveResult) => {
      const options = { encoding: "utf8" as const, maxBuffer: 64 * 1024 * 1024, env: process.env, timeout: COMMAND_TIMEOUT_MS, signal };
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
    mergeRequestStatus: item.mergeRequestStatus,
    mergeRequest: item.mergeRequest,
    branch: item.branch,
    remote: item.remote,
    blockedBy: blockingPrerequisites(item.prerequisites),
    source: { type: "recorded" },
  };
}

// Records without all three document statuses are dropped from the list.
export async function loadRecorded(logbook: Logbook): Promise<ChangeRow[]> {
  const result = await logbook.list();
  if (!result.ok) throw new Error(result.error);
  return result.value.flatMap((item) => recordedRow(item) ?? []);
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
    unrecorded: () => loadUnrecorded(temporaryDirectory),
    async readDocument(row, documentKind) {
      if (row.source.type === "recorded") {
        const result = await logbook.document(row.id, documentKind);
        return result.ok ? { text: result.value.text } : { text: null, error: result.error };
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

export type LoadedRows = { records: ChangeRow[]; errors: string[] };

// Errors are shown on one header line, so line breaks in a command's output
// must not break the screen layout.
function errorMessage(error: unknown): string {
  return (error instanceof Error ? error.message : String(error)).replace(/\s+/g, " ").trim();
}

// Loads recorded and unrecorded changes. A source that fails keeps its last
// rows and reports its error, so the other source is still shown.
export async function loadRows(source: ViewSource, previous: ChangeRow[]): Promise<LoadedRows> {
  const results = await Promise.allSettled([source.recorded(), source.unrecorded()]);
  const errors: string[] = [];
  const records = results.flatMap((result, index) => {
    if (result.status === "fulfilled") return result.value;
    errors.push(errorMessage(result.reason));
    const type = index === 0 ? "recorded" : "unrecorded";
    return previous.filter((record) => record.source.type === type);
  });
  return { records, errors };
}

export function applyLoad(state: ViewState, loaded: LoadedRows): ViewState {
  return { ...applyRefresh(state, loaded.records), error: loaded.errors.join("; ") || undefined };
}

export type DocumentLoad = { id: number; selectedId: string; documentKind: DocumentKind };

export function applyDocumentLoad(
  state: ViewState,
  currentLoadId: number,
  request: DocumentLoad,
  result: DocumentResult,
): ViewState {
  if (request.id !== currentLoadId || state.screen !== "reader" ||
    state.selectedId !== request.selectedId || state.documentKind !== request.documentKind) return state;
  return { ...state, documentText: result.text, error: result.error };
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
};

// The viewer needs the Logbook's data store to be set up. Other warnings and
// errors in the Logbook's content do not stop it. If check cannot run, refresh
// shows the list errors.
export async function startupProblem(
  location: ModuleLocation,
  logbook: Logbook,
): Promise<string | undefined> {
  if (!location.available) return `The Logbook was not found at ${location.path}.`;
  const result = await logbook.check();
  if (!result.ok) return undefined;
  const noChanges = result.value.warnings.some((warning) => warning.startsWith("changes/ not found"));
  return noChanges ? "The Logbook has no changes folder." : undefined;
}

export async function runViewer(options: ViewerOptions): Promise<number> {
  if (!process.stdin.isTTY || !process.stdout.isTTY || typeof process.stdin.setRawMode !== "function") {
    process.stderr.write("view needs an interactive terminal\n");
    return 2;
  }

  const commands = new AbortController();
  const run = options.run ?? commandRunner(commands.signal);
  const logbook = options.logbookApi ?? createLogbook(options.logbook.path, npmTransport(run));
  const problem = await startupProblem(options.logbook, logbook);
  if (problem) {
    process.stderr.write(`${problem}\n`);
    return 1;
  }

  const source = viewSource(logbook, options.temporaryDirectory);
  const loaded = await loadRows(source, []);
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
    layout: layoutFor(output.columns || 80),
    width: output.columns || 80,
    height: output.rows || 24,
    color: !Object.hasOwn(process.env, "NO_COLOR"),
  };
  viewState = applyLoad(viewState, loaded);

  return new Promise<number>((resolveResult) => {
    let restored = false;
    let finished = false;
    let lastFrame = "";
    let documentLoad = 0;
    let polling = false;
    let interval: NodeJS.Timeout;

    const restore = () => {
      if (restored) return;
      restored = true;
      clearInterval(interval);
      commands.abort();
      input.off("keypress", onKeypress);
      output.off("resize", onResize);
      process.off("SIGTERM", onSigterm);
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
      const frame = (viewState.screen === "list" ? renderList(viewState) : renderReader(viewState)).join("\r\n");
      if (frame === lastFrame) return;
      lastFrame = frame;
      output.write(`\u001b[H\u001b[2J${frame}`);
    };

    const loadCurrentDocument = async () => {
      if (viewState.screen !== "reader" || !viewState.selectedId) return;
      const loadId = ++documentLoad;
      const selectedId = viewState.selectedId;
      const documentKind = viewState.documentKind;
      const result = await readDocument(source, viewState);
      viewState = applyDocumentLoad(viewState, documentLoad, { id: loadId, selectedId, documentKind }, result);
      draw();
    };

    const refresh = async () => {
      if (polling || finished) return;
      polling = true;
      try {
        // Each result is applied to the state as it is then, so keys pressed
        // while a load runs are kept.
        const loaded = await loadRows(source, viewState.records);
        viewState = applyLoad(viewState, loaded);
        if (viewState.screen === "reader") {
          const loadId = ++documentLoad;
          const { selectedId, documentKind } = viewState;
          const result = await readDocument(source, viewState);
          if (
            loadId === documentLoad &&
            viewState.screen === "reader" &&
            viewState.selectedId === selectedId &&
            viewState.documentKind === documentKind
          ) {
            const errors = result.error ? [...loaded.errors, result.error] : loaded.errors;
            viewState = { ...applyRefresh(viewState, viewState.records, result.text), error: errors.join("; ") || undefined };
          }
        }
      } catch (error) {
        viewState = { ...viewState, error: errorMessage(error) };
      } finally {
        polling = false;
        draw();
      }
    };

    const onKeypress = (text: string | undefined, key: TerminalKey) => {
      const result = handleKey(viewState, terminalKey(text, key));
      viewState = result.state;
      if (result.effect?.type === "quit") {
        finish(0);
        return;
      }
      draw();
      if (result.effect?.type === "load-document") void loadCurrentDocument().catch((error) => finish(1, error));
    };

    const onResize = () => {
      viewState = { ...viewState, width: output.columns || 80, height: output.rows || 24 };
      draw();
    };
    const onSigterm = () => finish(143);
    const onUncaught = (error: unknown) => finish(1, error);

    try {
      emitKeypressEvents(input);
      input.setRawMode(true);
      input.resume();
      input.on("keypress", onKeypress);
      output.on("resize", onResize);
      process.once("SIGTERM", onSigterm);
      process.once("uncaughtException", onUncaught);
      process.once("unhandledRejection", onUncaught);
      output.write(`${ALT_SCREEN_ON}${CURSOR_HIDE}`);
      draw();
      interval = setInterval(() => void refresh(), 2_000);
    } catch (error) {
      finish(1, error);
    }
  });
}
