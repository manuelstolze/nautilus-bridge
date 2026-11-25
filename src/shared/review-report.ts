import { lstatSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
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

// What `bridge review` records when it starts a review.
export type ReviewRecord = {
  repository: string;
  change: string;
  commit: string;
  merge_base: string;
  base: string;
  axes: string[];
  started_at: string;
  uncommitted_changes: boolean;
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
    writeFileSync(join(folder, REVIEW_FILE), `${JSON.stringify(review, null, 2)}\n`, { mode: 0o600 });
  } catch (error) {
    return { ok: false, error: `Could not prepare the review report folder ${folder}: ${error instanceof Error ? error.message : String(error)}` };
  }
  return { ok: true, folder };
}

// Reads review.json, or undefined when it is missing or invalid.
export function readReviewRecord(folder: string): ReviewRecord | undefined {
  let value: unknown;
  try {
    value = JSON.parse(readFileSync(join(folder, REVIEW_FILE), "utf8"));
  } catch {
    return undefined;
  }
  const item = record(value);
  if (!item) return undefined;
  const strings = ["repository", "change", "commit", "merge_base", "base", "started_at"] as const;
  if (strings.some((key) => typeof item[key] !== "string")) return undefined;
  if (!Array.isArray(item.axes) || !item.axes.every((axis) => typeof axis === "string" && SEGMENT.test(axis))) return undefined;
  if (typeof item.uncommitted_changes !== "boolean") return undefined;
  if (Number.isNaN(Date.parse(item.started_at as string))) return undefined;
  return item as ReviewRecord;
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

function readAxis(temporaryDirectory: string, folder: string, axis: string, commit: string): AxisState {
  const path = axisFile(folder, axis);
  try {
    lstatSync(path);
  } catch {
    return { axis, path, state: "missing" };
  }
  if (unsafeReviewPath(temporaryDirectory, folder, [`${axis}.md`])) return { axis, path, state: "unreadable" };
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch {
    return { axis, path, state: "unreadable" };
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
    return undefined;
  }
  if (unsafeReviewPath(temporaryDirectory, changeFolder)) return undefined;
  let entries: string[];
  try {
    entries = readdirSync(changeFolder, { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && COMMIT.test(entry.name))
      .map((entry) => entry.name);
  } catch {
    return undefined;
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
