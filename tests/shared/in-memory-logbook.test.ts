import assert from "node:assert/strict";
import test from "node:test";
import { createLogbook, type Change } from "../../src/shared/logbook.ts";
import { moduleTransport } from "../../src/shared/modules.ts";
import type { CommandResult } from "../../src/shared/types.ts";
import { createInMemoryLogbook } from "./in-memory-logbook.ts";

const change: Change = {
  id: "NBR-0001",
  volume: "work",
  repository: "nautilus-bridge",
  slug: "sample",
  ticket: "NBR-42",
  documents: { spec: "approved", plan: "draft", tasks: "approved" },
  mergeRequest: "https://github.com/owner/repo/pull/1",
  mergeRequestStatus: "open",
  prerequisites: [{ id: "NBR-0002", status: "done" }],
  remote: "git@github.com:owner/repo.git",
  branch: "feat/sample",
  queued: false,
  claimedBy: null,
  harnessType: null,
  harnessModel: null,
  reviewRequest: false,
  targetMachine: null,
};
const document = {
  text: "---\nstatus: approved\napproved: 2026-11-18\n---\n\n# Specification\n",
  body: "# Specification\n",
  status: "approved",
  frontmatter: { status: "approved", approved: "2026-11-18" },
};
const fields = {
  remote: "git@github.com:owner/repo.git",
  branch: "feat/sample",
  mergeRequest: "https://github.com/owner/repo/pull/1",
  mergeRequestStatus: "open",
};

const keyRecord = {
  repository: "nautilus-bridge",
  volume: "work",
  key: "NBR",
  ranges: [{ key: "NBR", first: 1, last: null }],
};

function scriptedLogbook() {
  const responses: CommandResult[] = [
    {
      code: 0,
      stdout: JSON.stringify({
        id: change.id,
        volume: change.volume,
        repository: change.repository,
        slug: change.slug,
        ticket: change.ticket,
        remote: change.remote,
        branch: change.branch,
        merge_request: change.mergeRequest,
        merge_request_status: change.mergeRequestStatus,
        prerequisites: change.prerequisites,
        documents: Object.fromEntries(Object.entries(change.documents).map(([name, status]) => [name, { status }])),
      }),
      stderr: "",
    },
    {
      code: 0,
      stdout: JSON.stringify([
        {
          id: change.id,
          volume: change.volume,
          repository: change.repository,
          slug: change.slug,
          ticket: change.ticket,
          remote: change.remote,
          branch: change.branch,
          merge_request: change.mergeRequest,
          merge_request_status: change.mergeRequestStatus,
          prerequisites: change.prerequisites,
          documents: Object.fromEntries(Object.entries(change.documents).map(([name, status]) => [name, { status }])),
        },
      ]),
      stderr: "",
    },
    { code: 0, stdout: JSON.stringify({ frontmatter: document.frontmatter, body: document.body }), stderr: "" },
    { code: 0, stdout: JSON.stringify({ id: change.id, sync: { warnings: ["record warning"] } }), stderr: "" },
    { code: 0, stdout: JSON.stringify({ id: change.id, sync: { warnings: ["done warning"] } }), stderr: "" },
    {
      code: 0,
      stdout: JSON.stringify([
        {
          name: "work",
          sync: { state: "synced", ahead: 0, behind: 0, last_fetch_seconds_ago: 12 },
        },
      ]),
      stderr: "",
    },
    { code: 0, stdout: JSON.stringify([keyRecord]), stderr: "" },
  ];
  return createLogbook(
    { command: "logbook", args: [], available: true, overridden: false },
    moduleTransport(async () => responses.shift()!),
  );
}

test("the in-memory Logbook matches parsed operations and returns configured failures", async () => {
  const memory = createInMemoryLogbook({
    changes: [change],
    documents: { [change.id]: { spec: document } },
    syncWarnings: { record: ["record warning"], done: ["done warning"] },
    volumeRecords: [
      {
        name: "work",
        sync: { state: "synced", ahead: 0, behind: 0, lastFetchSecondsAgo: 12 },
      },
    ],
    keyRecords: [keyRecord, { ...keyRecord, repository: "other", key: "OTH" }],
  });
  const npm = scriptedLogbook();

  assert.deepEqual(await memory.show(change.id), await npm.show(change.id));
  assert.deepEqual(await memory.list(), await npm.list());
  assert.equal((await memory.list({ syncNow: true })).ok, true);
  assert.equal(memory.calls.filter(({ operation }) => operation === "list").at(-1)?.syncNow, true);
  assert.deepEqual(await memory.document(change.id, "spec"), await npm.document(change.id, "spec"));
  assert.deepEqual(await memory.record(change.id, fields), await npm.record(change.id, fields));
  assert.deepEqual(await memory.done(change.id), await npm.done(change.id));
  assert.deepEqual(await memory.volumes(), await npm.volumes());
  assert.deepEqual(
    await memory.keys({ repository: keyRecord.repository }),
    await npm.keys({ repository: keyRecord.repository }),
  );
  assert.deepEqual(
    memory.calls
      .filter(({ operation }) => operation === "record" || operation === "done")
      .map(({ operation }) => operation),
    ["record", "done"],
  );

  memory.failures.show = "configured failure";
  assert.deepEqual(await memory.show(change.id), {
    ok: false,
    error: "configured failure",
    warnings: [],
  });
});

test("the in-memory Logbook stores and clears harness model and review request", async () => {
  const logbook = createInMemoryLogbook({ changes: [change] });

  await logbook.record(change.id, { harnessModel: "opus", reviewRequest: "yes" });
  assert.equal(logbook.changes[0].harnessModel, "opus");
  assert.equal(logbook.changes[0].reviewRequest, true);
  const listed = await logbook.list();
  assert.ok(listed.ok);
  if (listed.ok) {
    assert.equal(listed.value[0].harnessModel, "opus");
    assert.equal(listed.value[0].reviewRequest, true);
  }

  await logbook.record(change.id, { harnessModel: "none", reviewRequest: "no" });
  assert.equal(logbook.changes[0].harnessModel, null);
  assert.equal(logbook.changes[0].reviewRequest, false);
});

test("a claim in the in-memory Logbook moves the volume commit that show returns", async () => {
  const location = {
    remote: "git@github.com:owner/volume.git",
    commit: "before",
    paths: { spec: "repo/spec.md", plan: "repo/plan.md", tasks: "repo/tasks.md" },
  };
  const logbook = createInMemoryLogbook({ changes: [{ ...change, claimedBy: null, remoteLocation: location }] });
  const before = await logbook.show(change.id);
  assert.ok(before.ok);
  assert.equal(await logbook.claim(change.id, { machine: "laptop-1" }).then((claim) => claim.ok), true);
  const after = await logbook.show(change.id);
  assert.ok(after.ok);
  assert.equal(before.value.remoteLocation?.commit, "before");
  assert.notEqual(after.value.remoteLocation?.commit, before.value.remoteLocation?.commit);
});
