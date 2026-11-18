import assert from "node:assert/strict";
import test from "node:test";
import {
  markDone,
  recordFields,
  showChange,
  showDocument,
  type LogbookResult,
} from "../../src/shared/logbook.ts";
import type { CommandResult, Runner } from "../../src/shared/types.ts";

class FakeRunner implements Runner {
  call?: { command: string; args: string[] };
  result: CommandResult = { code: 0, stdout: "{}", stderr: "" };

  run(command: string, args: string[]): CommandResult {
    this.call = { command, args };
    return this.result;
  }
}

const logbookPath = "/nautilus/nautilus-logbook";
const ok = <T>(result: LogbookResult<T>): T => {
  if (!result.ok) throw new Error(result.error);
  return result.value;
};

test("showChange calls logbook show and parses the change", () => {
  const runner = new FakeRunner();
  runner.result.stdout = JSON.stringify({ id: "NBR-0001", documents: {} });

  const value = ok(showChange(runner, logbookPath, "NBR-0001"));

  assert.deepEqual(runner.call, {
    command: "npm",
    args: ["--prefix", logbookPath, "run", "-s", "logbook", "--", "show", "NBR-0001", "--json"],
  });
  assert.equal(value.id, "NBR-0001");
});

test("showDocument returns document text, body, and status", () => {
  const runner = new FakeRunner();
  runner.result.stdout = JSON.stringify({
    id: "NBR-0001",
    document: "spec",
    frontmatter: { status: "approved", approved: "2026-11-18" },
    body: "# Specification: Example\n",
  });

  const value = ok(showDocument(runner, logbookPath, "NBR-0001", "spec"));

  assert.deepEqual(runner.call, {
    command: "npm",
    args: ["--prefix", logbookPath, "run", "-s", "logbook", "--", "show", "NBR-0001", "--document", "spec", "--json"],
  });
  assert.equal(value.status, "approved");
  assert.equal(value.body, "# Specification: Example\n");
  assert.equal(value.text, "---\nstatus: approved\napproved: 2026-11-18\n---\n\n# Specification: Example\n");
});

test("recordFields passes all fields and returns sync warnings", () => {
  const runner = new FakeRunner();
  runner.result.stdout = JSON.stringify({
    id: "NBR-0001",
    sync: { warnings: ["remote unreachable", 3] },
  });

  const result = recordFields(runner, logbookPath, "NBR-0001", {
    remote: "git@github.com:owner/repo.git",
    branch: "feat/test",
    mergeRequest: "https://github.com/owner/repo/pull/1",
    mergeRequestStatus: "open",
  });

  assert.deepEqual(runner.call, {
    command: "npm",
    args: [
      "--prefix", logbookPath, "run", "-s", "logbook", "--", "record", "NBR-0001",
      "--remote", "git@github.com:owner/repo.git", "--branch", "feat/test",
      "--merge-request", "https://github.com/owner/repo/pull/1", "--merge-request-status", "open", "--json",
    ],
  });
  assert.equal(result.ok, true);
  if (result.ok) assert.deepEqual(result.warnings, ["remote unreachable"]);
});

test("markDone calls logbook done and parses its write result", () => {
  const runner = new FakeRunner();
  runner.result.stdout = JSON.stringify({ id: "NBR-0001", statuses: { spec: "done" } });

  const result = markDone(runner, logbookPath, "NBR-0001");

  assert.deepEqual(runner.call, {
    command: "npm",
    args: ["--prefix", logbookPath, "run", "-s", "logbook", "--", "done", "NBR-0001", "--json"],
  });
  assert.equal(result.ok, true);
  if (result.ok) assert.equal(result.value.id, "NBR-0001");
});

test("write failures return the Logbook error text", () => {
  const runner = new FakeRunner();
  runner.result = { code: 1, stdout: "", stderr: "cannot mark NBR-0001 done: documents are not approved" };

  const result = markDone(runner, logbookPath, "NBR-0001");

  assert.equal(result.ok, false);
  if (!result.ok) assert.match(result.error, /documents are not approved/);
});

test("invalid JSON returns an error", () => {
  const runner = new FakeRunner();
  runner.result.stdout = "not json";

  const result = showChange(runner, logbookPath, "NBR-0001");

  assert.equal(result.ok, false);
  if (!result.ok) assert.match(result.error, /invalid JSON/);
});
