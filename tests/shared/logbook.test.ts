import assert from "node:assert/strict";
import test from "node:test";
import { createLogbook, logbookShellCommand, type LogbookResult } from "../../src/shared/logbook.ts";
import { moduleTransport } from "../../src/shared/modules.ts";
import { createInMemoryLogbook } from "./in-memory-logbook.ts";
import type { Change } from "../../src/shared/logbook.ts";
import type { CommandResult, ModuleLocation } from "../../src/shared/types.ts";

const logbookPath: ModuleLocation = { command: "logbook", args: [], available: true, overridden: false };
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
  queued: true,
  claimed_by: "laptop-1",
  harness_type: "claude",
  target_machine: "laptop-1",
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

test("the module transport covers every operation and the prompt command", async () => {
  const results: CommandResult[] = [
    { code: 0, stdout: JSON.stringify(record), stderr: "" },
    { code: 0, stdout: JSON.stringify([record, { id: "NBR-0002" }]), stderr: "" },
    { code: 0, stdout: JSON.stringify({ ok: true, errors: [], warnings: ["sync warning"] }), stderr: "" },
    {
      code: 0,
      stdout: JSON.stringify({
        frontmatter: { status: "approved", approved: "2026-11-18" },
        body: "# Specification: Example\n",
      }),
      stderr: "",
    },
    { code: 0, stdout: JSON.stringify({ id: "NBR-0001", sync: { warnings: ["remote unreachable", 3] } }), stderr: "" },
    { code: 0, stdout: JSON.stringify({ id: "NBR-0001", sync: { warnings: ["done warning"] } }), stderr: "" },
  ];
  const calls: Array<{ command: string; args: string[] }> = [];
  const transport = moduleTransport(async (command, args) => {
    calls.push({ command, args });
    return results.shift()!;
  });
  const logbook = createLogbook(logbookPath, transport);

  const shown = ok(await logbook.show("NBR-0001"));
  assert.equal(shown.id, "NBR-0001");
  assert.equal(shown.remote, record.remote);
  assert.equal(shown.targetMachine, "laptop-1");
  assert.equal(shown.harnessModel, null);
  assert.equal(shown.reviewRequest, false);
  assert.deepEqual(shown.documents, { spec: "approved", plan: "draft", tasks: "approved" });
  assert.deepEqual(shown.prerequisites, [{ id: "NBR-0002", status: "done" }]);

  const listed = ok(await logbook.list());
  assert.equal(listed.length, 1);
  assert.deepEqual(listed[0], {
    id: "NBR-0001",
    volume: null,
    repository: "nautilus-bridge",
    slug: "sample",
    ticket: "NBR-42",
    remote: record.remote,
    branch: record.branch,
    documents: { spec: "approved", plan: "draft", tasks: "approved" },
    mergeRequest: "https://github.com/owner/repo/pull/1",
    mergeRequestStatus: "open",
    prerequisites: [{ id: "NBR-0002", status: "done" }],
    queued: true,
    claimedBy: "laptop-1",
    harnessType: "claude",
    harnessModel: null,
    reviewRequest: false,
    targetMachine: "laptop-1",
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
    harnessModel: "opus",
    reviewRequest: "yes",
  });
  assert.deepEqual(recorded, {
    ok: true,
    value: { id: "NBR-0001" },
    warnings: ["remote unreachable"],
  });
  const done = await logbook.done("NBR-0001");
  assert.deepEqual(done, { ok: true, value: { id: "NBR-0001" }, warnings: ["done warning"] });

  assert.deepEqual(calls, [
    { command: "logbook", args: ["show", "NBR-0001", "--json"] },
    { command: "logbook", args: ["list", "--json"] },
    { command: "logbook", args: ["check", "--json"] },
    { command: "logbook", args: ["show", "NBR-0001", "--document", "spec", "--json"] },
    {
      command: "logbook",
      args: [
        "record",
        "NBR-0001",
        "--remote",
        record.remote,
        "--branch",
        record.branch,
        "--merge-request",
        record.merge_request,
        "--merge-request-status",
        record.merge_request_status,
        "--harness-model",
        "opus",
        "--review-request",
        "yes",
        "--json",
      ],
    },
    { command: "logbook", args: ["done", "NBR-0001", "--json"] },
  ]);

  for (const name of ["spec", "plan", "tasks"] as const) {
    assert.equal(
      logbookShellCommand(logbookPath, ["show", "NBR-0001", "--document", name]),
      `logbook show NBR-0001 --document ${name} --json`,
    );
  }
});

