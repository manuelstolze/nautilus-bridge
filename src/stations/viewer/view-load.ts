import { readdir, readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { isMissingFile } from "../../shared/files.ts";
import { readFrontmatter } from "../../shared/frontmatter.ts";
import type { ChangeSummary, Logbook, LogbookVolume } from "../../shared/logbook.ts";
import { blockingPrerequisites } from "../../shared/prerequisites.ts";
import { pathIsWithin, unsafeUnrecordedPath } from "../../shared/paths.ts";
import { latestReview, REVIEWS_FOLDER, type Review } from "../../shared/review-report.ts";
import {
  type DocumentKind,
  type ReaderDocument,
  type ChangeRow,
  type ReviewSummary,
  type DocumentResult,
  type RecordedRows,
  type ViewSource,
  type ViewState,
  DOCUMENT_KINDS,
} from "./view-state.ts";
import { errorMessage } from "./view-text.ts";
import { applyRefresh } from "./view-keys.ts";
import { showsDocument } from "./view-screens.ts";

// The viewer's data reads: changes, documents, reviews, and volumes.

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
        if (isMissingFile(error)) return { text: null };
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
    ...(record.uncommitted_changes
      ? ["", "The worktree had uncommitted changes that this review does not cover."]
      : []),
    "",
    `Report folder: \`${review.folder}\``,
  ];
  for (const axis of review.axes) {
    const title = `${axis.axis.charAt(0).toUpperCase()}${axis.axis.slice(1)}`;
    if (axis.state !== "read") {
      parts.push(
        "",
        `# ${title}: ${AXIS_STATE_TEXT[axis.state]}`,
        "",
        `The axis file \`${axis.path}\` is ${AXIS_STATE_TEXT[axis.state]}.`,
      );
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
  if (
    request.id !== currentLoadId ||
    !showsDocument(state) ||
    state.selectedId !== request.selectedId ||
    state.documentKind !== request.documentKind
  )
    return state;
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
