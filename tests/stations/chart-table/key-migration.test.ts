import assert from "node:assert/strict";
import test from "node:test";
import type { ChangeSummary, LogbookKeyRecord } from "../../../src/shared/logbook.ts";
import {
  parseKeyMigrationArgs,
  planKeyMigration,
  type ChartsRepository,
} from "../../../src/stations/chart-table/key-migration.ts";

function change(id: string, repository: string, volume: string | null = "work"): ChangeSummary {
  return {
    id, volume, repository, slug: "sample", ticket: null, remote: null, branch: null,
    documents: { spec: "approved", plan: "approved", tasks: "approved" },
    mergeRequest: null, mergeRequestStatus: null, prerequisites: [], queued: false, claimedBy: null,
    harnessType: null, harnessModel: null, reviewRequest: false, targetMachine: null,
  };
}

function keyRecord(repository: string, key: string, volume = "work"): LogbookKeyRecord {
  return { repository, volume, key, ranges: [{ key, first: 1, last: null }] };
}

const MAP = { d3x: "work", nautilus: "private" };

test("plans folder keys, Charts-only keys, mismatches, conflicts, and skips", () => {
  const charts: ChartsRepository[] = [
    { id: "bridge", catalog: "nautilus", key: "NBR" },
    { id: "drifted", catalog: "d3x", key: "NEW" },
    { id: "charts-only", catalog: "d3x", key: "CHO" },
    { id: "taken", catalog: "d3x", key: "REC" },
    { id: "no-key", catalog: "d3x", key: null },
    { id: "recorded", catalog: "nautilus", key: "REC" },
  ];
  const changes = [
    change("NBR-0001", "bridge", "private"),
    change("NBR-0002", "bridge", "private"),
    change("OLD-0001", "drifted"),
    change("BFI-0001", "logbook-only"),
    change("REC-0001", "recorded", "private"),
  ];
  const plan = planKeyMigration(charts, changes, [keyRecord("recorded", "REC", "private")], MAP);

  assert.deepEqual(plan.unmappedCatalogs, []);
  assert.deepEqual(plan.items, [
    { kind: "add-from-folders", repository: "bridge", key: "NBR", volume: "private" },
    { kind: "add-from-folders", repository: "drifted", key: "OLD", volume: "work" },
    { kind: "mismatch", repository: "drifted", key: "OLD", chartsKey: "NEW" },
    { kind: "add-from-folders", repository: "logbook-only", key: "BFI", volume: "work" },
    { kind: "skip", repository: "recorded", key: "REC" },
    { kind: "add-from-charts", repository: "charts-only", key: "CHO", volume: "work", catalog: "d3x" },
    { kind: "conflict", repository: "taken", key: "REC", reason: "recorded already holds REC" },
  ]);
});

test("a Charts key that a planned folder key or an earlier Charts key holds is a conflict", () => {
  const plan = planKeyMigration(
    [
      { id: "first", catalog: "d3x", key: "DUP" },
      { id: "second", catalog: "nautilus", key: "DUP" },
      { id: "late", catalog: "d3x", key: "FLD" },
    ],
    [change("FLD-0001", "folders")],
    [],
    MAP,
  );
  assert.deepEqual(plan.items.map((item) => [item.kind, item.repository]), [
    ["add-from-folders", "folders"],
    ["add-from-charts", "first"],
    ["conflict", "late"],
    ["conflict", "second"],
  ]);
});

test("change folders with several keys or volumes are conflicts, not adds", () => {
  const plan = planKeyMigration(
    [],
    [change("ONE-0001", "keys"), change("TWO-0002", "keys"), change("VOL-0001", "volumes", "work"), change("VOL-0002", "volumes", "private")],
    [],
    MAP,
  );
  assert.deepEqual(plan.items, [
    { kind: "conflict", repository: "keys", key: "ONE", reason: "change folders use several keys (ONE, TWO)" },
    { kind: "conflict", repository: "volumes", key: "VOL", reason: "change folders are not in exactly one volume" },
  ]);
});

test("names every catalog that holds a key to add and has no mapping", () => {
  const plan = planKeyMigration(
    [
      { id: "a", catalog: "odp", key: "AAA" },
      { id: "b", catalog: "setup", key: "BBB" },
      { id: "c", catalog: "setup", key: null },
      { id: "d", catalog: "other", key: "DDD" },
    ],
    [change("DDD-0001", "d")],
    [],
    MAP,
  );
  assert.deepEqual(plan.unmappedCatalogs, ["odp", "setup"]);
});

test("a migrated state plans only skips", () => {
  const charts = [{ id: "bridge", catalog: "nautilus", key: "NBR" }, { id: "charts-only", catalog: "d3x", key: "CHO" }];
  const plan = planKeyMigration(charts, [change("NBR-0001", "bridge")], [keyRecord("bridge", "NBR"), keyRecord("charts-only", "CHO")], {});
  assert.deepEqual(plan, {
    items: [
      { kind: "skip", repository: "bridge", key: "NBR" },
      { kind: "skip", repository: "charts-only", key: "CHO" },
    ],
    unmappedCatalogs: [],
  });
});

test("parses --map and --apply and rejects malformed pairs", () => {
  assert.deepEqual(parseKeyMigrationArgs(["--map", "d3x=work,nautilus=private", "--apply"]), {
    map: { d3x: "work", nautilus: "private" },
    apply: true,
  });
  assert.deepEqual(parseKeyMigrationArgs(["--map", "d3x=work"]), { map: { d3x: "work" }, apply: false });
  assert.equal(parseKeyMigrationArgs(["--help"]), "help");
  for (const args of [
    [],
    ["--map"],
    ["--map", "--apply"],
    ["--map", "d3x"],
    ["--map", "d3x=work,"],
    ["--map", "=work"],
    ["--map", "d3x=work=extra"],
    ["--map", "d3x=work,d3x=private"],
    ["--map", "d3x=work", "--map", "odp=work"],
    ["--map", "d3x=work", "--bogus"],
  ]) {
    assert.throws(() => parseKeyMigrationArgs(args), Error, JSON.stringify(args));
  }
});