test("prompt commands use the resolved checkout script for an override", () => {
  const module: ModuleLocation = {
    command: process.execPath,
    args: ["/tmp/custom logbook/bin/logbook.js"],
    available: true,
    overridden: true,
  };

  assert.equal(
    logbookShellCommand(module, ["show", "NBR-0001"]),
    `${process.execPath} '/tmp/custom logbook/bin/logbook.js' show NBR-0001 --json`,
  );
});

test("the client reads the volume from list and show, and null without it", async () => {
  const results: CommandResult[] = [
    { code: 0, stdout: JSON.stringify({ ...record, volume: "work" }), stderr: "" },
    {
      code: 0,
      stdout: JSON.stringify([
        { ...record, volume: "work" },
        { ...record, id: "NBR-0003", volume: "private" },
      ]),
      stderr: "",
    },
    { code: 0, stdout: JSON.stringify({ ...record, volume: undefined, target_machine: null }), stderr: "" },
  ];
  const logbook = createLogbook(logbookPath, async () => results.shift()!);

  const shownWithTarget = ok(await logbook.show("NBR-0001"));
  assert.equal(shownWithTarget.volume, "work");
  assert.equal(shownWithTarget.targetMachine, "laptop-1");
  const listed = ok(await logbook.list());
  assert.deepEqual(
    listed.map((change) => change.volume),
    ["work", "private"],
  );
  assert.deepEqual(
    listed.map((change) => change.targetMachine),
    ["laptop-1", "laptop-1"],
  );
  const shownWithoutTarget = ok(await logbook.show("NBR-0001"));
  assert.equal(shownWithoutTarget.volume, null);
  assert.equal(shownWithoutTarget.targetMachine, null);
});

test("summary parses harness model and review request, with defaults for old Logbook rows", async () => {
  const withFields = { ...record, harness_model: "opus", review_request: "yes" };
  const logbook = createLogbook(logbookPath, async () => ({
    code: 0,
    stdout: JSON.stringify([withFields]),
    stderr: "",
  }));

  const listed = ok(await logbook.list());
  assert.equal(listed[0].harnessModel, "opus");
  assert.equal(listed[0].reviewRequest, true);

  const oldLogbook = createLogbook(logbookPath, async () => ({
    code: 0,
    stdout: JSON.stringify([record]),
    stderr: "",
  }));
  const oldListed = ok(await oldLogbook.list());
  assert.equal(oldListed[0].harnessModel, null);
  assert.equal(oldListed[0].reviewRequest, false);
});

test("show reads remote_location, keeps null, and treats an absent or malformed one as absent", async () => {
  const location = {
    remote: "git@github.com:owner/volume.git",
    commit: "abc123",
    paths: {
      spec: "repo/NBR-0001-sample/spec.md",
      plan: "repo/NBR-0001-sample/plan.md",
      tasks: "repo/NBR-0001-sample/tasks.md",
    },
  };
  const outputs = [
    { ...record, remote_location: location },
    { ...record, remote_location: null },
    record,
    { ...record, remote_location: { ...location, commit: undefined } },
    { ...record, remote_location: { ...location, paths: "repo/NBR-0001-sample" } },
    { ...record, remote_location: { ...location, paths: { ...location.paths, tasks: 3 } } },
    { ...record, remote_location: "git@github.com:owner/volume.git" },
  ];
  const logbook = createLogbook(logbookPath, async () => ({
    code: 0,
    stdout: JSON.stringify(outputs.shift()),
    stderr: "",
  }));

  assert.deepEqual(ok(await logbook.show("NBR-0001")).remoteLocation, location);
  const nullLocation = ok(await logbook.show("NBR-0001"));
  assert.equal(nullLocation.remoteLocation, null);
  for (let index = 0; index < 5; index += 1) {
    const shown = ok(await logbook.show("NBR-0001"));
    assert.equal(shown.remoteLocation, undefined, `output ${index + 2}`);
    assert.equal("remoteLocation" in shown, false, `output ${index + 2}`);
  }
});

