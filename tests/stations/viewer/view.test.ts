import assert from "node:assert/strict";
import { chmod, mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  applyDocumentLoad,
  applyLoad,
  applyRefresh,
  handleKey,
  loadRecorded,
  loadRows,
  loadUnrecorded,
  runViewer,
  startupProblem,
  renderList,
  renderReader,
  visibleRows,
  viewSource,
  type ChangeRow,
  type ViewerOptions,
  type ViewSource,
  type ViewState,
} from "../../../src/stations/viewer/view.ts";
import type { Change, LogbookDocument } from "../../../src/shared/logbook.ts";
import { createInMemoryLogbook } from "../../shared/in-memory-logbook.ts";

const LOGBOOK = "/work/nautilus-logbook";

function record(options: {
  id: string;
  repository: string;
  slug: string;
  ticket?: string | null;
  spec?: string;
  plan?: string;
  tasks?: string;
  blockedBy?: Array<{ id: string; reason: string }>;
}): ChangeRow {
  return {
    id: options.id,
    ticket: options.ticket ?? null,
    repository: options.repository,
    slug: options.slug,
    statuses: {
      spec: options.spec ?? "approved",
      plan: options.plan ?? "approved",
      tasks: options.tasks ?? "draft",
    },
    blockedBy: options.blockedBy ?? [],
    source: { type: "recorded" },
  };
}

function unrecorded(options: {
  repository: string;
  slug: string;
  spec?: string;
  plan?: string;
  tasks?: string;
}): ChangeRow {
  return {
    id: `${options.repository}/${options.slug}`,
    ticket: null,
    repository: options.repository,
    slug: options.slug,
    statuses: {
      spec: options.spec ?? "draft",
      plan: options.plan ?? "missing",
      tasks: options.tasks ?? "missing",
    },
    blockedBy: [],
    source: { type: "unrecorded", folder: `/tmp/nautilus-bridge/${options.repository}/${options.slug}` },
  };
}

function state(overrides: Partial<ViewState> = {}): ViewState {
  const records = overrides.records ?? [];
  return {
    screen: "list",
    records,
    showAll: false,
    filter: "",
    filterEditing: false,
    selectedId: visibleRows({ records, showAll: false, filter: "" } as ViewState)[0]?.id ?? null,
    documentKind: "spec",
    documentText: "",
    scroll: 0,
    width: 80,
    height: 12,
    color: false,
    ...overrides,
  };
}

