import assert from "node:assert/strict";
import test from "node:test";
import { ChartCommandError, showChart } from "../../src/shared/charts.ts";
import type { CommandResult, Runner } from "../../src/shared/types.ts";

function lookup(result: CommandResult): { answer: ReturnType<typeof showChart>; calls: Array<{ command: string; args: string[] }> } {
  const calls: Array<{ command: string; args: string[] }> = [];
  const runner: Runner = {
    run(command, args) {
      calls.push({ command, args });
      return result;
    },
  };
  return {
    answer: showChart(runner, { command: "charts", args: [], available: true, overridden: false }, "demo"),
    calls,
  };
}

test("returns the record for a listed repository", () => {
  const entry = { id: "demo", local_path: "/work/demo", local_path_status: "ok" };
  const result = lookup({ code: 0, stdout: JSON.stringify(entry), stderr: "" });
  assert.deepEqual(result.answer, { listed: true, entry });
  assert.deepEqual(result.calls, [{
    command: "charts",
    args: ["show", "demo", "--json"],
  }]);
});

test("returns not listed for the entry-not-found code in stdout", () => {
  assert.deepEqual(lookup({
    code: 2,
    stdout: JSON.stringify({ error: { code: "entry-not-found", message: "not listed" } }),
    stderr: "",
  }).answer, { listed: false });
});

test("does not depend on the error message for entry-not-found", () => {
  assert.deepEqual(lookup({
    code: 2,
    stdout: JSON.stringify({ error: { code: "entry-not-found", message: "different wording" } }),
    stderr: "unknown entry ID: demo",
  }).answer, { listed: false });
});

test("does not treat an unknown-entry message as entry-not-found without its code", () => {
  assert.throws(() => lookup({
    code: 2,
    stdout: "unknown entry ID: demo-other",
    stderr: "",
  }), /charts show failed: unknown entry ID: demo-other/);
});

test("keeps typed Charts failure codes and details", () => {
  const result = {
    code: 1,
    stdout: JSON.stringify({ error: { code: "charts-error", message: "Charts is down", details: { repository: "demo" } } }),
    stderr: "",
  };
  assert.throws(() => lookup(result), (error) => {
    assert.ok(error instanceof ChartCommandError);
    assert.deepEqual(error.failure, {
      code: "charts-error",
      category: "external",
      message: "Charts is down",
      details: { repository: "demo" },
    });
    return true;
  });
});

test("throws the existing Charts error for another command failure", () => {
  assert.throws(() => lookup({ code: 1, stdout: "", stderr: "charts broke" }), /charts show failed: charts broke/);
});

test("throws when Charts returns a non-object record", () => {
  assert.throws(() => lookup({ code: 0, stdout: "[]", stderr: "" }), /charts show returned an invalid record/);
});