test("volumes returns sync data and omits missing or unknown sync states", async () => {
  const results: CommandResult[] = [
    {
      code: 0,
      stdout: JSON.stringify([
        { name: "private", sync: { state: "synced", ahead: 0, behind: 0, last_fetch_seconds_ago: 12 } },
        { name: "work", sync: { state: "ahead", ahead: 1, behind: 0, last_fetch_seconds_ago: 3 } },
        { name: "none", sync: { state: "none", ahead: 0, behind: 0, last_fetch_seconds_ago: 0 } },
        { name: "unknown", sync: { state: "local" } },
        { name: "old" },
      ]),
      stderr: "",
    },
    { code: 0, stdout: "{}", stderr: "" },
    { code: 0, stdout: "not json", stderr: "" },
  ];
  const calls: string[][] = [];
  const logbook = createLogbook(
    logbookPath,
    moduleTransport(async (_command, args) => {
      calls.push(args);
      return results.shift()!;
    }),
  );

  assert.deepEqual(ok(await logbook.volumes()), [
    { name: "private", sync: { state: "synced", ahead: 0, behind: 0, lastFetchSecondsAgo: 12 } },
    { name: "work", sync: { state: "ahead", ahead: 1, behind: 0, lastFetchSecondsAgo: 3 } },
    { name: "none", sync: { state: "none", ahead: 0, behind: 0, lastFetchSecondsAgo: 0 } },
    { name: "unknown" },
    { name: "old" },
  ]);
  assert.deepEqual(await logbook.volumes(), {
    ok: false,
    error: "Logbook volumes returned no volume list",
    failure: {
      code: "external",
      category: "external",
      message: "Logbook volumes returned no volume list",
      details: {},
    },
    warnings: [],
  });
  assert.deepEqual(await logbook.volumes(), {
    ok: false,
    error: "Logbook volumes returned invalid JSON",
    failure: { code: "external", category: "external", message: "Logbook volumes returned invalid JSON", details: {} },
    warnings: [],
  });
  assert.deepEqual(calls[0], ["volumes", "--json"]);
});

test("keys lists key records, optionally for one repository, and rejects malformed output", async () => {
  const records = [
    { repository: "nautilus-bridge", volume: "private", key: "NBR", ranges: [{ key: "NBR", first: 1, last: null }] },
    {
      repository: "renamed",
      volume: "work",
      key: "NEW",
      ranges: [
        { key: "OLD", first: 1, last: 4 },
        { key: "NEW", first: 5, last: null },
      ],
    },
  ];
  const results: CommandResult[] = [
    { code: 0, stdout: JSON.stringify(records), stderr: "" },
    { code: 0, stdout: JSON.stringify([records[0]]), stderr: "" },
    { code: 0, stdout: "{}", stderr: "" },
    { code: 0, stdout: JSON.stringify([{ repository: "x", volume: "work", key: "XYZ" }]), stderr: "" },
    {
      code: 0,
      stdout: JSON.stringify([{ ...records[0], ranges: [{ key: "NBR", first: "1", last: null }] }]),
      stderr: "",
    },
    { code: 2, stdout: "", stderr: JSON.stringify({ error: { code: "usage", message: "bad option" } }) },
  ];
  const calls: string[][] = [];
  const logbook = createLogbook(
    logbookPath,
    moduleTransport(async (_command, args) => {
      calls.push(args);
      return results.shift()!;
    }),
  );

  assert.deepEqual(ok(await logbook.keys()), records);
  assert.deepEqual(ok(await logbook.keys({ repository: "nautilus-bridge" })), [records[0]]);
  for (const message of [
    "Logbook key list returned no key record list",
    "Logbook key list returned an invalid key record",
    "Logbook key list returned an invalid key range",
  ]) {
    assert.deepEqual(await logbook.keys(), {
      ok: false,
      error: message,
      failure: { code: "external", category: "external", message, details: {} },
      warnings: [],
    });
  }
  const failed = await logbook.keys();
  assert.equal(failed.ok, false);
  assert.deepEqual(calls.slice(0, 2), [
    ["key", "list", "--json"],
    ["key", "list", "--repo", "nautilus-bridge", "--json"],
  ]);
});

