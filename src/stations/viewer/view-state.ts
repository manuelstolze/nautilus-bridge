import type { WatcherState as WatcherFailures } from "../../shared/watcher-files.ts";
import type { LogbookVolume } from "../../shared/logbook.ts";
import type { HarnessModels } from "../../shared/harness-models.ts";
import type { SettingsReport } from "../../shared/settings.ts";
import { type BlockingPrerequisite } from "../../shared/prerequisites.ts";
import { type Verdict } from "../../shared/review-report.ts";
import { type Tone } from "./ui/palette.ts";
import { type RenderedLine } from "./markdown.ts";
import type { WatcherState } from "./watcher.ts";

// The viewer's state and the selection rules that every screen shares.

export type DocumentKind = "spec" | "plan" | "tasks";

// What the reader shows: one of the change's documents, or the axis files of
// its latest review.
export type ReaderDocument = DocumentKind | "review";

// In the single layout the screen is the list or the reader. In the split
// layout both are shown, and the screen names the focused side: "list" the
// changes list and "reader" the card and document. The log and settings
// screens take the whole screen in both layouts.
export type ViewScreen = "list" | "reader" | "log" | "settings";

// The six watcher settings, in the settings screen's row order.
export type SettingName =
  "maxAgents" | "maxReviews" | "interval" | "harnessType" | "harnessModel" | "delegateUntargeted";

// The edit in progress on the settings screen: a typed whole number, a
// choice from the allowed values, or the model choice that a harness type
// switch needs when the saved model is invalid for the new type.
export type SettingsEdit =
  | { kind: "number"; setting: SettingName; text: string }
  | { kind: "choice"; setting: SettingName; options: string[]; index: number }
  | { kind: "model-for-type"; harnessType: string; options: string[]; index: number };

export type ViewLayout = "split" | "single";

// A recorded change is read by its ID through the Logbook. An unrecorded
// change is a folder in the temporary folder.
export type RowSource = { type: "recorded" } | { type: "unrecorded"; folder: string };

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

export type DocumentResult = { text: string | null; error?: string | undefined; warnings?: string[] | undefined };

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
  syncVolumes?: LogbookVolume[] | undefined;
  syncing?: boolean | undefined;
  warning?: string | undefined;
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
  logNotice?: string | undefined;
  logError?: string | undefined;
  // The settings screen: the last report from `bridge settings --json`, the
  // allowed models, the selected row, the edit in progress, the message
  // line, whether a `bridge settings` call runs, and the screen it was
  // opened from.
  settings?: SettingsReport | undefined;
  settingsModels?: HarnessModels | undefined;
  settingsRow: number;
  settingsEdit?: SettingsEdit | undefined;
  settingsMessage?: string | undefined;
  settingsRunning?: boolean | undefined;
  settingsReturn: "list" | "reader" | "log";
  error?: string | undefined;
};

export type ViewEffect =
  | { type: "quit" }
  | { type: "load-document"; changeId: string; documentKind: ReaderDocument }
  | { type: "load-log"; step?: -1 | 1 }
  | { type: "toggle-watcher" }
  | { type: "toggle-delegation"; paused: boolean }
  | { type: "force-sync" }
  | { type: "load-settings" }
  // The flags of one `bridge settings` call, without `--json`.
  | { type: "change-setting"; flags: string[] };

export type KeyResult = { state: ViewState; effect?: ViewEffect };

export type DisplayLine = { text: string; id?: string; section?: boolean };

export const DOCUMENT_KINDS: DocumentKind[] = ["spec", "plan", "tasks"];

export const SETTING_NAMES: SettingName[] = [
  "maxAgents",
  "maxReviews",
  "interval",
  "harnessType",
  "harnessModel",
  "delegateUntargeted",
];

// The `bridge settings` flag that changes each setting.
export const SETTING_FLAGS: Record<SettingName, string> = {
  maxAgents: "--max-agents",
  maxReviews: "--max-reviews",
  interval: "--interval",
  harnessType: "--harness-type",
  harnessModel: "--model",
  delegateUntargeted: "--delegate-untargeted",
};

// The values of the on/off settings, which have no "default" value: reset
// sets "off".
export const SWITCH_VALUES = ["off", "on"];

export const HARNESS_TYPES = ["claude", "pi", "copilot"];

export const RENDERED_DOCUMENT_CACHE = new Map<string, RenderedLine[]>();

export const MAX_DOCUMENT_CACHE = 64;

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
    .sort(
      (left, right) =>
        Number(isUnrecorded(left)) - Number(isUnrecorded(right)) ||
        left.repository.localeCompare(right.repository) ||
        (left.volume ?? "").localeCompare(right.volume ?? "") ||
        (isUnrecorded(left) ? left.slug.localeCompare(right.slug) : left.id.localeCompare(right.id)),
    );
}

export function isUnrecorded(record: ChangeRow): boolean {
  return record.source.type === "unrecorded";
}

function selectedIndex(rows: ChangeRow[], id: string | null): number {
  return rows.findIndex((record) => record.id === id);
}

export function keepVisibleSelection(previous: ViewState, next: ViewState): ViewState {
  const rows = visibleRows(next);
  if (rows.some((record) => record.id === next.selectedId)) return next;
  // The reader stays on its change while the change exists, even when a
  // refresh hides it from the list, for example once its spec is done.
  if (next.screen === "reader" && next.records.some((record) => record.id === next.selectedId)) return next;
  const oldIndex = Math.max(0, selectedIndex(visibleRows(previous), previous.selectedId));
  return { ...next, selectedId: rows[Math.min(oldIndex, rows.length - 1)]?.id ?? null };
}

export function moveSelection(state: ViewState, direction: -1 | 1): ViewState {
  const rows = visibleRows(state);
  if (rows.length === 0) return { ...state, selectedId: null };
  const index = selectedIndex(rows, state.selectedId);
  const next =
    index < 0 ? (direction > 0 ? 0 : rows.length - 1) : Math.max(0, Math.min(rows.length - 1, index + direction));
  return { ...state, selectedId: rows[next].id };
}

export function selectedRecord(state: ViewState): ChangeRow | undefined {
  return state.records.find((item) => item.id === state.selectedId);
}