function plain(text: string): string {
  return text.replace(/\u001b\[[0-9;]*m/g, "");
}

test("an empty Logbook shows the empty list state", () => {
  const lines = renderList(state()).map(plain);
  assert.match(lines.join("\n"), /No changes match\./);
  assert.match(lines.at(-1) ?? "", /q/);
});

test("visible rows group by repository and sort by change ID", () => {
  const records = [
    record({ id: "NBR-0002", repository: "zeta", slug: "second" }),
    record({ id: "NCH-0002", repository: "alpha", slug: "second" }),
    record({ id: "NBR-0001", repository: "zeta", slug: "first" }),
    record({ id: "NCH-0001", repository: "alpha", slug: "first" }),
  ];
  assert.deepEqual(
    visibleRows(state({ records })).map(({ repository, id }) => `${repository}/${id}`),
    ["alpha/NCH-0001", "alpha/NCH-0002", "zeta/NBR-0001", "zeta/NBR-0002"],
  );
});

test("open rows hide done and abandoned specifications until toggled", () => {
  const records = [
    record({ id: "NBR-0001", repository: "repo", slug: "open", spec: "approved" }),
    record({ id: "NBR-0002", repository: "repo", slug: "done", spec: "done" }),
    record({ id: "NBR-0003", repository: "repo", slug: "abandoned", spec: "abandoned" }),
  ];
  const initial = state({ records });
  assert.deepEqual(visibleRows(initial).map(({ id }) => id), ["NBR-0001"]);
  const toggled = handleKey(initial, "a").state;
  assert.equal(toggled.showAll, true);
  assert.deepEqual(visibleRows(toggled).map(({ id }) => id), ["NBR-0001", "NBR-0002", "NBR-0003"]);
  assert.deepEqual(visibleRows(handleKey(toggled, "a").state).map(({ id }) => id), ["NBR-0001"]);
  const selectedClosed = state({ records, showAll: true, selectedId: "NBR-0003" });
  assert.equal(handleKey(selectedClosed, "a").state.selectedId, "NBR-0001");
});

test("the filter matches ID, slug, repository, and ticket without case sensitivity", () => {
  const records = [
    record({ id: "NBR-0001", repository: "orchid", slug: "warm-start", ticket: "ABC-12345" }),
    record({ id: "NCH-0002", repository: "coral", slug: "fast-path", ticket: "OPS-88" }),
  ];
  for (const [filter, expected] of [
    ["nbr-0001", "NBR-0001"],
    ["WARM", "NBR-0001"],
    ["ORCHID", "NBR-0001"],
    ["abc-12345", "NBR-0001"],
    ["fast-path", "NCH-0002"],
  ]) {
    assert.deepEqual(visibleRows(state({ records, filter })).map(({ id }) => id), [expected]);
  }
});

test("slash edits a filter, Enter keeps it, and Escape clears it", () => {
  const records = [
    record({ id: "NBR-0001", repository: "repo", slug: "first" }),
    record({ id: "NBR-0002", repository: "repo", slug: "second" }),
  ];
  let current = handleKey(state({ records }), "/").state;
  assert.equal(current.filterEditing, true);
  for (const character of "SECOND") current = handleKey(current, character).state;
  current = handleKey(current, "enter").state;
  assert.equal(current.filterEditing, false);
  assert.equal(current.filter, "SECOND");
  assert.deepEqual(visibleRows(current).map(({ id }) => id), ["NBR-0002"]);
  current = handleKey(current, "escape").state;
  assert.equal(current.filter, "");
  assert.equal(current.filterEditing, false);
  assert.equal(visibleRows(current).length, 2);
});

test("list navigation stops at both ends and Enter and q return effects", () => {
  const records = [
    record({ id: "NBR-0001", repository: "repo", slug: "first" }),
    record({ id: "NBR-0002", repository: "repo", slug: "second" }),
  ];
  let current = state({ records, selectedId: "NBR-0001" });
  assert.equal(handleKey(current, "up").state.selectedId, "NBR-0001");
  current = handleKey(current, "j").state;
  assert.equal(current.selectedId, "NBR-0002");
  assert.equal(handleKey(current, "down").state.selectedId, "NBR-0002");
  current = handleKey(current, "k").state;
  assert.equal(current.selectedId, "NBR-0001");
  const opened = handleKey(current, "enter");
  assert.equal(opened.state.screen, "reader");
  assert.deepEqual(opened.effect, { type: "load-document", changeId: "NBR-0001", documentKind: "spec" });
  assert.deepEqual(handleKey(current, "q").effect, { type: "quit" });
});

test("reader keys switch documents, scroll, and return to the same selection", () => {
  const current = state({
    screen: "reader",
    selectedId: "NBR-0001",
    documentText: Array.from({ length: 60 }, (_, index) => `Line ${index + 1}`).join("\n"),
    height: 8,
  });
  for (const [key, documentKind] of [["1", "spec"], ["2", "plan"], ["3", "tasks"]] as const) {
    const result = handleKey(current, key);
    assert.equal(result.state.documentKind, documentKind);
    assert.deepEqual(result.effect, { type: "load-document", changeId: "NBR-0001", documentKind });
  }
  assert.equal(handleKey(current, "down").state.scroll, 1);
  assert.equal(handleKey(current, "j").state.scroll, 1);
  assert.equal(handleKey(current, "k").state.scroll, 0);
  assert.ok(handleKey(current, "pagedown").state.scroll > 0);
  assert.equal(handleKey({ ...current, scroll: 5 }, "pageup").state.scroll, 0);
  assert.equal(handleKey({ ...current, scroll: 5 }, "g").state.scroll, 0);
  const last = handleKey(current, "G").state;
  assert.ok(last.scroll > 0);
  assert.equal(handleKey(last, "G").state.scroll, last.scroll);
  for (const key of ["escape", "q"]) {
    const result = handleKey(current, key);
    assert.equal(result.state.screen, "list");
    assert.equal(result.state.selectedId, "NBR-0001");
  }
});

test("list rows use full, short, and narrow layouts at 80, 50, and 30 columns", () => {
  const records = [record({ id: "NBR-0001", repository: "repo", slug: "sample-change", ticket: "ABC-12345" })];
  const full = plain(renderList(state({ records, height: 8, width: 80 })).join("\n"));
  assert.match(full, /NBR-0001/);
  assert.match(full, /sample-change/);
  assert.match(full, /ABC-12345/);
  assert.match(full, /spec=approved/);
  assert.match(full, /plan=approved/);
  assert.match(full, /tasks=draft/);

  const medium = plain(renderList(state({ records, height: 8, width: 60 })).join("\n"));
  assert.match(medium, /NBR-0001/);
  assert.match(medium, /sample-change/);
  assert.match(medium, /ABC-12345/);
  assert.match(medium, /spec=approved/);
  assert.match(medium, /plan=approved/);
  assert.match(medium, /tasks=draft/);

  const short = plain(renderList(state({ records, height: 8, width: 50 })).join("\n"));
  assert.match(short, /NBR-0001/);
  assert.match(short, /spec=approved/);
  assert.doesNotMatch(short, /sample-change|ABC-12345|plan=|tasks=/);

  const narrowLines = renderList(state({ records, height: 8, width: 30 })).map(plain);
  assert.match(narrowLines.join("\n"), /Pane too narrow/);
  assert.match(narrowLines.at(-1) ?? "", /q/);
});

test("reader wraps long lines, styles frontmatter and headings, and shows missing text", () => {
  const documentText = "---\nstatus: approved\n---\n\n# Heading\nA long line that must wrap at the pane width.";
  const styled = renderReader(state({
    screen: "reader",
    documentText,
    width: 16,
    height: 14,
    color: true,
  })).join("\n");
  const visible = plain(styled);
  assert.match(visible, /A long line that/);
  assert.match(visible, /must wrap at th/);
  assert.match(visible, /e pane width\./);
  assert.match(styled, /\u001b\[2m/);
  assert.match(styled, /\u001b\[1m/);

  const unstyled = renderReader(state({ screen: "reader", documentText, width: 16, color: false })).join("\n");
  assert.doesNotMatch(unstyled, /\u001b\[[0-9;]*m/);
  const missing = plain(renderReader(state({ screen: "reader", documentText: null })).join("\n"));
  assert.match(missing, /spec\.md does not exist yet/);
});

test("both screens keep their help line last and name the current screen keys", () => {
  const records = [record({ id: "NBR-0001", repository: "repo", slug: "sample" })];
  const list = plain(renderList(state({ records })).at(-1) ?? "");
  assert.match(list, /j|k|↑|↓/);
  assert.match(list, /enter/i);
  assert.match(list, /q/);
  const reader = plain(renderReader(state({ screen: "reader", documentText: "# Heading" })).at(-1) ?? "");
  assert.match(reader, /1|2|3/);
  assert.match(reader, /PgUp|PgDn|g|G/);
  assert.match(reader, /q|Esc/i);
});

test("refresh keeps selection by ID, chooses the nearest row, and resets scroll only on text change", () => {
  const records = [
    record({ id: "NBR-0001", repository: "repo", slug: "first" }),
    record({ id: "NBR-0002", repository: "repo", slug: "second" }),
    record({ id: "NBR-0003", repository: "repo", slug: "third" }),
  ];
  const current = state({ records, screen: "reader", selectedId: "NBR-0002", documentText: "same", scroll: 4 });
  const kept = applyRefresh(current, [...records]);
  assert.equal(kept.selectedId, "NBR-0002");
  assert.equal(kept.scroll, 4);
  const changedText = applyRefresh(current, [...records], "changed");
  assert.equal(changedText.scroll, 0);

  const removed = applyRefresh(current, [records[0], records[2]]);
  assert.equal(removed.selectedId, "NBR-0003");
  assert.equal(removed.scroll, 4);
});

test("unrecorded rows follow the recorded rows in an Unrecorded section, sorted by repository and slug", () => {
  const records = [
    unrecorded({ repository: "zeta", slug: "alpha" }),
    record({ id: "NBR-0001", repository: "zeta", slug: "first" }),
    unrecorded({ repository: "demo", slug: "second", spec: "approved", plan: "draft" }),
    unrecorded({ repository: "demo", slug: "first", spec: "approved", plan: "approved", tasks: "draft" }),
    record({ id: "NCH-0001", repository: "alpha", slug: "first" }),
  ];
  const current = state({ records, height: 20 });
  assert.deepEqual(
    visibleRows(current).map(({ id }) => id),
    ["NCH-0001", "NBR-0001", "demo/first", "demo/second", "zeta/alpha"],
  );
  const lines = renderList(current).map(plain).map((line) => line.trimEnd());
  assert.match(lines[0], /Logbook · 5 changes/);
  const section = lines.indexOf("Unrecorded");
  assert.ok(section > lines.findIndex((line) => line.includes("NBR-0001")));
  assert.deepEqual(lines.slice(section, section + 4), [
    "Unrecorded",
    "  demo/first  spec=approved plan=approved tasks=draft",
    "  demo/second  spec=approved plan=draft tasks=missing",
    "  zeta/alpha  spec=draft plan=missing tasks=missing",
  ]);
  const short = plain(renderList({ ...current, width: 50 }).join("\n"));
  assert.match(short, /demo\/first {2}spec=approved/);
});

test("without unrecorded rows the list has no Unrecorded section", () => {
  const records = [record({ id: "NBR-0001", repository: "repo", slug: "first" })];
  assert.doesNotMatch(plain(renderList(state({ records })).join("\n")), /Unrecorded/);
});

test("the filter matches the repository and slug of unrecorded rows", () => {
  const records = [
    record({ id: "NBR-0001", repository: "orchid", slug: "warm-start" }),
    unrecorded({ repository: "coral", slug: "fast-path" }),
    unrecorded({ repository: "orchid", slug: "cold-start" }),
  ];
  for (const [filter, expected] of [
    ["CORAL", ["coral/fast-path"]],
    ["fast", ["coral/fast-path"]],
    ["orchid", ["NBR-0001", "orchid/cold-start"]],
    ["cold-start", ["orchid/cold-start"]],
    ["coral/fast", ["coral/fast-path"]],
  ] as const) {
    assert.deepEqual(visibleRows(state({ records, filter })).map(({ id }) => id), expected);
  }
  const lines = plain(renderList(state({ records, filter: "warm" })).join("\n"));
  assert.doesNotMatch(lines, /Unrecorded/);
});

test("the open/all toggle hides and shows done and abandoned unrecorded rows", () => {
  const records = [
    unrecorded({ repository: "demo", slug: "open" }),
    unrecorded({ repository: "demo", slug: "done", spec: "done" }),
    unrecorded({ repository: "demo", slug: "abandoned", spec: "abandoned" }),
  ];
  const initial = state({ records });
  assert.deepEqual(visibleRows(initial).map(({ id }) => id), ["demo/open"]);
  const toggled = handleKey(initial, "a").state;
  assert.deepEqual(visibleRows(toggled).map(({ id }) => id), ["demo/abandoned", "demo/done", "demo/open"]);
  assert.deepEqual(visibleRows(handleKey(toggled, "a").state).map(({ id }) => id), ["demo/open"]);
});

test("moving the selection crosses from recorded to unrecorded rows in display order", () => {
  const records = [
    unrecorded({ repository: "alpha", slug: "draft" }),
    record({ id: "NBR-0001", repository: "zeta", slug: "first" }),
  ];
  let current = state({ records });
  assert.equal(current.selectedId, "NBR-0001");
  current = handleKey(current, "j").state;
  assert.equal(current.selectedId, "alpha/draft");
  assert.equal(handleKey(current, "j").state.selectedId, "alpha/draft");
  assert.equal(handleKey(current, "k").state.selectedId, "NBR-0001");
  const opened = handleKey(current, "enter");
  assert.deepEqual(opened.effect, { type: "load-document", changeId: "alpha/draft", documentKind: "spec" });
  const header = plain(renderReader({ ...opened.state, documentText: "# Spec" })[0]);
  assert.match(header, /^alpha\/draft · spec\.md/);
});

function listed(id: string, repository: string, slug: string): Change {
  return {
    id,
    repository,
    slug,
    ticket: null,
    remote: null,
    branch: null,
    documents: { spec: "approved", plan: "draft", tasks: "missing" },
    mergeRequest: null,
    mergeRequestStatus: null,
    prerequisites: [],
    queued: false,
    claimedBy: null,
    harnessType: null,
  };
}

test("the recorded loader reads changes through the in-memory Logbook", async () => {
  const logbook = createInMemoryLogbook({ changes: [listed("NBR-0001", "demo", "first")] });
  const rows = await loadRecorded(logbook);
  assert.deepEqual(logbook.calls, [{ operation: "list" }]);
  assert.deepEqual(rows, [{
    id: "NBR-0001",
    repository: "demo",
    slug: "first",
    ticket: null,
    statuses: { spec: "approved", plan: "draft", tasks: "missing" },
    mergeRequestStatus: null,
    blockedBy: [],
    queued: false,
    claimedBy: null,
    harnessType: null,
    branch: null,
    source: { type: "recorded" },
  }]);
});

test("a recorded row shows its merge request status at 60 columns or more", async () => {
  const open = { ...listed("NBR-0001", "demo", "first"), mergeRequestStatus: "open" };
  const none = listed("NBR-0002", "demo", "second");
  const logbook = createInMemoryLogbook({ changes: [open, none] });
  const records = [
    ...await loadRecorded(logbook),
    unrecorded({ repository: "demo", slug: "third" }),
  ];
  const lines = renderList(state({ records, showAll: true, height: 12, width: 80 })).map((line) => plain(line).trimEnd());
  assert.ok(lines.includes("> NBR-0001 first  spec=approved plan=draft tasks=missing  mr=open"), lines.join("\n"));
  assert.ok(lines.includes("  NBR-0002 second  spec=approved plan=draft tasks=missing  mr=-"), lines.join("\n"));
  assert.ok(lines.includes("  demo/third  spec=draft plan=missing tasks=missing"), lines.join("\n"));
  // At 60 columns the row wraps, and the status line keeps the column.
  const wrapped = renderList(state({ records, showAll: true, height: 12, width: 60 })).map((line) => plain(line).trimEnd());
  assert.ok(wrapped.includes("  spec=approved plan=draft tasks=missing  mr=-"), wrapped.join("\n"));
  assert.ok(wrapped.includes("  demo/third  spec=draft plan=missing tasks=missing"), wrapped.join("\n"));
  const short = plain(renderList(state({ records, showAll: true, height: 12, width: 50 })).join("\n"));
  assert.match(short, /> NBR-0001 {2}spec=approved +\n/);
  assert.doesNotMatch(short, /mr=/);
});

test("blocked rows show the marker before mr only for open recorded changes at 60 columns", async () => {
  const prerequisites = [{ id: "NLO-0011", status: "approved" }];
  const blockedOpen = {
    ...listed("NBR-0010", "demo", "blocked"),
    prerequisites,
    mergeRequestStatus: "open",
  };
  const unblockedOpen = { ...listed("NBR-0011", "demo", "unblocked"), mergeRequestStatus: "open" };
  const blockedDone = {
    ...listed("NBR-0012", "demo", "done"),
    prerequisites,
    mergeRequestStatus: "merged",
    documents: { spec: "done", plan: "draft", tasks: "missing" },
  };
  const blockedAbandoned = {
    ...listed("NBR-0013", "demo", "abandoned"),
    prerequisites,
    mergeRequestStatus: "closed",
    documents: { spec: "abandoned", plan: "draft", tasks: "missing" },
  };
  const logbook = createInMemoryLogbook({ changes: [blockedOpen, unblockedOpen, blockedDone, blockedAbandoned] });
  const records = [
    ...await loadRecorded(logbook),
    unrecorded({ repository: "demo", slug: "unrecorded" }),
  ];
  const lines = renderList(state({ records, showAll: true, height: 16, width: 60 })).map((line) => plain(line).trimEnd());
  const blockedRow = lines.findIndex((line) => line.includes("NBR-0010 blocked"));
  const blockedMarker = lines.findIndex((line) => line.includes("spec=approved plan=draft tasks=missing  blocked"));
  const blockedMergeRequest = lines.findIndex((line) => line.trim() === "mr=open");
  assert.ok(blockedRow >= 0 && blockedMarker > blockedRow && blockedMergeRequest > blockedMarker, lines.join("\n"));
  assert.ok(lines.includes("  spec=approved plan=draft tasks=missing  mr=open"), lines.join("\n"));
  const unblockedRow = lines.findIndex((line) => line.includes("NBR-0011 unblocked"));
  const doneRow = lines.findIndex((line) => line.includes("NBR-0012 done"));
  const abandonedRow = lines.findIndex((line) => line.includes("NBR-0013 abandoned"));
  const unrecordedRow = lines.findIndex((line) => line.includes("demo/unrecorded"));
  assert.doesNotMatch(lines.slice(unblockedRow, doneRow).join("\n"), /\bblocked\b/);
  assert.doesNotMatch(lines.slice(doneRow, abandonedRow).join("\n"), /\bblocked\b/);
  assert.doesNotMatch(lines.slice(abandonedRow, unrecordedRow).join("\n"), /\bblocked\b/);
  assert.doesNotMatch(lines.slice(unrecordedRow).join("\n"), /\bblocked\b/);

  const short = plain(renderList(state({ records, showAll: true, height: 16, width: 50 })).join("\n"));
  assert.doesNotMatch(short, /\bblocked\b|mr=/);
});

test("queued and claimed rows show their marker after blocked and before mr at 60 columns", async () => {
  const queuedOpen = { ...listed("NBR-0020", "demo", "queued"), queued: true, branch: "feat/q", harnessType: "pi" };
  const claimedOpen = {
    ...listed("NBR-0021", "demo", "claimed"),
    queued: true,
    claimedBy: "laptop-1",
    branch: "feat/c",
    mergeRequestStatus: "open",
  };
  const blockedQueued = {
    ...listed("NBR-0022", "demo", "blocked-queued"),
    queued: true,
    prerequisites: [{ id: "NLO-0011", status: "approved" }],
  };
  const claimedDone = {
    ...listed("NBR-0023", "demo", "done"),
    queued: true,
    claimedBy: "laptop-1",
    documents: { spec: "done", plan: "approved", tasks: "approved" },
  };
  const queuedAbandoned = {
    ...listed("NBR-0024", "demo", "abandoned"),
    queued: true,
    documents: { spec: "abandoned", plan: "approved", tasks: "approved" },
  };
  const logbook = createInMemoryLogbook({ changes: [queuedOpen, claimedOpen, blockedQueued, claimedDone, queuedAbandoned] });
  const records = [...await loadRecorded(logbook), unrecorded({ repository: "demo", slug: "unrecorded" })];
  const lines = renderList(state({ records, showAll: true, height: 20, width: 100 })).map((line) => plain(line).trimEnd());
  assert.ok(lines.includes("> NBR-0020 queued  spec=approved plan=draft tasks=missing  queued  mr=-"), lines.join("\n"));
  assert.ok(lines.includes("  NBR-0021 claimed  spec=approved plan=draft tasks=missing  @laptop-1  mr=open"), lines.join("\n"));
  assert.ok(lines.includes("  NBR-0022 blocked-queued  spec=approved plan=draft tasks=missing  blocked  queued  mr=-"), lines.join("\n"));
  assert.ok(lines.includes("  NBR-0023 done  spec=done plan=approved tasks=approved  mr=-"), lines.join("\n"));
  assert.ok(lines.includes("  NBR-0024 abandoned  spec=abandoned plan=approved tasks=approved  mr=-"), lines.join("\n"));
  assert.ok(lines.includes("  demo/unrecorded  spec=draft plan=missing tasks=missing"), lines.join("\n"));

  const wrapped = renderList(state({ records, showAll: true, height: 30, width: 60 })).map((line) => plain(line).trimEnd());
  assert.ok(wrapped.includes("  spec=approved plan=draft tasks=missing  @laptop-1"), wrapped.join("\n"));
  assert.ok(wrapped.includes("  spec=approved plan=draft tasks=missing  blocked  queued"), wrapped.join("\n"));

  const short = plain(renderList(state({ records, showAll: true, height: 20, width: 50 })).join("\n"));
  assert.doesNotMatch(short, /\bqueued\b +|@laptop-1|mr=/);
  assert.match(short, /NBR-0020 {2}spec=approved +\n/);
});

test("the reader shows a queued or claimed line below the Blocked by line", async () => {
  const logbook = createInMemoryLogbook({ changes: [
    { ...listed("NBR-0020", "demo", "queued"), queued: true, branch: "feat/q", harnessType: "claude", prerequisites: [{ id: "NLO-0011", status: "approved" }] },
    { ...listed("NBR-0021", "demo", "claimed"), queued: true, claimedBy: "laptop-1", branch: "feat/c", harnessType: "pi" },
    { ...listed("NBR-0022", "demo", "plain") },
  ] });
  const records = await loadRecorded(logbook);
  const reader = (id: string) => plain(renderReader(state({
    screen: "reader", records, selectedId: id, documentText: "# Document", width: 100,
  })).join("\n")).split("\n").map((line) => line.trimEnd());
  const queued = reader("NBR-0020");
  assert.equal(queued[1], "Blocked by NLO-0011 (approved)");
  assert.equal(queued[2], "Queued: branch feat/q, harness type claude");
  assert.equal(reader("NBR-0021")[1], "Claimed by laptop-1, branch feat/c");
  assert.doesNotMatch(reader("NBR-0022").join("\n"), /Queued:|Claimed by/);
});

test("the reader shows blocking prerequisites and drops the line after refresh", async () => {
  const prerequisites = [
    { id: "NLO-0011", status: "approved" },
    { id: "NCH-0009", status: "abandoned" },
    { id: "NBR-0099", status: null },
  ];
  const blockedLogbook = createInMemoryLogbook({ changes: [{
    ...listed("NBR-0023", "demo", "prerequisite-gate"),
    prerequisites,
  }] });
  const [blocked] = await loadRecorded(blockedLogbook);
  const current = state({
    screen: "reader",
    records: [blocked],
    selectedId: blocked.id,
    documentText: "# Document",
  });
  const readerLines = plain(renderReader(current).join("\n")).split("\n");
  const blockedHeader = readerLines.slice(1, 3).map((line) => line.trim()).join("");
  assert.equal(blockedHeader, "Blocked by NLO-0011 (approved), NCH-0009 (abandoned), NBR-0099 (not in the Logbook)");

  const unblockedLogbook = createInMemoryLogbook({ changes: [{
    ...listed("NBR-0023", "demo", "prerequisite-gate"),
    prerequisites: prerequisites.map(({ id }) => ({ id, status: "done" })),
  }] });
  const [unblocked] = await loadRecorded(unblockedLogbook);
  const refreshed = applyRefresh(current, [unblocked]);
  assert.doesNotMatch(plain(renderReader(refreshed).join("\n")), /Blocked by/);
  assert.doesNotMatch(plain(renderList(refreshed).join("\n")), /\bblocked\b/);
});

test("the recorded loader ignores deprecated paths and drops entries without statuses", async () => {
  const outside = Object.assign(listed("NBR-0002", "demo", "outside"), { path: "../x" });
  const absolute = Object.assign(listed("NBR-0003", "demo", "absolute"), { path: "/etc" });
  const incomplete = {
    ...listed("NBR-0004", "demo", "incomplete"),
    documents: { spec: "approved", plan: "draft", tasks: undefined },
  };
  const logbook = createInMemoryLogbook({ changes: [listed("NBR-0001", "demo", "first"), outside, absolute, incomplete] });
  assert.equal(outside.path, "../x");
  assert.deepEqual((await loadRecorded(logbook)).map(({ id }) => id), ["NBR-0001", "NBR-0002", "NBR-0003"]);
});

test("the recorded loader reports Logbook list failures", async () => {
  const logbook = createInMemoryLogbook({ changes: [listed("NBR-0001", "demo", "first")] });
  logbook.failures.list = "Logbook list failed: boom";
  await assert.rejects(loadRecorded(logbook), /Logbook list failed: boom/);
});

test("a failing or invalid Logbook list keeps the last rows, shows the error, and recovers", async () => {
  const logbook = createInMemoryLogbook({ changes: [listed("NBR-0001", "demo", "first")] });
  let unrecordedRows = [unrecorded({ repository: "demo", slug: "draft" })];
  const source: ViewSource = {
    recorded: () => loadRecorded(logbook),
    unrecorded: async () => unrecordedRows,
    readDocument: async () => ({ text: null }),
  };
  const refresh = async (current: ViewState) => applyLoad(current, await loadRows(source, current.records));
  const ids = (current: ViewState) => visibleRows(current).map(({ id }) => id);

  let current = await refresh(state());
  assert.deepEqual(ids(current), ["NBR-0001", "demo/draft"]);
  assert.equal(current.error, undefined);

  unrecordedRows = [...unrecordedRows, unrecorded({ repository: "demo", slug: "later" })];
  logbook.failures.list = "Logbook list failed: list exploded";
  current = await refresh(current);
  assert.deepEqual(ids(current), ["NBR-0001", "demo/draft", "demo/later"]);
  assert.match(current.error ?? "", /Logbook list failed: list exploded/);
  assert.match(plain(renderList(current).join("\n")), /Error: Logbook list failed: list exploded/);

  logbook.failures.list = "Logbook list returned invalid JSON";
  current = await refresh(current);
  assert.deepEqual(ids(current), ["NBR-0001", "demo/draft", "demo/later"]);
  assert.match(current.error ?? "", /Logbook list returned invalid JSON/);

  logbook.failures.list = undefined;
  logbook.changes.push(listed("NBR-0002", "demo", "second"));
  current = await refresh(current);
  assert.deepEqual(ids(current), ["NBR-0001", "NBR-0002", "demo/draft", "demo/later"]);
  assert.equal(current.error, undefined);
});

test("a failing unrecorded loader keeps the last unrecorded rows and the recorded rows still load", async () => {
  let fail = false;
  const source: ViewSource = {
    recorded: async () => [record({ id: "NBR-0001", repository: "demo", slug: "first" })],
    unrecorded: async () => {
      if (fail) throw new Error("tmp unreadable");
      return [unrecorded({ repository: "demo", slug: "draft" })];
    },
    readDocument: async () => ({ text: null }),
  };
  let current = applyLoad(state(), await loadRows(source, []));
  fail = true;
  current = applyLoad(current, await loadRows(source, current.records));
  assert.deepEqual(visibleRows(current).map(({ id }) => id), ["NBR-0001", "demo/draft"]);
  assert.equal(current.error, "tmp unreadable");
});

async function temporaryFolder(): Promise<string> {
  return mkdtemp(join(tmpdir(), "bridge-view-test-"));
}

// Writes an unrecorded change; a status of undefined leaves the document out.
async function seedUnrecorded(
  temporary: string,
  id: string,
  documents: Partial<Record<"spec" | "plan" | "tasks", string>>,
): Promise<string> {
  const folder = join(temporary, "nautilus-bridge", ...id.split("/"));
  await mkdir(folder, { recursive: true });
  for (const [name, text] of Object.entries(documents)) await writeFile(join(folder, `${name}.md`), text);
  return folder;
}

const frontmatter = (status: string) => `---\nstatus: ${status}\n---\n\n# Document\n`;

test("the unrecorded loader lists each change folder with the status of its three documents", async () => {
  const temporary = await temporaryFolder();
  try {
    await seedUnrecorded(temporary, "zeta/later", {
      spec: frontmatter("approved"),
      plan: frontmatter("approved"),
      tasks: frontmatter("draft"),
    });
    const folder = await seedUnrecorded(temporary, "demo/sample", {
      spec: frontmatter("approved"),
      plan: "# No frontmatter\n",
    });
    const rows = await loadUnrecorded(temporary);
    const sample = rows.find(({ id }) => id === "demo/sample");
    assert.deepEqual(sample, {
      id: "demo/sample",
      repository: "demo",
      slug: "sample",
      ticket: null,
      statuses: { spec: "approved", plan: "invalid", tasks: "missing" },
      blockedBy: [],
      source: { type: "unrecorded", folder },
    });
    assert.deepEqual(
      visibleRows(state({ records: rows })).map(({ id, statuses }) => `${id} ${statuses.spec}/${statuses.plan}/${statuses.tasks}`),
      ["demo/sample approved/invalid/missing", "zeta/later approved/approved/draft"],
    );
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
});

test("the unrecorded loader gives no rows and no error without a nautilus-bridge folder", async () => {
  const temporary = await temporaryFolder();
  try {
    assert.deepEqual(await loadUnrecorded(temporary), []);
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
});

test("the unrecorded loader skips a linked folder and a change with a linked document", async () => {
  const temporary = await temporaryFolder();
  try {
    const elsewhere = await seedUnrecorded(join(temporary, "elsewhere"), "demo/target", { spec: frontmatter("approved") });
    await seedUnrecorded(temporary, "demo/safe", { spec: frontmatter("draft") });
    await mkdir(join(temporary, "nautilus-bridge", "linked"), { recursive: true });
    await symlink(join(elsewhere, ".."), join(temporary, "nautilus-bridge", "linked", "repository"));
    await symlink(elsewhere, join(temporary, "nautilus-bridge", "demo", "linked-folder"));
    const linkedDocument = await seedUnrecorded(temporary, "demo/linked-spec", {});
    await symlink(join(elsewhere, "spec.md"), join(linkedDocument, "spec.md"));
    assert.deepEqual((await loadUnrecorded(temporary)).map(({ id }) => id), ["demo/safe"]);
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
});

test("the unrecorded loader skips folders and documents of another user", async () => {
  const temporary = await temporaryFolder();
  const getuid = process.getuid;
  try {
    await seedUnrecorded(temporary, "demo/sample", { spec: frontmatter("approved") });
    assert.equal((await loadUnrecorded(temporary)).length, 1);
    const user = getuid?.call(process);
    if (user === undefined) return;
    process.getuid = () => user + 1;
    assert.deepEqual(await loadUnrecorded(temporary), []);
  } finally {
    process.getuid = getuid;
    await rm(temporary, { recursive: true, force: true });
  }
});

test("the reader opens recorded and unrecorded documents with the same keys", async () => {
  const temporary = await temporaryFolder();
  try {
    const id = "NBR-0001";
    await seedUnrecorded(temporary, "demo/draft", { spec: "# Unrecorded spec\n" });
    const document = (body: string): LogbookDocument => ({
      text: `---\nstatus: approved\n---\n\n${body}`,
      body,
      status: "approved",
      frontmatter: { status: "approved" },
    });
    const logbook = createInMemoryLogbook({
      changes: [listed(id, "demo", "first")],
      documents: { [id]: { spec: document("# Recorded spec\n"), plan: document("# Recorded plan\n") } },
    });
    const source = viewSource(logbook, temporary);
    let current = applyLoad(state(), await loadRows(source, []));
    const open = async (key: string) => {
      const { state: next, effect } = handleKey(current, key);
      current = next;
      if (effect?.type !== "load-document") return;
      const row = current.records.find(({ id }) => id === effect.changeId)!;
      const document = await source.readDocument(row, effect.documentKind);
      current = { ...current, documentText: document.text, error: document.error };
    };
    const shown = () => plain(renderReader(current).join("\n"));

    await open("enter");
    assert.match(shown(), /demo\/NBR-0001-first · spec\.md/);
    assert.match(shown(), /# Recorded spec/);
    await open("2");
    assert.match(shown(), /# Recorded plan/);
    logbook.failures.document = "Logbook show --document failed: tasks document is missing";
    await open("3");
    assert.match(shown(), /Error: Logbook show --document failed: tasks document is missing/);
    assert.match(current.error ?? "", /tasks document is missing/);

    await open("q");
    await open("j");
    await open("enter");
    assert.match(shown(), /demo\/draft · spec\.md/);
    assert.match(shown(), /# Unrecorded spec/);
    await open("2");
    assert.match(shown(), /plan\.md does not exist yet/);
    assert.equal(current.error, undefined);
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
});

test("the reader uses the Logbook document operation and reports its error", async () => {
  const temporary = await temporaryFolder();
  try {
    const logbook = createInMemoryLogbook({ changes: [listed("NBR-0002", "demo", "outside")] });
    logbook.failures.document = "Logbook show --document failed: document read failed";
    const source = viewSource(logbook, temporary);
    const [row] = await source.recorded();
    const result = await source.readDocument(row, "spec");
    assert.deepEqual(result, { text: null, error: "Logbook show --document failed: document read failed" });
    assert.deepEqual(logbook.calls, [
      { operation: "list" },
      { operation: "document", changeId: "NBR-0002", document: "spec" },
    ]);
    const reader = state({ records: [row], screen: "reader", selectedId: row.id, error: result.error });
    assert.match(plain(renderReader(reader).join("\n")), /Error: Logbook show --document failed: document read failed/);

    const folder = await seedUnrecorded(temporary, "demo/linked", {});
    await mkdir(join(temporary, "x"), { recursive: true });
    await writeFile(join(temporary, "x", "spec.md"), "secret");
    await symlink(join(temporary, "x", "spec.md"), join(folder, "spec.md"));
    const linked = unrecorded({ repository: "demo", slug: "linked" });
    const unsafe = await source.readDocument({ ...linked, source: { type: "unrecorded", folder } }, "spec");
    assert.equal(unsafe.text, null);
    assert.match(unsafe.error ?? "", /not safe to read: .*spec\.md is a link/);
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
});

// Runs the viewer as if in a terminal, recording what it writes. Raw mode
// would only be set once the screen is drawn.
async function runInTerminal(options: ViewerOptions): Promise<{ code: number; stdout: string; stderr: string; raw: boolean }> {
  const saved = {
    inputTTY: process.stdin.isTTY,
    outputTTY: process.stdout.isTTY,
    setRawMode: process.stdin.setRawMode,
    stdout: process.stdout.write,
    stderr: process.stderr.write,
  };
  let stdout = "";
  let stderr = "";
  let raw = false;
  process.stdin.isTTY = true;
  process.stdout.isTTY = true;
  process.stdin.setRawMode = ((mode: boolean) => {
    raw = mode;
    return process.stdin;
  }) as typeof process.stdin.setRawMode;
  process.stdout.write = ((chunk: string | Uint8Array) => {
    stdout += String(chunk);
    return true;
  }) as typeof process.stdout.write;
  process.stderr.write = ((chunk: string | Uint8Array) => {
    stderr += String(chunk);
    return true;
  }) as typeof process.stderr.write;
  try {
    const code = await runViewer(options);
    return { code, stdout, stderr, raw };
  } finally {
    process.stdin.isTTY = saved.inputTTY;
    process.stdout.isTTY = saved.outputTTY;
    process.stdin.setRawMode = saved.setRawMode;
    process.stdout.write = saved.stdout;
    process.stderr.write = saved.stderr;
  }
}

test("a stale document load is dropped after the selected document changes", () => {
  const current = state({
    screen: "reader",
    records: [record({ id: "NBR-0001", repository: "demo", slug: "first" })],
    selectedId: "NBR-0001",
    documentKind: "plan",
    documentText: "current document",
  });
  const stale = applyDocumentLoad(current, 2, {
    id: 1,
    selectedId: "NBR-0001",
    documentKind: "spec",
  }, { text: "late document" });
  assert.strictEqual(stale, current);
});

test("without the Logbook the viewer exits with code 1, names the path, and draws no screen", async () => {
  const logbookApi = createInMemoryLogbook();
  const result = await runInTerminal({
    logbook: { path: "/nowhere/nautilus-logbook", available: false, overridden: false },
    temporaryDirectory: "/nowhere/tmp",
    logbookApi,
  });
  assert.equal(result.code, 1);
  assert.equal(result.stderr, "The Logbook was not found at /nowhere/nautilus-logbook.\n");
  assert.equal(result.stdout, "");
  assert.equal(result.raw, false);
  assert.deepEqual(logbookApi.calls, []);
});

test("without a Logbook data store the viewer exits with code 1 and draws no screen", async () => {
  const logbookApi = createInMemoryLogbook({ checkResult: {
    ok: false,
    errors: ["changes/ not found; the Logbook has no changes. Set it up with: git init changes"],
    warnings: ["changes/ not found; the Logbook has no changes. Set it up with: git init changes"],
  } });
  const result = await runInTerminal({
    logbook: { path: LOGBOOK, available: true, overridden: false },
    temporaryDirectory: "/nowhere/tmp",
    logbookApi,
  });
  assert.equal(result.code, 1);
  assert.equal(result.stderr, "The Logbook has no changes folder.\n");
  assert.equal(result.stdout, "");
  assert.equal(result.raw, false);
  assert.deepEqual(logbookApi.calls.map(({ operation }) => operation), ["check"]);
});

test("the viewer starts when changes/ is not a Git repository, the Logbook has errors, or check cannot run", async () => {
  const location = { path: LOGBOOK, available: true, overridden: false };
  for (const checkResult of [
    { ok: false, errors: ["changes/ is not a Git repository; approvals cannot be committed. Set it up with: git init changes"], warnings: [] },
    { ok: false, errors: ["invalid change folder name: changes/demo/x"], warnings: [] },
  ]) {
    assert.equal(await startupProblem(location, createInMemoryLogbook({ checkResult })), undefined);
  }
  const unavailable = createInMemoryLogbook();
  unavailable.failures.check = "Logbook check failed";
  assert.equal(await startupProblem(location, unavailable), undefined);
});

test("a changes/ folder that is not a Git repository still shows its changes", async () => {
  const temporary = await temporaryFolder();
  try {
    const logbook = createInMemoryLogbook({
      changes: [listed("NBR-0001", "demo", "first")],
      checkResult: {
        ok: false,
        errors: ["changes/ is not a Git repository; approvals cannot be committed. Set it up with: git init changes"],
        warnings: [],
      },
    });
    assert.equal(await startupProblem({ path: LOGBOOK, available: true, overridden: false }, logbook), undefined);
    const rows = await loadRows(viewSource(logbook, temporary), []);
    const expected = {
      ...record({ id: "NBR-0001", repository: "demo", slug: "first", tasks: "missing", plan: "draft" }),
      mergeRequestStatus: null,
      queued: false,
      claimedBy: null,
      harnessType: null,
      branch: null,
    };
    assert.deepEqual(rows, { records: [expected], errors: [] });
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
});

test("the reader stays on its change when a refresh hides it from the list", () => {
  const records = [
    record({ id: "NBR-0001", repository: "repo", slug: "first" }),
    record({ id: "NBR-0002", repository: "repo", slug: "second" }),
  ];
  const reading = state({ records, screen: "reader", selectedId: "NBR-0002", documentText: "text" });
  const done = [records[0], record({ id: "NBR-0002", repository: "repo", slug: "second", spec: "done" })];
  const refreshed = applyRefresh(reading, done);
  assert.equal(refreshed.selectedId, "NBR-0002");
  const back = handleKey(refreshed, "escape").state;
  assert.equal(back.screen, "list");
  assert.equal(applyRefresh(back, done).selectedId, "NBR-0001");
  assert.equal(applyRefresh(state({ records, selectedId: "NBR-0002" }), done).selectedId, "NBR-0001");
});

test("opening a change or another document clears the previous document and error", () => {
  const records = [record({ id: "NBR-0001", repository: "repo", slug: "first" })];
  const opened = handleKey(state({ records, documentText: "old tasks", error: "old error" }), "enter").state;
  assert.equal(opened.documentText, "");
  assert.equal(opened.error, undefined);
  const switched = handleKey({ ...opened, documentText: "spec text", error: "read error" }, "2").state;
  assert.equal(switched.documentText, "");
  assert.equal(switched.error, undefined);
  assert.doesNotMatch(plain(renderReader(switched).join("\n")), /spec text|does not exist yet/);
});

test("a long or multi-line error stays on one header line within the pane", async () => {
  const records = [record({ id: "NBR-0001", repository: "repo", slug: "first" })];
  const source: ViewSource = {
    recorded: async () => {
      throw new Error(`Logbook list failed: ${"x".repeat(200)}\n    at stack line`);
    },
    unrecorded: async () => [],
    readDocument: async () => ({ text: null }),
  };
  const current = applyLoad(state({ records, height: 8 }), await loadRows(source, records));
  assert.doesNotMatch(current.error ?? "", /\n/);
  const lines = renderList({ ...current, filter: "f".repeat(200) });
  assert.equal(lines.length, 8);
  for (const line of lines) assert.ok(Array.from(plain(line)).length <= 80);
});

test("the unrecorded loader skips a linked nautilus-bridge folder and folders it cannot read", async () => {
  const temporary = await temporaryFolder();
  try {
    const elsewhere = await temporaryFolder();
    try {
      await seedUnrecorded(elsewhere, "demo/sample", { spec: frontmatter("draft") });
      await symlink(join(elsewhere, "nautilus-bridge"), join(temporary, "nautilus-bridge"));
      assert.deepEqual(await loadUnrecorded(temporary), []);
    } finally {
      await rm(elsewhere, { recursive: true, force: true });
    }
    await rm(join(temporary, "nautilus-bridge"));
    await seedUnrecorded(temporary, "demo/sample", { spec: frontmatter("draft") });
    await mkdir(join(temporary, "nautilus-bridge", "closed", "hidden"), { recursive: true });
    await chmod(join(temporary, "nautilus-bridge", "closed"), 0o000);
    try {
      assert.deepEqual((await loadUnrecorded(temporary)).map(({ id }) => id), ["demo/sample"]);
    } finally {
      await chmod(join(temporary, "nautilus-bridge", "closed"), 0o700);
    }
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
});
