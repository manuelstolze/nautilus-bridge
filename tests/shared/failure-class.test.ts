import assert from "node:assert/strict";
import test from "node:test";
import { ERROR_CODES } from "../../src/shared/errors.ts";
import { classifyFailure, toolLoginFailure } from "../../src/shared/failure-class.ts";
import type { CommandResult, Runner } from "../../src/shared/types.ts";
import { findMergeRequest, RefreshError } from "../../src/stations/radio/refresh.ts";
import { hasUncommittedWork, WorktreeError } from "../../src/stations/helm/worktree.ts";

const failed = (stderr: string, code = 1): CommandResult => ({ code, stdout: "", stderr });

test("unauthenticated is an external error with exit code 4", () => {
  assert.deepEqual(ERROR_CODES.unauthenticated, {
    category: "external",
    exitCode: 4,
    meaning: "a tool's login is missing or was rejected",
  });
});

test("each error code falls into the retry, stop, or skip class", () => {
  const cases: Array<[string, string]> = [
    ["external", "retry"],
    ["remote-unreachable", "retry"],
    ["unauthenticated", "stop"],
    ["usage", "stop"],
    ["module-version-unsupported", "stop"],
    ["logbook-unavailable", "stop"],
    ["unsupported-runtime", "stop"],
    ["repository-unavailable", "skip"],
    ["entry-not-found", "skip"],
    ["some-unknown-code", "retry"],
  ];
  for (const [code, expected] of cases) assert.equal(classifyFailure({ code }), expected, code);
});

test("gh exit code 4 is a login failure, and other gh exit codes are not", () => {
  assert.equal(toolLoginFailure("gh", failed("To get started with GitHub CLI, please run:  gh auth login", 4)), true);
  assert.equal(toolLoginFailure("gh", failed("HTTP 401: Bad credentials", 1)), false);
  assert.equal(toolLoginFailure("gh", { code: 0, stdout: "", stderr: "" }), false);
});

test("known glab and git login messages are login failures", () => {
  const cases: Array<["glab" | "git", string]> = [
    ["glab", "To authenticate, run `glab auth login`."],
    ["glab", "GET https://gitlab.example/api/v4/projects: 401 Unauthorized"],
    ["git", "fatal: Authentication failed for 'https://gitlab.example/group/demo.git/'"],
    ["git", "git@github.com: Permission denied (publickey)."],
    ["git", "fatal: could not read Username for 'https://github.com': terminal prompts disabled"],
  ];
  for (const [tool, message] of cases) assert.equal(toolLoginFailure(tool, failed(message)), true, message);
});

test("an unknown message is not a login failure", () => {
  assert.equal(toolLoginFailure("glab", failed("connection reset by peer")), false);
  assert.equal(toolLoginFailure("git", failed("fatal: couldn't find remote ref")), false);
  assert.equal(toolLoginFailure("glab", { code: 0, stdout: "401 Unauthorized", stderr: "" }), false);
});

function runner(result: CommandResult): Runner {
  return { run: () => result };
}

function refreshFailure(remote: string, result: CommandResult): RefreshError {
  try {
    findMergeRequest(runner(result), remote, "feat/x");
  } catch (error) {
    assert.ok(error instanceof RefreshError);
    return error;
  }
  assert.fail("findMergeRequest did not throw");
}

test("the radio raises unauthenticated for a gh or glab login failure, and external otherwise", () => {
  const gh = refreshFailure("git@github.com:example/demo.git", failed("gh auth login", 4));
  assert.equal(gh.kind, "host");
  assert.equal(gh.failure?.code, "unauthenticated");
  assert.equal(gh.message, "gh pr list failed: gh auth login");

  const glab = refreshFailure("git@gitlab.example:group/demo.git", failed("401 Unauthorized"));
  assert.equal(glab.failure?.code, "unauthenticated");

  const other = refreshFailure("git@github.com:example/demo.git", failed("HTTP 502: Bad Gateway"));
  assert.equal(other.kind, "host");
  assert.equal(other.failure, undefined);
});

test("the helm raises unauthenticated for a Git login failure, and no typed failure otherwise", () => {
  const worktree = { path: "/work/demo", branch: "feat/x", linked: true };
  const thrown = (result: CommandResult): WorktreeError => {
    try {
      hasUncommittedWork(runner(result), worktree);
    } catch (error) {
      assert.ok(error instanceof WorktreeError);
      return error;
    }
    assert.fail("hasUncommittedWork did not throw");
  };
  assert.equal(thrown(failed("fatal: Authentication failed for 'https://x'")).failure?.code, "unauthenticated");
  assert.equal(thrown(failed("fatal: not a git repository")).failure, undefined);
});
