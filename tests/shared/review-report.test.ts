import assert from "node:assert/strict";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { pathIsWithin, unsafeUnrecordedPath } from "../../src/shared/paths.ts";
import {
  axisFile,
  latestReview,
  parseAxisReport,
  prepareReviewFolder,
  readReview,
  readReviewRecord,
  reviewEnd,
  reviewFolder,
  reviewFolderExists,
  reviewRunning,
  reviewStarter,
  reviewsRoot,
  runningReviews,
  updateReviewRecord,
  type PaneState,
  type ReviewRecord,
} from "../../src/shared/review-report.ts";

const COMMIT = "a".repeat(40);
const OTHER_COMMIT = "b".repeat(40);

function temporary(): string {
  return mkdtempSync(join(tmpdir(), "bridge-review-"));
}

function reviewRecord(overrides: Partial<ReviewRecord> = {}): ReviewRecord {
  return {
    repository: "nautilus-bridge",
    change: "NBR-0072",
    commit: COMMIT,
    merge_base: "c".repeat(40),
    base: "origin/main",
    axes: ["spec", "standards"],
    started_at: "2026-11-25T10:00:00.000Z",
    uncommitted_changes: false,
    ...overrides,
  };
}

function axisText(
  axis: string,
  verdict: string,
  findings: string[] = [],
  notes: string[] = [],
  commit = COMMIT,
): string {
  const list = (items: string[]) => (items.length ? items.map((item) => `- ${item}`).join("\n") : "None.");
  return `---\naxis: ${axis}\ncommit: ${commit}\nverdict: ${verdict}\n---\n\n## Findings\n\n${list(findings)}\n\n## Notes\n\n${list(notes)}\n`;
}

function prepared(root: string, overrides: Partial<ReviewRecord> = {}): string {
  const result = prepareReviewFolder(root, reviewRecord(overrides));
  assert.equal(result.ok, true, result.ok ? "" : result.error);
  return (result as { folder: string }).folder;
}

