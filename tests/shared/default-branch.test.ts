import assert from "node:assert/strict";
import test from "node:test";
import type { CommandResult, Runner } from "../../src/shared/types.ts";
import { defaultBranchOf } from "../../src/shared/default-branch.ts";

type RunOptions = Parameters<Runner["run"]>[2];
type Call = { command: string; args: string[]; options?: RunOptions };

class FakeRunner implements Runner {
  readonly calls: Call[] = [];
  private readonly result: CommandResult;

  constructor(result: CommandResult) {
    this.result = result;
  }

  run(command: string, args: string[], options?: RunOptions): CommandResult {
    this.calls.push({ command, args, ...(options ? { options } : {}) });
    return this.result;
  }
}

const REPOSITORY = "/tmp/example-repository";
const HEAD_CALL = {
  command: "git",
  args: ["-C", REPOSITORY, "symbolic-ref", "--short", "refs/remotes/origin/HEAD"],
};

test("defaultBranchOf uses either Charts default-branch spelling", () => {
  for (const chartEntry of [
    { default_branch: "develop" },
    { "default-branch": "trunk" },
  ]) {
    const runner = new FakeRunner({ code: 1, stdout: "", stderr: "" });
    assert.equal(defaultBranchOf(runner, REPOSITORY, chartEntry), chartEntry.default_branch ?? chartEntry["default-branch"]);
    assert.deepEqual(runner.calls, []);
  }
});

test("defaultBranchOf ignores empty Charts values and uses origin/HEAD", () => {
  const runner = new FakeRunner({ code: 0, stdout: "origin/trunk\n", stderr: "" });

  assert.equal(defaultBranchOf(runner, REPOSITORY, { default_branch: "  ", "default-branch": "" }), "trunk");
  assert.deepEqual(runner.calls, [HEAD_CALL]);
});

test("defaultBranchOf falls back to main when origin/HEAD is unavailable", () => {
  for (const result of [
    { code: 1, stdout: "", stderr: "fatal: ref is not a symbolic ref" },
    { code: 0, stdout: "  \n", stderr: "" },
  ]) {
    const runner = new FakeRunner(result);
    assert.equal(defaultBranchOf(runner, REPOSITORY), "main");
    assert.deepEqual(runner.calls, [HEAD_CALL]);
  }
});
