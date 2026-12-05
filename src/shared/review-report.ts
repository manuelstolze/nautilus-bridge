import { lstatSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { isMissingFile } from "./files.ts";
import { record } from "./json.ts";
import { pathIsWithin, unsafeTemporaryPath } from "./paths.ts";

// The review report of one reviewed commit is a folder in the temporary
// folder, outside every worktree, so it survives the worktree's removal:
// <temporary folder>/nautilus-bridge/reviews/<repository-id>/<change>/<commit>/
// <change> is the change ID, or the slug of an unrecorded change. The folder
// holds review.json, written by `bridge review`, and one <axis>.md per review
// axis, written by that axis's review agent (ADR 0023).

export const REVIEWS_FOLDER = "reviews";
export const REVIEW_FILE = "review.json";

export type AxisVerdict = "clean" | "findings";
export type Verdict = AxisVerdict | "incomplete";

// Who started a review: the change owner with `bridge review`, or the
// watcher.
export type ReviewStarter = "watcher" | "command";

// How a watcher review ended, written once by the watcher.
export type ReviewEnd = { verdict: Verdict; at: string };

// What `bridge review` records when it starts a review. `started_by`,
// `panes`, and `ended` are missing in reports written before NBR-0073; such
// a report reads as started by the command and not running. `panes` maps
// each axis to the pane ID or hc address of its review agent: a Herdr pane
// ID on Herdr TUI, an hc terminal address on herdr-core.
export type ReviewRecord = {
  repository: string;
  change: string;
  commit: string;
  merge_base: string;
  base: string;
  axes: string[];
  started_at: string;
  uncommitted_changes: boolean;
  started_by?: ReviewStarter;
  panes?: Record<string, string>;
  ended?: ReviewEnd;
};

// One axis file: its verdict, findings, and notes. A finding or note is the
// text of one list item.
export type AxisReport = {
  axis: string;
  commit: string;
  verdict: AxisVerdict;
  findings: string[];
  notes: string[];
};

// An axis of a review: its file, and its report, or why it has none.
export type AxisState =
  | { axis: string; path: string; state: "read"; report: AxisReport }
  | { axis: string; path: string; state: "missing" | "unreadable" };

export type Review = {
  folder: string;
  record: ReviewRecord;
  verdict: Verdict;
  axes: AxisState[];
};

const SEGMENT = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
const COMMIT = /^[0-9a-f]{7,64}$/;

// The root of all review reports.
export function reviewsRoot(temporaryDirectory: string): string {
  return resolve(temporaryDirectory, "nautilus-bridge", REVIEWS_FOLDER);
}

// The temporary root that the safety check starts from.
function temporaryRoot(temporaryDirectory: string): string {
  return resolve(temporaryDirectory, "nautilus-bridge");
}

// The folder of one change's reviews.
export function changeReviewsFolder(temporaryDirectory: string, repositoryId: string, change: string): string {
  if (!SEGMENT.test(repositoryId)) throw new Error(`repository ID '${repositoryId}' cannot name a review folder`);
  if (!SEGMENT.test(change)) throw new Error(`change '${change}' cannot name a review folder`);
  return join(reviewsRoot(temporaryDirectory), repositoryId, change);
}

// The report folder of one reviewed commit.
export function reviewFolder(temporaryDirectory: string, repositoryId: string, change: string, commit: string): string {
  if (!COMMIT.test(commit)) throw new Error(`'${commit}' is not a commit hash`);
  return join(changeReviewsFolder(temporaryDirectory, repositoryId, change), commit);
}

export function axisFile(folder: string, axis: string): string {
  return join(folder, `${axis}.md`);
}

// Why the report folder, or a file in it, is not safe to use, or undefined.
export function unsafeReviewPath(temporaryDirectory: string, folder: string, files: string[] = []): string | undefined {
  const root = temporaryRoot(temporaryDirectory);
  if (!pathIsWithin(reviewsRoot(temporaryDirectory), folder)) return `${folder} is outside the review folder`;
  return unsafeTemporaryPath(root, folder, files);
}

export type PreparedReview = { ok: true; folder: string } | { ok: false; error: string };

// Creates the report folder of the reviewed commit, or empties it when a
// review of the same commit ran before, and writes review.json. A link or a
// folder of another user in the path stops before anything is written.
export function prepareReviewFolder(temporaryDirectory: string, review: ReviewRecord): PreparedReview {
  let folder: string;
  try {
    folder = reviewFolder(temporaryDirectory, review.repository, review.change, review.commit);
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
  const before = unsafeReviewPath(temporaryDirectory, folder);
  if (before) return { ok: false, error: `The review report folder is not safe to use: ${before}.` };
  try {
    mkdirSync(folder, { recursive: true, mode: 0o700 });
    const after = unsafeReviewPath(temporaryDirectory, folder);
    if (after) return { ok: false, error: `The review report folder is not safe to use: ${after}.` };
    for (const entry of readdirSync(folder)) rmSync(join(folder, entry), { recursive: true, force: true });
    writeRecord(folder, review);
  } catch (error) {
    return {
      ok: false,
      error: `Could not prepare the review report folder ${folder}: ${error instanceof Error ? error.message : String(error)}`,
    };
  }
  return { ok: true, folder };
}

function writeRecord(folder: string, review: ReviewRecord): void {
  writeFileSync(join(folder, REVIEW_FILE), `${JSON.stringify(review, null, 2)}\n`, { mode: 0o600 });
}

function isVerdict(value: unknown): value is Verdict {
  return value === "clean" || value === "findings" || value === "incomplete";
}

// Reads review.json, or undefined when it is missing or invalid. Any other
// read failure is thrown.
export function readReviewRecord(folder: string): ReviewRecord | undefined {
  let text: string;
  try {
    text = readFileSync(join(folder, REVIEW_FILE), "utf8");
  } catch (error) {
    if (isMissingFile(error)) return undefined;
    throw error;
  }
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return undefined;
  }
  const item = record(value);
  if (!item) return undefined;
  const strings = ["repository", "change", "commit", "merge_base", "base", "started_at"] as const;
  if (strings.some((key) => typeof item[key] !== "string")) return undefined;
  if (!Array.isArray(item.axes) || !item.axes.every((axis) => typeof axis === "string" && SEGMENT.test(axis)))
    return undefined;
  if (typeof item.uncommitted_changes !== "boolean") return undefined;
  if (Number.isNaN(Date.parse(item.started_at as string))) return undefined;
  if (item.started_by !== undefined && item.started_by !== "watcher" && item.started_by !== "command") return undefined;
  if (item.panes !== undefined) {
    const panes = record(item.panes);
    if (!panes || Object.values(panes).some((pane) => typeof pane !== "string")) return undefined;
  }
  if (item.ended !== undefined) {
    const ended = record(item.ended);
    if (!ended || !isVerdict(ended.verdict) || typeof ended.at !== "string") return undefined;
  }
  return item as ReviewRecord;
}

// Who started the review; a report without `started_by` was started by the
// command.
export function reviewStarter(review: ReviewRecord): ReviewStarter {
  return review.started_by ?? "command";
}

// A review the watcher started runs until the watcher writes its end. A
// review started by the command is never running for the watcher.
export function reviewRunning(review: ReviewRecord): boolean {
  return reviewStarter(review) === "watcher" && review.ended === undefined;
}

// Rewrites review.json in a report folder with more fields, after the same
// safety check as its preparation.
export function updateReviewRecord(
  temporaryDirectory: string,
  folder: string,
  fields: Pick<ReviewRecord, "panes" | "ended">,
): { ok: true } | { ok: false; error: string } {
  const unsafe = unsafeReviewPath(temporaryDirectory, folder, [REVIEW_FILE]);
  if (unsafe) return { ok: false, error: `The review report folder is not safe to use: ${unsafe}.` };
  const current = readReviewRecord(folder);
  if (!current) return { ok: false, error: `${join(folder, REVIEW_FILE)} is missing or invalid.` };
  try {
    writeRecord(folder, { ...current, ...fields });
  } catch (error) {
    return {
      ok: false,
      error: `Could not write ${join(folder, REVIEW_FILE)}: ${error instanceof Error ? error.message : String(error)}`,
    };
  }
  return { ok: true };
}

// The list items of a `## <heading>` section. "None" items do not count.
function sectionItems(lines: string[], heading: string): string[] | undefined {
  const start = lines.findIndex((line) => line.trim() === `## ${heading}`);
  if (start < 0) return undefined;
  const items: string[] = [];
  for (const line of lines.slice(start + 1)) {
    if (/^#{1,2}\s/.test(line)) break;
    const item = /^\s*[-*]\s+(.*)$/.exec(line);
    if (item) items.push(item[1].trim());
    else if (/^\s+\S/.test(line) && items.length > 0) items[items.length - 1] += ` ${line.trim()}`;
  }
  return items.filter((item) => !/^none\.?$/i.test(item));
}

// Parses an axis file: frontmatter `axis`, `commit`, and `verdict`, then
// `## Findings` and `## Notes`. Returns undefined when the file does not
// follow the format, names another axis or commit, or says `clean` while it
// lists findings.
export function parseAxisReport(text: string, expected?: { axis: string; commit: string }): AxisReport | undefined {
  const lines = text.split(/\r?\n/);
  if (lines[0]?.trim() !== "---") return undefined;
  const end = lines.findIndex((line, index) => index > 0 && line.trim() === "---");
  if (end < 0) return undefined;
  const fields: Record<string, string> = {};
  for (const line of lines.slice(1, end)) {
    const match = /^([A-Za-z_][\w-]*):\s*(.*)$/.exec(line);
    if (match) fields[match[1]] = match[2].trim().replace(/^(['"])(.*)\1$/, "$2");
  }
  const { axis, commit, verdict } = fields;
  if (!axis || !commit || (verdict !== "clean" && verdict !== "findings")) return undefined;
  if (expected && (axis !== expected.axis || commit !== expected.commit)) return undefined;
  const body = lines.slice(end + 1);
  const findings = sectionItems(body, "Findings");
  const notes = sectionItems(body, "Notes");
  if (!findings || !notes) return undefined;
  if (verdict === "clean" && findings.length > 0) return undefined;
  return { axis, commit, verdict, findings, notes };
}

// The read failures of an axis file that mark it unreadable: it vanished
// after its check, or it is a folder or not the user's to read.
const UNREADABLE_CODES = ["ENOENT", "EISDIR", "EACCES", "EPERM"];

function readAxis(temporaryDirectory: string, folder: string, axis: string, commit: string): AxisState {
  const path = axisFile(folder, axis);
  try {
    lstatSync(path);
  } catch (error) {
    if (isMissingFile(error)) return { axis, path, state: "missing" };
    throw error;
  }
  if (unsafeReviewPath(temporaryDirectory, folder, [`${axis}.md`])) return { axis, path, state: "unreadable" };
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch (error) {
    // An axis file the agent left unreadable makes the review incomplete.
    if (UNREADABLE_CODES.includes((error as NodeJS.ErrnoException).code ?? "")) {
      return { axis, path, state: "unreadable" };
    }
    throw error;
  }
  const report = parseAxisReport(text, { axis, commit });
  return report ? { axis, path, state: "read", report } : { axis, path, state: "unreadable" };
}

// The review's verdict: `incomplete` while an axis file is missing or
// unreadable, else `findings` when one axis says `findings`, else `clean`.
export function reviewVerdict(axes: AxisState[]): Verdict {
  if (axes.length === 0 || axes.some((axis) => axis.state !== "read")) return "incomplete";
  return axes.some((axis) => axis.state === "read" && axis.report.verdict === "findings") ? "findings" : "clean";
}

// The agent status of a review pane, as the watcher reads it from Herdr or
// hc: `gone` when the pane or terminal no longer exists, `unknown` when the
// backend does not answer.
export type PaneState = "working" | "idle" | "blocked" | "done" | "gone" | "unknown";

// Whether a running watcher review has ended, and how: `clean` or
// `findings` once every axis file is read, `incomplete` once one axis file
// is missing or unreadable while that axis's agent is no longer working or
// its pane is gone, and undefined while it still runs. An axis without a
// recorded pane never opened its tab. A pane Herdr cannot read leaves its
// axis running, so a Herdr hiccup does not end the review.
export function reviewEnd(review: Review, paneState: (pane: string) => PaneState): Verdict | undefined {
  if (review.verdict !== "incomplete") return review.verdict;
  if (review.axes.length === 0) return "incomplete";
  const panes = review.record.panes ?? {};
  for (const axis of review.axes) {
    if (axis.state === "read") continue;
    const pane = panes[axis.axis];
    const state = pane === undefined ? "gone" : paneState(pane);
    if (state !== "working" && state !== "unknown") return "incomplete";
  }
  return undefined;
}

// Every review the watcher started that has not ended, in all report
// folders of this machine.
export function runningReviews(temporaryDirectory: string): Review[] {
  const root = reviewsRoot(temporaryDirectory);
  if (unsafeReviewPath(temporaryDirectory, root)) return [];
  const folders = (path: string, pattern: RegExp): string[] => {
    try {
      return readdirSync(path, { withFileTypes: true })
        .filter((entry) => entry.isDirectory() && pattern.test(entry.name))
        .map((entry) => join(path, entry.name))
        .sort();
    } catch (error) {
      if (isMissingFile(error)) return [];
      throw error;
    }
  };
  const running: Review[] = [];
  for (const repository of folders(root, SEGMENT)) {
    for (const change of folders(repository, SEGMENT)) {
      for (const folder of folders(change, COMMIT)) {
        const review = readReview(temporaryDirectory, folder);
        if (review && reviewRunning(review.record)) running.push(review);
      }
    }
  }
  return running;
}

// Whether a report folder exists for the commit, whoever started its review.
export function reviewFolderExists(
  temporaryDirectory: string,
  repositoryId: string,
  change: string,
  commit: string,
): boolean {
  try {
    lstatSync(reviewFolder(temporaryDirectory, repositoryId, change, commit));
    return true;
  } catch (error) {
    if (isMissingFile(error)) return false;
    throw error;
  }
}

// Reads the review in a report folder, or undefined without a valid
// review.json.
export function readReview(temporaryDirectory: string, folder: string): Review | undefined {
  if (unsafeReviewPath(temporaryDirectory, folder, [REVIEW_FILE])) return undefined;
  const reviewRecord = readReviewRecord(folder);
  if (!reviewRecord) return undefined;
  const axes = reviewRecord.axes.map((axis) => readAxis(temporaryDirectory, folder, axis, reviewRecord.commit));
  return { folder, record: reviewRecord, verdict: reviewVerdict(axes), axes };
}

// The change's latest review: the report folder whose review.json has the
// newest start time. Undefined when the change has no review.
export function latestReview(temporaryDirectory: string, repositoryId: string, change: string): Review | undefined {
  let changeFolder: string;
  try {
    changeFolder = changeReviewsFolder(temporaryDirectory, repositoryId, change);
  } catch {
    // An ID that is not one path segment can have no review.
    return undefined;
  }
  if (unsafeReviewPath(temporaryDirectory, changeFolder)) return undefined;
  let entries: string[];
  try {
    entries = readdirSync(changeFolder, { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && COMMIT.test(entry.name))
      .map((entry) => entry.name);
  } catch (error) {
    if (isMissingFile(error)) return undefined;
    throw error;
  }
  let latest: Review | undefined;
  for (const commit of entries) {
    const folder = join(changeFolder, commit);
    if (unsafeReviewPath(temporaryDirectory, folder, [REVIEW_FILE])) continue;
    const record = readReviewRecord(folder);
    if (!record) continue;
    if (latest && Date.parse(record.started_at) <= Date.parse(latest.record.started_at)) continue;
    const review = readReview(temporaryDirectory, folder);
    if (review) latest = review;
  }
  return latest;
}