test("addKey runs key add with the repository and optional volume and parses the record", async () => {
  const added = {
    repository: "demo",
    volume: "work",
    key: "DEM",
    ranges: [{ key: "DEM", first: 1, last: null }],
    commit: "abc",
    sync: {},
  };
  const results: CommandResult[] = [
    { code: 0, stdout: JSON.stringify(added), stderr: "" },
    { code: 0, stdout: JSON.stringify({ ...added, volume: "private" }), stderr: "" },
    { code: 3, stdout: JSON.stringify({ error: { code: "refused", message: "demo has a key record" } }), stderr: "" },
  ];
  const calls: string[][] = [];
  const logbook = createLogbook(
    logbookPath,
    moduleTransport(async (_command, args) => {
      calls.push(args);
      return results.shift()!;
    }),
  );

  assert.deepEqual(ok(await logbook.addKey("DEM", { repository: "demo", volume: "work" })), {
    repository: "demo",
    volume: "work",
    key: "DEM",
    ranges: [{ key: "DEM", first: 1, last: null }],
  });
  assert.equal(ok(await logbook.addKey("DEM", { repository: "demo" })).volume, "private");
  const refused = await logbook.addKey("DEM", { repository: "demo" });
  assert.equal(refused.ok, false);
  assert.equal(refused.ok ? undefined : refused.failure?.code, "refused");
  assert.deepEqual(calls, [
    ["key", "add", "DEM", "--repo", "demo", "--volume", "work", "--json"],
    ["key", "add", "DEM", "--repo", "demo", "--json"],
    ["key", "add", "DEM", "--repo", "demo", "--json"],
  ]);
});

test("list forces the Logbook sync interval only when requested", async () => {
  const calls: Array<{ args: string[]; env?: NodeJS.ProcessEnv | undefined }> = [];
  const logbook = createLogbook(
    logbookPath,
    moduleTransport(async (_command, args, env) => {
      calls.push({ args, env });
      return { code: 0, stdout: "[]", stderr: "" };
    }),
  );

  assert.deepEqual(ok(await logbook.list({ syncNow: true })), []);
  assert.deepEqual(ok(await logbook.list()), []);
  assert.deepEqual(calls, [
    { args: ["list", "--json"], env: { NAUTILUS_LOGBOOK_SYNC_INTERVAL: "0" } },
    { args: ["list", "--json"], env: undefined },
  ]);
});

test("read warnings come from WARNING lines on stderr on success and failure", async () => {
  const results: CommandResult[] = [
    { code: 0, stdout: "[]", stderr: "noise\nWARNING: first warning\nWARNING: second warning\n" },
    { code: 1, stdout: JSON.stringify({ error: "read failed" }), stderr: "WARNING: latest warning\nother stderr" },
  ];
  const logbook = createLogbook(logbookPath, async () => results.shift()!);

  assert.deepEqual(await logbook.list(), { ok: true, value: [], warnings: ["first warning", "second warning"] });
  assert.deepEqual(await logbook.list(), {
    ok: false,
    error: "read failed",
    failure: { code: "external", category: "external", message: "read failed", details: {} },
    warnings: ["latest warning"],
  });
});

test("the module transport forwards optional environment values", async () => {
  const calls: Array<{ command: string; args: string[]; env?: NodeJS.ProcessEnv | undefined }> = [];
  const transport = moduleTransport(async (command, args, env) => {
    calls.push({ command, args, env });
    return { code: 0, stdout: "[]", stderr: "" };
  });
  const syncEnv = { NAUTILUS_LOGBOOK_SYNC_INTERVAL: "0" };

  await transport(logbookPath, ["list"], syncEnv);
  await transport(logbookPath, ["list"]);

  assert.deepEqual(calls, [
    {
      command: "logbook",
      args: ["list", "--json"],
      env: syncEnv,
    },
    {
      command: "logbook",
      args: ["list", "--json"],
      env: undefined,
    },
  ]);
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
    failure: {
      code: "external",
      category: "external",
      message: "Logbook show failed: Change not found: NBR-0001",
      details: {},
    },
    warnings: [],
  });
  assert.deepEqual(await logbook.show("NBR-0001"), {
    ok: false,
    error: "Logbook show returned invalid JSON",
    failure: { code: "external", category: "external", message: "Logbook show returned invalid JSON", details: {} },
    warnings: [],
  });
  assert.deepEqual(await logbook.show("NBR-0001"), {
    ok: false,
    error: "Logbook show returned no documents",
    failure: { code: "external", category: "external", message: "Logbook show returned no documents", details: {} },
    warnings: [],
  });
  assert.deepEqual(await logbook.list(), {
    ok: false,
    error: "Logbook list returned no change list",
    failure: { code: "external", category: "external", message: "Logbook list returned no change list", details: {} },
    warnings: [],
  });
});

