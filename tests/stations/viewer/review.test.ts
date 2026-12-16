import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import type React from "react";
import { prepareReviewFolder, type ReviewRecord } from "../../../src/shared/review-report.ts";
import type { Change } from "../../../src/shared/logbook.ts";
import {
  applyLoad,
  cardLines,
  changeRowLines,
  handleKey,
  loadRows,
  loadUnrecorded,
  viewSource,
  visibleRows,
  type ChangeRow,
  type ViewState,
} from "../../../src/stations/viewer/view.ts";
import { h } from "../../../src/stations/viewer/ui/parts.ts";
import { ViewerScreen } from "../../../src/stations/viewer/ui/screens/viewer.ts";
import { createInMemoryLogbook } from "../../shared/in-memory-logbook.ts";
import { renderLines } from "./ui/render-lines.ts";

const COMMIT = "a".repeat(40);

function plain(text: string): string {
  return text.replace(/\u001b\[[0-9;]*m/g, "");
}

function render(current: ViewState): string[] {
  return renderLines(
    h(ViewerScreen as (props: { state: ViewState }) => React.ReactElement, { state: current }),
    current.width,
    current.height,
  ).map(plain);
}

function listed(id: string, slug: string): Change {
  return {
    id,
    volume: null,
    repository: "demo",
    slug,
    ticket: null,
    remote: null,
    branch: `feat/${id}-${slug}`,
    documents: { spec: "approved", plan: "approved", tasks: "approved" },
    mergeRequest: null,
    mergeRequestStatus: null,
    prerequisites: [],
    queued: false,
    claimedBy: null,
    harnessType: null,
    harnessModel: null,
    reviewRequest: false,
    targetMachine: null,
  };
}

function state(records: ChangeRow[], overrides: Partial<ViewState> = {}): ViewState {
  return {
    screen: "list",
    watcher: { status: "off" },
    delegationPaused: false,
    delegationPauseRunning: false,
    logLines: [],
    logDate: "2026-11-25",
    logExists: false,
    logReturn: "list",
    settingsReturn: "list",
    settingsRow: 0,
    logScroll: 0,
    records,
    showAll: false,
    filter: "",
    filterEditing: false,
    selectedId: visibleRows({ records, showAll: false, filter: "" } as ViewState)[0]?.id ?? null,
    documentKind: "spec",
    documentText: "",
    documentFor: null,
    scroll: 0,
    raw: false,
    pan: 0,
    layout: "single",
    width: 90,
    height: 30,
    color: false,
    ...overrides,
  };
}

function reviewRecord(change: string, overrides: Partial<ReviewRecord> = {}): ReviewRecord {
  return {
    repository: "demo",
    change,
    commit: COMMIT,
    merge_base: "c".repeat(40),
    base: "main",
    axes: ["spec", "standards"],
    started_at: "2026-11-25T10:00:00.000Z",
    uncommitted_changes: false,
    ...overrides,
  };
}

function axisText(axis: string, verdict: string, findings: string[] = []): string {
  const list = findings.length ? findings.map((item) => `- ${item}`).join("\n") : "- None.";
  return `---\naxis: ${axis}\ncommit: ${COMMIT}\nverdict: ${verdict}\n---\n\n## Findings\n\n${list}\n\n## Notes\n\n- None.\n`;
}

async function seedReview(temporary: string, change: string, axes: Record<string, string>): Promise<string> {
  const prepared = prepareReviewFolder(temporary, reviewRecord(change));
  assert.equal(prepared.ok, true);
  const folder = (prepared as { folder: string }).folder;
  for (const [axis, text] of Object.entries(axes)) await writeFile(join(folder, `${axis}.md`), text);
  return folder;
}

async function withTemporary(body: (temporary: string) => Promise<void>): Promise<void> {
  const temporary = await mkdtemp(join(tmpdir(), "bridge-view-review-"));
  try {
    await body(temporary);
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
}

async function loaded(temporary: string, changes: Change[]): Promise<ViewState> {
  const source = viewSource(createInMemoryLogbook({ changes }), temporary);
  return applyLoad(state([]), await loadRows(source, []));
}

test("a reviewed change shows its latest verdict, and an unreviewed change shows none", async () => {
  await withTemporary(async (temporary) => {
    await seedReview(temporary, "NBR-0001", {
      spec: axisText("spec", "clean"),
      standards: axisText("standards", "clean"),
    });
    await seedReview(temporary, "NBR-0002", {
      spec: axisText("spec", "clean"),
      standards: axisText("standards", "findings", ["`a.ts:1` breaks rule III (CONSTITUTION.md)"]),
    });
    await seedReview(temporary, "NBR-0003", { spec: axisText("spec", "clean") });
    const current = await loaded(temporary, [
      listed("NBR-0001", "first"),
      listed("NBR-0002", "second"),
      listed("NBR-0003", "third"),
      listed("NBR-0004", "fourth"),
    ]);
    const verdicts = Object.fromEntries(current.records.map((row) => [row.id, row.review?.verdict]));
    assert.deepEqual(verdicts, {
      "NBR-0001": "clean",
      "NBR-0002": "findings",
      "NBR-0003": "incomplete",
      "NBR-0004": undefined,
    });
    const rows = Object.fromEntries(
      current.records.map((row) => [row.id, changeRowLines(row, undefined, 80, false)[0]]),
    );
    assert.match(rows["NBR-0001"], /\[review clean\]/);
    assert.match(rows["NBR-0002"], /\[review findings\]/);
    assert.match(rows["NBR-0003"], /\[review incomplete\]/);
    assert.doesNotMatch(rows["NBR-0004"], /review/);
    const card = cardLines(
      current.records.find((row) => row.id === "NBR-0002"),
      80,
    )
      .map(plain)
      .join("\n");
    assert.match(card, /Review +findings at aaaaaaa/);
  });
});

test("an unrecorded change shows the verdict of its review, and the review folder is no change", async () => {
  await withTemporary(async (temporary) => {
    const folder = join(temporary, "nautilus-bridge", "demo", "sample");
    await mkdir(folder, { recursive: true });
    for (const name of ["spec", "plan", "tasks"])
      await writeFile(join(folder, `${name}.md`), "---\nstatus: approved\n---\n");
    await seedReview(temporary, "sample", {
      spec: axisText("spec", "clean"),
      standards: axisText("standards", "clean"),
    });
    assert.deepEqual(
      (await loadUnrecorded(temporary)).map((row) => row.id),
      ["demo/sample"],
    );
    const current = await loaded(temporary, []);
    assert.deepEqual(
      current.records.map((row) => [row.id, row.review?.verdict]),
      [["demo/sample", "clean"]],
    );
  });
});

test("v opens the axis files of the latest review in the document view", async () => {
  await withTemporary(async (temporary) => {
    await seedReview(temporary, "NBR-0001", {
      spec: axisText("spec", "findings", ["`src/a.ts:3` misses R2 (spec R2)"]),
      standards: axisText("standards", "clean"),
    });
    const changes = [listed("NBR-0001", "first")];
    const source = viewSource(createInMemoryLogbook({ changes }), temporary);
    let current = applyLoad(state([]), await loadRows(source, []));
    const { state: next, effect } = handleKey(current, "v");
    assert.deepEqual(effect, { type: "load-document", changeId: "NBR-0001", documentKind: "review" });
    assert.equal(next.screen, "reader");
    const row = next.records[0];
    const document = await source.readDocument(row, "review");
    assert.match(document.text ?? "", /^# Review: findings/);
    assert.match(document.text ?? "", /# Spec: findings[\s\S]*`src\/a\.ts:3` misses R2/);
    assert.match(document.text ?? "", /# Standards: clean/);
    current = { ...next, documentText: document.text, documentFor: "NBR-0001" };
    const shown = render(current).join("\n");
    assert.match(shown, /spec plan tasks \[review\]/);
    assert.match(shown, /Review: findings/);
    assert.match(shown, /src\/a\.ts:3/);
  });
});

test("a change without a review opens a note instead of axis files", async () => {
  await withTemporary(async (temporary) => {
    const changes = [listed("NBR-0001", "first")];
    const source = viewSource(createInMemoryLogbook({ changes }), temporary);
    const current = applyLoad(state([]), await loadRows(source, []));
    const { state: next } = handleKey(current, "v");
    const document = await source.readDocument(next.records[0], "review");
    assert.equal(document.text, null);
    const shown = render({ ...next, documentText: null, documentFor: "NBR-0001" }).join("\n");
    assert.match(shown, /This change has no review/);
  });
});

test("the reader help lines name the review key", async () => {
  const records: ChangeRow[] = [
    {
      id: "NBR-0001",
      repository: "demo",
      slug: "first",
      ticket: null,
      statuses: { spec: "approved", plan: "approved", tasks: "approved" },
      blockedBy: [],
      source: { type: "recorded" },
    },
  ];
  const wide = render(state(records, { width: 160, layout: "split", screen: "reader" }));
  assert.match(wide.at(-1) ?? "", /v review/);
  const single = render(state(records, { width: 100, layout: "split", screen: "reader" }));
  assert.match(single.at(-1) ?? "", /v review/);
});