test("the report folder is keyed by repository, change, and commit in the temporary folder", () => {
  const root = temporary();
  try {
    const folder = prepared(root);
    assert.equal(folder, join(root, "nautilus-bridge", "reviews", "nautilus-bridge", "NBR-0072", COMMIT));
    assert.ok(pathIsWithin(reviewsRoot(root), folder));
    const written = JSON.parse(readFileSync(join(folder, "review.json"), "utf8"));
    assert.deepEqual(written, reviewRecord());
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a review folder rejects names that are not one path segment or not a commit", () => {
  assert.throws(() => reviewFolder("/tmp", "../x", "NBR-0072", COMMIT));
  assert.throws(() => reviewFolder("/tmp", "demo", "a/b", COMMIT));
  assert.throws(() => reviewFolder("/tmp", "demo", "NBR-0072", "HEAD"));
  const root = temporary();
  try {
    const result = prepareReviewFolder(root, reviewRecord({ change: ".." }));
    assert.equal(result.ok, false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("parsing an axis file reads its verdict, findings, and notes", () => {
  const report = parseAxisReport(
    axisText("spec", "findings", ["`src/a.ts:3` misses R2 (spec R2)"], ["T04 split in two commits"]),
  );
  assert.deepEqual(report, {
    axis: "spec",
    commit: COMMIT,
    verdict: "findings",
    findings: ["`src/a.ts:3` misses R2 (spec R2)"],
    notes: ["T04 split in two commits"],
  });
  assert.deepEqual(parseAxisReport(axisText("standards", "clean"))?.findings, []);
});

test("an axis file that breaks the format, names another axis or commit, or is clean with findings is unreadable", () => {
  assert.equal(parseAxisReport("no frontmatter"), undefined);
  assert.equal(parseAxisReport(axisText("spec", "maybe")), undefined);
  assert.equal(parseAxisReport(axisText("spec", "clean", ["`a:1` wrong"])), undefined);
  assert.equal(parseAxisReport("---\naxis: spec\ncommit: x\nverdict: clean\n---\n\n## Notes\n"), undefined);
  assert.equal(parseAxisReport(axisText("standards", "clean"), { axis: "spec", commit: COMMIT }), undefined);
  assert.equal(
    parseAxisReport(axisText("spec", "clean", [], [], OTHER_COMMIT), { axis: "spec", commit: COMMIT }),
    undefined,
  );
});

test("the verdict is clean only when every axis file says clean", () => {
  const root = temporary();
  try {
    const folder = prepared(root);
    writeFileSync(axisFile(folder, "spec"), axisText("spec", "clean"));
    writeFileSync(axisFile(folder, "standards"), axisText("standards", "clean", [], ["uses one more helper"]));
    assert.equal(readReview(root, folder)?.verdict, "clean");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("the verdict is findings when one axis file says findings", () => {
  const root = temporary();
  try {
    const folder = prepared(root);
    writeFileSync(axisFile(folder, "spec"), axisText("spec", "clean"));
    writeFileSync(
      axisFile(folder, "standards"),
      axisText("standards", "findings", ["`a.ts:1` breaks rule III (CONSTITUTION.md)"]),
    );
    assert.equal(readReview(root, folder)?.verdict, "findings");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("the verdict is incomplete while an axis file is missing or unreadable", () => {
  const root = temporary();
  try {
    const folder = prepared(root);
    writeFileSync(axisFile(folder, "spec"), axisText("spec", "findings", ["`a:1` x (spec)"]));
    const missing = readReview(root, folder);
    assert.equal(missing?.verdict, "incomplete");
    assert.deepEqual(
      missing?.axes.map((axis) => axis.state),
      ["read", "missing"],
    );
    writeFileSync(axisFile(folder, "standards"), "garbage");
    const unreadable = readReview(root, folder);
    assert.equal(unreadable?.verdict, "incomplete");
    assert.deepEqual(
      unreadable?.axes.map((axis) => axis.state),
      ["read", "unreadable"],
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a second preparation for the same commit empties the folder", () => {
  const root = temporary();
  try {
    const folder = prepared(root);
    writeFileSync(axisFile(folder, "spec"), axisText("spec", "clean"));
    mkdirSync(join(folder, "leftover"));
    const again = prepared(root, { started_at: "2026-11-25T11:00:00.000Z" });
    assert.equal(again, folder);
    assert.deepEqual(readdirSync(folder), ["review.json"]);
    assert.equal(readReview(root, folder)?.record.started_at, "2026-11-25T11:00:00.000Z");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a link in the report path is rejected before anything is written", () => {
  const root = temporary();
  const elsewhere = temporary();
  try {
    mkdirSync(join(root, "nautilus-bridge", "reviews"), { recursive: true });
    symlinkSync(elsewhere, join(root, "nautilus-bridge", "reviews", "nautilus-bridge"));
    const result = prepareReviewFolder(root, reviewRecord());
    assert.equal(result.ok, false);
    assert.match((result as { error: string }).error, /is a link/);
    assert.deepEqual(readdirSync(elsewhere), []);
  } finally {
    rmSync(root, { recursive: true, force: true });
    rmSync(elsewhere, { recursive: true, force: true });
  }
});

test("a folder of another user in the report path is rejected before anything is written", () => {
  const root = temporary();
  const getuid = process.getuid;
  try {
    mkdirSync(join(root, "nautilus-bridge"), { recursive: true });
    const user = getuid?.call(process);
    if (user === undefined) return;
    process.getuid = () => user + 1;
    const result = prepareReviewFolder(root, reviewRecord());
    assert.equal(result.ok, false);
    assert.match((result as { error: string }).error, /belongs to another user/);
  } finally {
    if (getuid) process.getuid = getuid;
    else delete process.getuid;
    assert.equal(existsSync(join(root, "nautilus-bridge", "reviews")), false);
    rmSync(root, { recursive: true, force: true });
  }
});

test("the latest review is the one with the newest start time", () => {
  const root = temporary();
  try {
    prepared(root, { commit: COMMIT, started_at: "2026-11-25T12:00:00.000Z" });
    prepared(root, { commit: OTHER_COMMIT, started_at: "2026-11-25T09:00:00.000Z" });
    const latest = latestReview(root, "nautilus-bridge", "NBR-0072");
    assert.equal(latest?.record.commit, COMMIT);
    assert.equal(latest?.verdict, "incomplete");
    assert.equal(latestReview(root, "nautilus-bridge", "NBR-0001"), undefined);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("the report survives the removal of the worktree, since it lives outside it", () => {
  const root = temporary();
  const worktree = temporary();
  try {
    const folder = prepared(root);
    assert.equal(pathIsWithin(worktree, folder), false);
    rmSync(worktree, { recursive: true, force: true });
    assert.ok(existsSync(join(folder, "review.json")));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("the unrecorded path check keeps its behaviour", () => {
  const root = temporary();
  try {
    const temporaryRoot = join(root, "nautilus-bridge");
    const change = join(temporaryRoot, "demo", "slug");
    mkdirSync(change, { recursive: true });
    assert.equal(unsafeUnrecordedPath(temporaryRoot, change), undefined);
    symlinkSync(join(change, "missing"), join(change, "spec.md"));
    assert.match(unsafeUnrecordedPath(temporaryRoot, change) ?? "", /spec\.md is a link/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

// Review state (NBR-0073)

const PANES = { spec: "pane-spec", standards: "pane-standards" };

function watcherReview(root: string, overrides: Partial<ReviewRecord> = {}): string {
  return prepared(root, { started_by: "watcher", panes: PANES, ...overrides });
}

function states(values: Record<string, PaneState>): (pane: string) => PaneState {
  return (pane) => values[pane] ?? "gone";
}

test("a watcher review ends clean or findings once every axis file is present", () => {
  const root = temporary();
  try {
    const folder = watcherReview(root);
    writeFileSync(axisFile(folder, "spec"), axisText("spec", "clean"));
    writeFileSync(axisFile(folder, "standards"), axisText("standards", "clean"));
    const working = states({ "pane-spec": "working", "pane-standards": "working" });
    assert.equal(reviewEnd(readReview(root, folder)!, working), "clean");
    writeFileSync(axisFile(folder, "standards"), axisText("standards", "findings", ["Rule broken."]));
    assert.equal(reviewEnd(readReview(root, folder)!, working), "findings");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a watcher review keeps running while an axis file is missing and its agent works", () => {
  const root = temporary();
  try {
    const folder = watcherReview(root);
    writeFileSync(axisFile(folder, "spec"), axisText("spec", "clean"));
    const review = readReview(root, folder)!;
    assert.equal(reviewEnd(review, states({ "pane-spec": "idle", "pane-standards": "working" })), undefined);
    // Herdr not answering is no reason to end the review.
    assert.equal(reviewEnd(review, states({ "pane-spec": "idle", "pane-standards": "unknown" })), undefined);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a watcher review ends incomplete when an axis file is missing and its agent is idle or its pane is gone", () => {
  const root = temporary();
  try {
    const folder = watcherReview(root);
    writeFileSync(axisFile(folder, "spec"), axisText("spec", "clean"));
    const review = readReview(root, folder)!;
    for (const state of ["idle", "blocked", "done", "gone"] as const) {
      assert.equal(reviewEnd(review, states({ "pane-spec": "working", "pane-standards": state })), "incomplete", state);
    }
    // One stopped axis ends the review, even while another agent works.
    const bothMissing = readReview(root, watcherReview(root, { commit: OTHER_COMMIT }))!;
    assert.equal(reviewEnd(bothMissing, states({ "pane-spec": "working", "pane-standards": "working" })), undefined);
    assert.equal(reviewEnd(bothMissing, states({ "pane-spec": "working", "pane-standards": "idle" })), "incomplete");
    // An axis whose tab never opened has no pane.
    const noPane = readReview(root, watcherReview(root, { commit: "d".repeat(40), panes: { spec: "pane-spec" } }))!;
    assert.equal(reviewEnd(noPane, states({ "pane-spec": "working" })), "incomplete");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a review.json without the new fields reads as started by the command and not running", () => {
  const root = temporary();
  try {
    const folder = prepared(root);
    const record = readReviewRecord(folder)!;
    assert.equal(record.started_by, undefined);
    assert.equal(reviewStarter(record), "command");
    assert.equal(reviewRunning(record), false);
    assert.deepEqual(runningReviews(root), []);
    assert.equal(reviewFolderExists(root, "nautilus-bridge", "NBR-0072", COMMIT), true);
    assert.equal(reviewFolderExists(root, "nautilus-bridge", "NBR-0072", OTHER_COMMIT), false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a watcher review runs until its end is written, and the end survives a new read", () => {
  const root = temporary();
  try {
    const folder = watcherReview(root);
    prepared(root, { commit: OTHER_COMMIT, change: "NBR-0001" });
    assert.deepEqual(
      runningReviews(root).map((review) => review.folder),
      [folder],
    );
    const ended = { verdict: "incomplete" as const, at: "2026-11-25T11:00:00.000Z" };
    assert.deepEqual(updateReviewRecord(root, folder, { ended }), { ok: true });
    const record = readReviewRecord(folder)!;
    assert.deepEqual(record.ended, ended);
    assert.deepEqual(record.panes, PANES);
    assert.equal(reviewRunning(record), false);
    assert.deepEqual(runningReviews(root), []);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a review.json with an invalid starter, pane, or end is invalid", () => {
  const root = temporary();
  try {
    const folder = prepared(root);
    for (const fields of [{ started_by: "someone" }, { panes: { spec: 3 } }, { ended: { verdict: "done", at: "x" } }]) {
      writeFileSync(join(folder, "review.json"), JSON.stringify({ ...reviewRecord(), ...fields }));
      assert.equal(readReviewRecord(folder), undefined, JSON.stringify(fields));
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("the latest review across several commits is found whatever its commit or starter", () => {
  const root = temporary();
  try {
    prepared(root, { commit: COMMIT, started_at: "2026-11-25T09:00:00.000Z" });
    const newest = watcherReview(root, { commit: OTHER_COMMIT, started_at: "2026-11-25T12:00:00.000Z" });
    writeFileSync(axisFile(newest, "spec"), axisText("spec", "clean", [], [], OTHER_COMMIT));
    writeFileSync(axisFile(newest, "standards"), axisText("standards", "findings", ["Rule broken."], [], OTHER_COMMIT));
    const latest = latestReview(root, "nautilus-bridge", "NBR-0072");
    assert.equal(latest?.record.commit, OTHER_COMMIT);
    assert.equal(latest?.verdict, "findings");
    assert.deepEqual(
      latest?.axes.map((axis) => axis.path),
      [axisFile(newest, "spec"), axisFile(newest, "standards")],
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a review.json that cannot be read for another reason than missing is thrown", () => {
  const root = temporary();
  try {
    const folder = prepared(root);
    rmSync(join(folder, "review.json"));
    assert.equal(readReviewRecord(folder), undefined);
    mkdirSync(join(folder, "review.json"));
    assert.throws(() => readReviewRecord(folder), { code: "EISDIR" });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a change review folder that cannot be listed for another reason than missing is thrown", () => {
  const root = temporary();
  try {
    const folder = prepared(root);
    const changeFolder = join(folder, "..");
    rmSync(changeFolder, { recursive: true, force: true });
    writeFileSync(changeFolder, "not a folder");
    assert.throws(() => latestReview(root, "nautilus-bridge", "NBR-0072"), { code: "ENOTDIR" });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("an axis file that is a folder is unreadable, and the review stays incomplete", () => {
  const root = temporary();
  try {
    const folder = prepared(root);
    writeFileSync(axisFile(folder, "spec"), axisText("spec", "clean"));
    mkdirSync(axisFile(folder, "standards"));
    const review = readReview(root, folder);
    assert.equal(review?.verdict, "incomplete");
    assert.deepEqual(
      review?.axes.map((axis) => axis.state),
      ["read", "unreadable"],
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
