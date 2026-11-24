import assert from "node:assert/strict";
import test from "node:test";
import { READINESS_CHECK_NAMES } from "../../../src/shared/readiness-file.ts";
import {
  CHECK_LABELS,
  checkLabel,
  checkPassCounts,
  fixHint,
  kindCounts,
  readinessRows,
} from "../../../src/stations/viewer/readiness-screen.ts";
import { exampleReport, NOT_CHECKED_IDS } from "./readiness-fixture.ts";

test("the example report has the change owner's totals", () => {
  assert.deepEqual(exampleReport().totals, { ready: 5, partly_ready: 15, not_ready: 0, check_failed: 0, not_checked: 7 });
});

test("rows put checked repositories first, worst first, then those not checked or failed", () => {
  const rows = readinessRows(exampleReport());
  assert.equal(rows.length, 27);
  assert.equal(rows[0].repository.id, "backstage-templates");
  assert.equal(rows[0].repository.status, "partly ready");
  const herdr = rows.findIndex((row) => row.repository.id === "herdr-config");
  const lastPartly = rows.map((row) => row.repository.status).lastIndexOf("partly ready");
  assert.ok(herdr > lastPartly);
  const checked = rows.filter((row) => row.section === "checked").map((row) => row.repository.id);
  assert.equal(checked.length, 20);
  assert.deepEqual(rows.filter((row) => row.section === "other").map((row) => row.repository.id), NOT_CHECKED_IDS);
  assert.deepEqual(rows.slice(20).map((row) => row.section), Array(7).fill("other"));
});

test("rows order not ready before partly ready and check failed before not checked", () => {
  const report = exampleReport();
  report.repositories.push(
    { ...report.repositories[0], id: "zz-none", status: "not ready" },
    { ...report.repositories[0], id: "zz-failed", status: "check failed", reason: "offline" },
  );
  const rows = readinessRows(report).map((row) => row.repository.id);
  assert.equal(rows[0], "zz-none");
  assert.equal(rows[21], "zz-failed");
  assert.equal(rows[22], NOT_CHECKED_IDS[0]);
  assert.deepEqual(readinessRows(undefined), []);
  assert.deepEqual(readinessRows({ ...report, repositories: [] }), []);
});

test("pass counts cover the checked repositories with short labels", () => {
  const counts = checkPassCounts(exampleReport());
  assert.deepEqual(counts.map((count) => count.name), [...READINESS_CHECK_NAMES]);
  assert.deepEqual(counts.map((count) => count.label), ["README", "CONTRIBUTING", "AGENTS/CLAUDE", "Agent skills", "GLOSSARY", "ADRs", "CONSTITUTION"]);
  const byLabel = Object.fromEntries(counts.map((count) => [count.label, `${count.passed}/${count.total}`]));
  assert.equal(byLabel.README, "20/20");
  assert.equal(byLabel["Agent skills"], "7/20");
  assert.deepEqual(counts.map((count) => count.kind), ["required", "required", "required", "required", "recommended", "recommended", "recommended"]);
  assert.deepEqual(checkPassCounts(undefined), []);
});

test("kind counts come from each check's kind", () => {
  const herdr = exampleReport().repositories.find((repository) => repository.id === "herdr-config");
  assert.ok(herdr);
  assert.deepEqual(kindCounts(herdr), { required: { passed: 4, total: 4 }, recommended: { passed: 0, total: 3 } });
});

test("every known check has a label and a hint, and an unknown check has no hint", () => {
  for (const name of READINESS_CHECK_NAMES) {
    assert.ok(CHECK_LABELS[name]);
    assert.ok(fixHint(name));
  }
  assert.equal(fixHint("## Agent skills heading"), "Add a line that is exactly `## Agent skills` to AGENTS.md or CLAUDE.md.");
  assert.equal(fixHint("docs/adr/ contains a file"), "Add at least one file to docs/adr/.");
  assert.equal(fixHint("SECURITY.md"), undefined);
  assert.equal(checkLabel("SECURITY.md"), "SECURITY.md");
});
