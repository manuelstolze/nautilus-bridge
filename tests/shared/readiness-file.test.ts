import assert from "node:assert/strict";
import { mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { parseReadiness, readReadiness, readinessPath, writeReadiness, type ReadinessReport } from "../../src/shared/readiness-file.ts";

function report(checked_at: string): ReadinessReport {
  const checks = Array.from({ length: 7 }, (_, index) => ({
    name: `check ${index + 1}`,
    kind: index < 4 ? "required" as const : "recommended" as const,
    passed: index < 4,
  }));
  return {
    checked_at,
    totals: { ready: 1, partly_ready: 0, not_ready: 0, check_failed: 0, not_checked: 0 },
    repositories: [{ id: "demo", status: "ready", passed: 4, total: 7, checks }],
  };
}

test("readiness reads missing or invalid files as no result", async () => {
  const directory = await mkdtemp(join(tmpdir(), "bridge-readiness-file-test-"));
  try {
    assert.equal(readReadiness(directory), undefined);
    await writeFile(readinessPath(directory), "not JSON");
    assert.equal(readReadiness(directory), undefined);
    assert.equal(parseReadiness(JSON.stringify({ checked_at: "bad", totals: {}, repositories: [] })), undefined);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("readiness replaces the saved report through a temporary file", async () => {
  const directory = await mkdtemp(join(tmpdir(), "bridge-readiness-file-test-"));
  try {
    const first = report("2026-11-23T12:00:00.000Z");
    const second = report("2026-11-23T12:01:00.000Z");
    writeReadiness(directory, first);
    writeReadiness(directory, second);

    assert.deepEqual(readReadiness(directory), second);
    assert.deepEqual(await readdir(directory), ["readiness.json"]);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