test("failed Logbook calls return messages from error objects and strings", async () => {
  type FailedOperation = (logbook: ReturnType<typeof createLogbook>) => Promise<{ ok: boolean; error?: string }>;
  const operations: Array<[string, FailedOperation]> = [
    ["show", (logbook) => logbook.show("NBR-0001")],
    ["list", (logbook) => logbook.list()],
    ["check", (logbook) => logbook.check()],
    ["record", (logbook) => logbook.record("NBR-0001", {})],
    ["done", (logbook) => logbook.done("NBR-0001")],
    ["claim", (logbook) => logbook.claim("NBR-0001", { machine: "laptop-1" })],
    ["queue", (logbook) => logbook.queue("NBR-0001")],
    ["unqueue", (logbook) => logbook.unqueue("NBR-0001")],
  ];
  const errors = [
    { value: { code: "change-invalid", message: "the Logbook message" }, expected: "the Logbook message" },
    { value: "the Logbook message", expected: "the Logbook message" },
  ];

  for (const [operationName, operation] of operations) {
    for (const error of errors) {
      const logbook = createLogbook(logbookPath, async () => ({
        code: 1,
        stdout: JSON.stringify({ error: error.value }),
        stderr: "",
      }));
      const result = await operation(logbook);
      assert.equal(result.ok, false, `${operationName} should fail`);
      assert.equal(result.error, error.expected, `${operationName} should use the Logbook message`);
    }
  }
});

test("failed Logbook calls fall back to command output", async () => {
  const results: CommandResult[] = [
    { code: 1, stdout: "not JSON", stderr: "" },
    { code: 1, stdout: "", stderr: "" },
  ];
  const logbook = createLogbook(logbookPath, async () => results.shift()!);

  assert.deepEqual(await logbook.show("NBR-0001"), {
    ok: false,
    error: "Logbook show failed: not JSON",
    failure: { code: "external", category: "external", message: "Logbook show failed: not JSON", details: {} },
    warnings: [],
  });
  assert.deepEqual(await logbook.show("NBR-0001"), {
    ok: false,
    error: "Logbook show failed with exit code 1",
    failure: { code: "external", category: "external", message: "Logbook show failed with exit code 1", details: {} },
    warnings: [],
  });
});

test("the module transport covers claim, queue, unqueue, and the harness type", async () => {
  const written = (id: string): CommandResult => ({
    code: 0,
    stdout: JSON.stringify({ id, sync: { warnings: [] } }),
    stderr: "",
  });
  const results: CommandResult[] = [
    written("NBR-0001"),
    written("NBR-0001"),
    written("NBR-0001"),
    written("NBR-0001"),
    written("NBR-0001"),
    written("NBR-0001"),
  ];
  const calls: string[][] = [];
  const logbook = createLogbook(
    logbookPath,
    moduleTransport(async (_command, args) => {
      calls.push(args.slice(args.indexOf("--") + 1));
      return results.shift()!;
    }),
  );

  assert.deepEqual(await logbook.record("NBR-0001", { branch: "feat/x", harnessType: "claude" }), {
    ok: true,
    value: { id: "NBR-0001" },
    warnings: [],
  });
  assert.equal(
    (await logbook.claim("NBR-0001", { machine: "laptop-1", remote: record.remote, branch: "feat/x" })).ok,
    true,
  );
  assert.equal((await logbook.claim("NBR-0001", { machine: "laptop-1" })).ok, true);
  assert.equal((await logbook.queue("NBR-0001", { machine: "laptop-1" })).ok, true);
  assert.equal((await logbook.queue("NBR-0001")).ok, true);
  assert.equal((await logbook.unqueue("NBR-0001")).ok, true);
  assert.deepEqual(calls, [
    ["record", "NBR-0001", "--branch", "feat/x", "--harness-type", "claude", "--json"],
    ["claim", "NBR-0001", "--machine", "laptop-1", "--remote", record.remote, "--branch", "feat/x", "--json"],
    ["claim", "NBR-0001", "--machine", "laptop-1", "--json"],
    ["queue", "NBR-0001", "--machine", "laptop-1", "--json"],
    ["queue", "NBR-0001", "--json"],
    ["unqueue", "NBR-0001", "--json"],
  ]);
});

