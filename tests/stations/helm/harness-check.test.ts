import assert from "node:assert/strict";
import test from "node:test";
import { blockedHint, harnessCheckProblem } from "../../../src/stations/helm/harness-check.ts";
import type { CommandResult, Runner } from "../../../src/shared/types.ts";

const PI_MODELS = [
  "provider        model                        context  max-out  thinking  images",
  "github-copilot  claude-haiku-5.5             1M       128K     yes       yes   ",
  "opencode        big-pickle                   200K     32K      yes       no    ",
  "",
].join("\n");

// A runner that answers one command and records every call.
function runnerFor(answer: CommandResult | Error): Runner & { calls: Array<{ command: string; args: string[] }> } {
  const calls: Array<{ command: string; args: string[] }> = [];
  return {
    calls,
    run(command, args) {
      calls.push({ command, args });
      if (answer instanceof Error) throw answer;
      return answer;
    },
  };
}

function answer(code: number, stdout: string, stderr = ""): CommandResult {
  return { code, stdout, stderr };
}

test("Pi passes when pi --list-models lists a model", () => {
  const runner = runnerFor(answer(0, PI_MODELS));
  assert.equal(harnessCheckProblem(runner, "pi"), undefined);
  assert.deepEqual(runner.calls, [{ command: "pi", args: ["--list-models"] }]);
});

test("Pi fails when it prints No models available, even with exit code 0", () => {
  const problem = harnessCheckProblem(runnerFor(answer(0, "No models available\n")), "pi");
  assert.ok(problem);
  assert.match(problem, /^Pi has no model on this machine/);
  assert.match(problem, /No models available/);
  assert.match(problem, /\/login/);
});

test("Pi fails when it lists only the header or nothing", () => {
  for (const stdout of ["provider  model  context\n", ""]) {
    const problem = harnessCheckProblem(runnerFor(answer(0, stdout)), "pi");
    assert.match(problem ?? "", /Pi has no model.*listed no model.*\/login/);
  }
});

test("Claude passes when claude auth status reports loggedIn: true", () => {
  const runner = runnerFor(answer(0, JSON.stringify({ loggedIn: true, authMethod: "claude.ai" })));
  assert.equal(harnessCheckProblem(runner, "claude"), undefined);
  assert.deepEqual(runner.calls, [{ command: "claude", args: ["auth", "status"] }]);
});

test("Claude fails when claude auth status reports loggedIn: false", () => {
  const problem = harnessCheckProblem(runnerFor(answer(0, JSON.stringify({ loggedIn: false }))), "claude");
  assert.ok(problem);
  assert.match(problem, /^Claude is not logged in on this machine/);
  assert.match(problem, /loggedIn: false/);
  assert.match(problem, /claude auth login/);
});

test("a nonzero exit code fails the check and quotes the harness's text", () => {
  const claude = harnessCheckProblem(runnerFor(answer(1, JSON.stringify({ loggedIn: false }), "Not logged in")), "claude");
  assert.match(claude ?? "", /Claude is not logged in.*exit code 1: Not logged in.*claude auth login/);
  const pi = harnessCheckProblem(runnerFor(answer(2, "", "boom")), "pi");
  assert.match(pi ?? "", /Pi has no model.*exit code 2: boom.*\/login/);
});

test("a missing command fails the check", () => {
  const spawned = harnessCheckProblem(runnerFor(answer(1, "", "spawnSync pi ENOENT")), "pi");
  assert.match(spawned ?? "", /Pi .*spawnSync pi ENOENT.*\/login/);
  const thrown = harnessCheckProblem(runnerFor(Object.assign(new Error("spawn claude ENOENT"), { code: "ENOENT" })), "claude");
  assert.match(thrown ?? "", /Claude .*could not run: spawn claude ENOENT.*claude auth login/);
});

test("an answer the Bridge cannot read fails the check", () => {
  const claude = harnessCheckProblem(runnerFor(answer(0, "not json")), "claude");
  assert.match(claude ?? "", /Claude .*cannot read: not json.*claude auth login/);
  const noField = harnessCheckProblem(runnerFor(answer(0, JSON.stringify({ authMethod: "none" }))), "claude");
  assert.match(noField ?? "", /cannot read/);
});

test("the blocked hint names the folder trust only for Claude", () => {
  assert.match(blockedHint("claude", "blocked", { kind: "herdr" }), /trust the folder; answer it in the pane/);
  assert.match(blockedHint("claude", "blocked", { kind: "hc", address: "t1" }), /trust the folder; answer it with hc attach t1/);
  for (const place of [{ kind: "herdr" as const }, { kind: "hc" as const, address: "t1" }]) {
    const pi = blockedHint("pi", "blocked", place);
    assert.match(pi, /\/login/);
    assert.doesNotMatch(pi, /trust/);
  }
  assert.equal(blockedHint("claude", "working", { kind: "herdr" }), "");
});
