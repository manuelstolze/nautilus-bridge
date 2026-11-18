import assert from "node:assert/strict";
import test from "node:test";
import {
  createLogbook,
  logbookShellCommand,
  npmTransport,
  type LogbookResult,
} from "../../src/shared/logbook.ts";
import type { CommandResult } from "../../src/shared/types.ts";

const logbookPath = "/nautilus/nautilus-logbook";
const record = {
  id: "NBR-0001",
  repository: "nautilus-bridge",
  slug: "sample",
  ticket: "NBR-42",
  remote: "git@github.com:owner/repo.git",
  branch: "feat/sample",
  merge_request: "https://github.com/owner/repo/pull/1",
  merge_request_status: "open",
  prerequisites: [{ id: "NBR-0002", status: "done" }],
  documents: {
    spec: { status: "approved" },
    plan: { status: "draft" },
    tasks: { status: "approved" },
  },
};

function ok<T>(result: LogbookResult<T>): T {
  if (!result.ok) throw new Error(result.error);
  return result.value;
}

test("the npm transport contract covers every operation and the prompt command", async () => {
  const results: CommandResult[] = [
    { code: 0, stdout: JSON.stringify(record), stderr: "" },
    { code: 0, stdout: JSON.stringify([record, { id: "NBR-0002" }]), stderr: "" },
    { code: 0, stdout: JSON.stringify({ ok: true, errors: [], warnings: ["sync warning"] }), stderr: "" },
    { code: 0, stdout: JSON.stringify({
      frontmatter: { status: "approved", approved: "2026-11-18" },
      body: "# Specification: Example\n",
    }), stderr: "" },
    { code: 0, stdout: JSON.stringify({ id: "NBR-0001", sync: { warnings: ["remote unreachable", 3] } }), stderr: "" },
    { code: 0, stdout: JSON.stringify({ id: "NBR-0001", sync: { warnings: ["done warning"] } }), stderr: "" },
  ];
  const calls: Array<{ command: string; args: string[] }> = [];
  const transport = npmTransport(async (command, args) => {
    calls.push({ command, args });
    return results.shift()!;
  });
  const logbook = createLogbook(logbookPath, transport);

  const shown = ok(await logbook.show("NBR-0001"));
  assert.equal(shown.id, "NBR-0001");
  assert.equal(shown.remote, record.remote);
  assert.deepEqual(shown.documents, { spec: "approved", plan: "draft", tasks: "approved" });
  assert.deepEqual(shown.prerequisites, [{ id: "NBR-0002", status: "done" }]);

  const listed = ok(await logbook.list());
  assert.equal(listed.length, 1);
  assert.deepEqual(listed[0], {
    id: "NBR-0001",
    repository: "nautilus-bridge",
    slug: "sample",
    ticket: "NBR-42",
    remote: record.remote,
    branch: record.branch,
    documents: { spec: "approved", plan: "draft", tasks: "approved" },
    mergeRequest: "https://github.com/owner/repo/pull/1",
    mergeRequestStatus: "open",
    prerequisites: [{ id: "NBR-0002", status: "done" }],
  });
  assert.equal(listed[0].remote, record.remote);
  assert.equal(listed[0].branch, record.branch);

  assert.deepEqual(ok(await logbook.check()), {
    ok: true,
    errors: [],
    warnings: ["sync warning"],
  });
  const document = ok(await logbook.document("NBR-0001", "spec"));
  assert.equal(document.status, "approved");
  assert.equal(document.body, "# Specification: Example\n");
  assert.equal(document.text, "---\nstatus: approved\napproved: 2026-11-18\n---\n\n# Specification: Example\n");

  const recorded = await logbook.record("NBR-0001", {
    remote: record.remote,
    branch: record.branch,
    mergeRequest: record.merge_request,
    mergeRequestStatus: record.merge_request_status,
  });
  assert.deepEqual(recorded, {
    ok: true,
    value: { id: "NBR-0001" },
    warnings: ["remote unreachable"],
  });
  const done = await logbook.done("NBR-0001");
  assert.deepEqual(done, { ok: true, value: { id: "NBR-0001" }, warnings: ["done warning"] });

  assert.deepEqual(calls, [
    { command: "npm", args: ["--prefix", logbookPath, "run", "-s", "logbook", "--", "show", "NBR-0001", "--json"] },
    { command: "npm", args: ["--prefix", logbookPath, "run", "-s", "logbook", "--", "list", "--json"] },
    { command: "npm", args: ["--prefix", logbookPath, "run", "-s", "logbook", "--", "check", "--json"] },
    { command: "npm", args: ["--prefix", logbookPath, "run", "-s", "logbook", "--", "show", "NBR-0001", "--document", "spec", "--json"] },
    { command: "npm", args: [
      "--prefix", logbookPath, "run", "-s", "logbook", "--", "record", "NBR-0001",
      "--remote", record.remote, "--branch", record.branch,
      "--merge-request", record.merge_request, "--merge-request-status", record.merge_request_status, "--json",
    ] },
    { command: "npm", args: ["--prefix", logbookPath, "run", "-s", "logbook", "--", "done", "NBR-0001", "--json"] },
  ]);

  for (const name of ["spec", "plan", "tasks"] as const) {
    assert.equal(
      logbookShellCommand(logbookPath, ["show", "NBR-0001", "--document", name]),
      `npm --prefix "${logbookPath}" run -s logbook -- show NBR-0001 --document ${name} --json`,
    );
  }
});

test("Logbook operations keep command and parse errors", async () => {
  const results: CommandResult[] = [
    { code: 1, stdout: "", stderr: "Change not found: NBR-0001" },
    { code: 0, stdout: "not json", stderr: "" },
    { code: 0, stdout: JSON.stringify({ id: "NBR-0001", repository: "nautilus-bridge", slug: "sample" }), stderr: "" },
    { code: 0, stdout: "{}", stderr: "" },
  ];
  const logbook = createLogbook(logbookPath, async () => results.shift()!);

  assert.deepEqual(await logbook.show("NBR-0001"), {
    ok: false,
    error: "Logbook show failed: Change not found: NBR-0001",
    warnings: [],
  });
  assert.deepEqual(await logbook.show("NBR-0001"), {
    ok: false,
    error: "Logbook show returned invalid JSON",
    warnings: [],
  });
  assert.deepEqual(await logbook.show("NBR-0001"), {
    ok: false,
    error: "Logbook show returned no documents",
    warnings: [],
  });
  assert.deepEqual(await logbook.list(), {
    ok: false,
    error: "Logbook list returned no change list",
    warnings: [],
  });
});
