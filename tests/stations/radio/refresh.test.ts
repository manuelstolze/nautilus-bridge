import assert from "node:assert/strict";
import test from "node:test";
import type { Change } from "../../../src/shared/logbook.ts";
import type { CommandResult, Runner } from "../../../src/shared/types.ts";
import { hostTool } from "../../../src/shared/remote.ts";
import { findMergeRequest, RefreshError } from "../../../src/stations/radio/refresh.ts";
import { refreshChange } from "../../../src/stations/conn/refresh.ts";
import { createInMemoryLogbook } from "../../shared/in-memory-logbook.ts";

const GITHUB = "git@github.com:example/demo.git";
const GITLAB = "git@gitlab.example:group/demo.git";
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

test("findMergeRequest returns the head SHA and target branch from gh only when asked", () => {
  const runner = new FakeRunner(() => ok([gh("MERGED")]));
  const found = findMergeRequest(runner, GITHUB, "feat/x", { headSha: true });
  assert.equal(found?.headSha, SHA);
  assert.equal(found?.targetBranch, "main");
  assert.equal(runner.calls[0].args.at(-1), "url,state,isDraft,createdAt,isCrossRepository,headRefOid,baseRefName");

  const plain = findMergeRequest(runner, GITHUB, "feat/x");
  assert.equal(plain?.headSha, undefined);
  assert.equal(plain?.targetBranch, undefined);
  assert.equal(runner.calls[1].args.at(-1), "url,state,isDraft,createdAt,isCrossRepository");
});

test("findMergeRequest returns the head SHA and target branch from glab", () => {
  const runner = new FakeRunner(() => ok([glab("merged")]));
  const found = findMergeRequest(runner, GITLAB, "feat/x", { headSha: true });
  assert.equal(found?.status, "merged");
  assert.equal(found?.headSha, SHA);
  assert.equal(found?.targetBranch, "develop");
  assert.equal(runner.calls[0].command, "glab");
});

test("findMergeRequest refuses a head without a SHA when one is asked for", () => {
  const { headRefOid: _sha, ...withoutSha } = gh("MERGED");
  const runner = new FakeRunner(() => ok([withoutSha]));
  assert.throws(() => findMergeRequest(runner, GITHUB, "feat/x", { headSha: true }),
    (error: unknown) => error instanceof RefreshError && error.kind === "host" && /without headRefOid/.test(error.message));
});

test("findMergeRequest rejects a missing or invalid target branch as data error", () => {
  const cases = [
    { remote: GITHUB, field: "baseRefName", item: gh("MERGED") },
    { remote: GITLAB, field: "target_branch", item: glab("merged") },
  ];
  for (const { remote, field, item } of cases) {
    for (const invalid of ["missing", "non-string"]) {
      const candidate = { ...item };
      if (invalid === "missing") delete candidate[field];
      else candidate[field] = 42;
      const runner = new FakeRunner(() => ok([candidate]));
      assert.throws(() => findMergeRequest(runner, remote, "feat/x", { headSha: true }),
        (error: unknown) => error instanceof RefreshError && error.kind === "data" && error.message.includes(`without ${field}`),
        `${remote} ${field} ${invalid}`);
    }
  }
});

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

test("hostTool names gh for github.com, glab for any other host, and nothing for an unknown form", () => {
  for (const remote of [
    "https://github.com/example/demo.git",
    "ssh://git@github.com/example/demo.git",
    "ssh://git@GitHub.com:22/example/demo",
    "git@github.com:example/demo.git",
  ]) {
    assert.equal(hostTool(remote), "gh", remote);
  }
  for (const remote of [
    "https://gitlab.example/group/demo.git",
    "ssh://git@gitlab.example:2222/group/sub/demo.git",
    "git@gitlab.example:group/demo.git",
    "git@gitlab.com:group/demo.git",
  ]) {
    assert.equal(hostTool(remote), "glab", remote);
  }
  for (const remote of ["not a remote", "", "/srv/git/demo.git", "file:///srv/git/demo.git"]) {
    assert.equal(hostTool(remote), undefined, remote);
  }
});