test("a claim does not infer refusal from error wording", async () => {
  const results: CommandResult[] = [
    { code: 1, stdout: JSON.stringify({ error: "cannot claim NBR-0001: it is claimed by laptop-2" }), stderr: "" },
    {
      code: 1,
      stdout: JSON.stringify({ error: { code: "change-not-found", message: "no claim was made" } }),
      stderr: "",
    },
    { code: 1, stdout: JSON.stringify({ error: "cannot reach the remote of changes/" }), stderr: "" },
  ];
  const logbook = createLogbook(logbookPath, async () => results.shift()!);

  for (const _ of [1, 2, 3]) {
    const result = await logbook.claim("NBR-0001", { machine: "laptop-1" });
    assert.equal(result.ok, false);
    if (!result.ok) assert.equal(result.refused, false);
  }
});

test("claim refusal uses only typed codes", async () => {
  const message = "cannot claim NBR-0001: it is claimed by laptop-2";
  const codes = ["claim-held", "claim-raced", "push-rejected", "remote-unreachable"];
  const results: CommandResult[] = [
    ...codes.map((code) => ({
      code: 1,
      stdout: JSON.stringify({ error: { code, message } }),
      stderr: "",
    })),
    {
      code: 1,
      stdout: JSON.stringify({ error: { code: "change-not-found", message } }),
      stderr: "",
    },
  ];
  const logbook = createLogbook(logbookPath, async () => results.shift()!);

  for (const code of codes) {
    const category = code === "remote-unreachable" ? "external" : "refused";
    assert.deepEqual(
      await logbook.claim("NBR-0001", { machine: "laptop-1" }),
      {
        ok: false,
        error: message,
        refused: true,
        failure: { code, category, message, details: {} },
        warnings: [],
      },
      `${code} should be refused`,
    );
  }
  assert.deepEqual(await logbook.claim("NBR-0001", { machine: "laptop-1" }), {
    ok: false,
    error: message,
    refused: false,
    failure: { code: "change-not-found", category: "not-found", message, details: {} },
    warnings: [],
  });
});

test("unqueue passes the Logbook's refusal through", async () => {
  const message = "cannot unqueue NBR-0001: it is claimed by laptop-2";
  const logbook = createLogbook(logbookPath, async () => ({
    code: 1,
    stdout: JSON.stringify({ error: { code: "claim-held", message } }),
    stderr: "",
  }));
  assert.deepEqual(await logbook.unqueue("NBR-0001"), {
    ok: false,
    error: message,
    failure: { code: "claim-held", category: "refused", message, details: {} },
    warnings: [],
  });
});

test("the in-memory queue sets, replaces, and clears the target machine", async () => {
  const change: Change = {
    id: "NBR-0001",
    volume: null,
    repository: "nautilus-bridge",
    slug: "sample",
    ticket: null,
    remote: null,
    branch: null,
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
  const logbook = createInMemoryLogbook({ changes: [change] });

  await logbook.queue(change.id, { machine: "laptop-1" });
  assert.equal(logbook.changes[0].targetMachine, "laptop-1");
  const listed = await logbook.list();
  assert.equal(listed.ok, true);
  if (listed.ok) assert.equal(listed.value[0].targetMachine, "laptop-1");
  await logbook.queue(change.id, { machine: "laptop-2" });
  assert.equal(logbook.changes[0].targetMachine, "laptop-2");
  await logbook.queue(change.id);
  assert.equal(logbook.changes[0].targetMachine, null);

  await logbook.queue(change.id, { machine: "laptop-1" });
  await logbook.unqueue(change.id);
  assert.equal(logbook.changes[0].queued, false);
  assert.equal(logbook.changes[0].targetMachine, null);
});
