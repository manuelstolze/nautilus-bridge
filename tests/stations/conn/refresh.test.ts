import assert from "node:assert/strict";
import test from "node:test";
import type { Change } from "../../../src/shared/logbook.ts";
import type { CommandResult, Runner } from "../../../src/shared/types.ts";
import { refreshChange } from "../../../src/stations/conn/refresh.ts";
import { createInMemoryLogbook } from "../../shared/in-memory-logbook.ts";

const GITHUB = "git@github.com:example/demo.git";
const URL_ONE = "https://github.com/example/demo/pull/7";
const SHA = "0123456789abcdef0123456789abcdef01234567";

class FakeRunner implements Runner {
  readonly calls: Array<{ command: string; args: string[] }> = [];
  private readonly respond: (command: string, args: string[]) => CommandResult;
  constructor(respond: (command: string, args: string[]) => CommandResult) {
    this.respond = respond;
  }

  run(command: string, args: string[]): CommandResult {
    this.calls.push({ command, args });
    return this.respond(command, args);
  }
}

const ok = (value: unknown): CommandResult => ({ code: 0, stdout: JSON.stringify(value), stderr: "" });
const failed = (stderr: string): CommandResult => ({ code: 1, stdout: "", stderr });

function change(overrides: Partial<Change> = {}): Change {
  return {
    id: "NBR-0006",
    volume: null,
    repository: "demo",
    slug: "sample",
    ticket: null,
    remote: GITHUB,
    branch: "feat/NBR-0006-sample",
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
    ...overrides,
  };
}

function gh(state: string): Record<string, unknown> {
  return {
    url: URL_ONE, state, isDraft: false, createdAt: "2026-11-12T10:00:00Z",
    isCrossRepository: false, headRefOid: SHA, baseRefName: "main",
  };
}

function glab(state: string): Record<string, unknown> {
  return {
    web_url: "https://gitlab.example/group/demo/-/merge_requests/3", state, draft: false,
    created_at: "2026-11-12T10:00:00Z", source_project_id: 5, target_project_id: 5,
    sha: SHA, target_branch: "develop",
  };
}

test("a failing host call is a host error", async () => {
  const logbook = createInMemoryLogbook({ changes: [change()] });
  const result = await refreshChange(new FakeRunner(() => failed("gh: not logged in")), logbook, change());
  assert.equal(result.outcome, "skipped");
  assert.equal(result.errorKind, "host");
  assert.match(result.message ?? "", /gh pr list failed: gh: not logged in/);
});

test("invalid host output is a host error", async () => {
  const logbook = createInMemoryLogbook({ changes: [change()] });
  const runner = new FakeRunner(() => ({ code: 0, stdout: "not json", stderr: "" }));
  const result = await refreshChange(runner, logbook, change());
  assert.equal(result.errorKind, "host");
});

test("a remote of unknown form and a missing branch are data problems", async () => {
  const runner = new FakeRunner(() => ok([]));
  const unknown = change({ remote: "not a remote" });
  const logbook = createInMemoryLogbook({ changes: [unknown] });
  const result = await refreshChange(runner, logbook, unknown);
  assert.equal(result.outcome, "skipped");
  assert.equal(result.errorKind, "data");
  assert.match(result.message ?? "", /unknown form/);
  assert.equal(runner.calls.length, 0);

  const noBranch = change({ branch: null });
  const missing = await refreshChange(runner, createInMemoryLogbook({ changes: [noBranch] }), noBranch);
  assert.equal(missing.errorKind, "data");
});

test("a failing Logbook write is a Logbook error", async () => {
  const logbook = createInMemoryLogbook({ changes: [change()], failures: { record: "Logbook record failed: refused" } });
  const result = await refreshChange(new FakeRunner(() => ok([gh("OPEN")])), logbook, change());
  assert.equal(result.outcome, "error");
  assert.equal(result.errorKind, "logbook");
  assert.match(result.message ?? "", /refused/);
});

test("a failing done call is a Logbook error", async () => {
  const logbook = createInMemoryLogbook({ changes: [change()], failures: { done: "Logbook done failed: refused" } });
  const result = await refreshChange(new FakeRunner(() => ok([gh("MERGED")])), logbook, change());
  assert.equal(result.outcome, "error");
  assert.equal(result.errorKind, "logbook");
});

test("a change that is already done is unchanged and not marked done again", async () => {
  const listed = change({ mergeRequest: URL_ONE, mergeRequestStatus: "merged" });
  const logbook = createInMemoryLogbook({ changes: [{ ...listed, documents: { ...listed.documents, spec: "done" } }] });
  const result = await refreshChange(new FakeRunner(() => ok([gh("MERGED")])), logbook, listed);
  assert.equal(result.outcome, "unchanged");
  assert.deepEqual(logbook.calls.map((call) => call.operation), ["show"]);
});

test("the result names the previous and new link and status, and the sync warnings", async () => {
  const before = change({ mergeRequest: URL_ONE, mergeRequestStatus: "open" });
  const logbook = createInMemoryLogbook({ changes: [before], syncWarnings: { record: ["push failed"], done: ["push failed again"] } });
  const result = await refreshChange(new FakeRunner(() => ok([gh("MERGED")])), logbook, before);
  assert.equal(result.outcome, "done");
  assert.equal(result.previousStatus, "open");
  assert.equal(result.previousUrl, URL_ONE);
  assert.equal(result.status, "merged");
  assert.deepEqual(result.warnings, ["push failed", "push failed again"]);
});

test("the warnings of the refresh's own show are in the result, also when the show fails", async () => {
  const listed = change({ mergeRequest: URL_ONE, mergeRequestStatus: "merged" });
  const done = { ...listed, documents: { ...listed.documents, spec: "done" } };
  const warned = createInMemoryLogbook({ changes: [done], readWarnings: { show: ["Y"] } });
  const result = await refreshChange(new FakeRunner(() => ok([gh("MERGED")])), warned, listed);
  assert.equal(result.outcome, "unchanged");
  assert.deepEqual(result.warnings, ["Y"]);

  const failing = createInMemoryLogbook({ changes: [listed], readWarnings: { show: ["Y"] }, failures: { show: "Logbook show failed: broken" } });
  const failed = await refreshChange(new FakeRunner(() => ok([gh("MERGED")])), failing, listed);
  assert.equal(failed.outcome, "error");
  assert.deepEqual(failed.warnings, ["Y"]);
});
