import assert from "node:assert/strict";
import test from "node:test";
import type { Logbook } from "../../../src/shared/logbook.ts";
import type { CommandResult, Runner } from "../../../src/shared/types.ts";
import { hostTool } from "../../../src/shared/remote.ts";
import { findMergeRequest, RefreshError } from "../../../src/stations/radio/refresh.ts";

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
  assert.equal(runner.calls[0].args.at(-1), "url,state,isDraft,createdAt,isCrossRepository,labels,headRefOid,baseRefName");

  const plain = findMergeRequest(runner, GITHUB, "feat/x");
  assert.equal(plain?.headSha, undefined);
  assert.equal(plain?.targetBranch, undefined);
  assert.equal(runner.calls[1].args.at(-1), "url,state,isDraft,createdAt,isCrossRepository,labels");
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

test("finding a merge request returns link, status, head commit, and target branch without a Logbook call", () => {
  const logbookCalls: string[] = [];
  // A Logbook that fails on any call.
  const _logbook = new Proxy({} as Logbook, {
    get(_target, name) {
      return () => {
        logbookCalls.push(String(name));
        throw new Error(`unexpected Logbook call: ${String(name)}`);
      };
    },
  });
  const runner = new FakeRunner(() => ok([gh("MERGED")]));
  const found = findMergeRequest(runner, GITHUB, "feat/x", { headSha: true });
  assert.equal(found?.url, URL_ONE);
  assert.equal(found?.status, "merged");
  assert.equal(found?.headSha, SHA);
  assert.equal(found?.targetBranch, "main");
  assert.deepEqual(runner.calls.map(({ command }) => command), ["gh"]);
  assert.deepEqual(logbookCalls, []);
});

test("findMergeRequest returns the label names from gh and glab output", () => {
  const github = new FakeRunner(() => ok([{
    ...gh("OPEN"),
    labels: [{ id: "L1", name: "nautilus", color: "ededed" }, { id: "L2", name: "nautilus-review" }],
  }]));
  assert.deepEqual(findMergeRequest(github, GITHUB, "feat/x")?.labels, ["nautilus", "nautilus-review"]);
  const gitlab = new FakeRunner(() => ok([{ ...glab("opened"), labels: ["nautilus", "nautilus-review"] }]));
  assert.deepEqual(findMergeRequest(gitlab, GITLAB, "feat/x")?.labels, ["nautilus", "nautilus-review"]);
});

test("findMergeRequest returns no labels for an empty or missing labels field", () => {
  for (const [remote, item] of [[GITHUB, gh("OPEN")], [GITLAB, glab("opened")]] as const) {
    const empty = new FakeRunner(() => ok([{ ...item, labels: [] }]));
    assert.deepEqual(findMergeRequest(empty, remote, "feat/x")?.labels, [], `${remote} empty`);
    const missing = new FakeRunner(() => ok([item]));
    assert.deepEqual(findMergeRequest(missing, remote, "feat/x")?.labels, [], `${remote} missing`);
    const invalid = new FakeRunner(() => ok([{ ...item, labels: "nautilus-review" }]));
    assert.deepEqual(findMergeRequest(invalid, remote, "feat/x")?.labels, [], `${remote} not a list`);
  }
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
