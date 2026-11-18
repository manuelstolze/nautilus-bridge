import assert from "node:assert/strict";
import test from "node:test";
import { showChart } from "../../src/shared/charts.ts";
import type { CommandResult, Runner } from "../../src/shared/types.ts";

function lookup(result: CommandResult): { answer: ReturnType<typeof showChart>; calls: Array<{ command: string; args: string[] }> } {
  const calls: Array<{ command: string; args: string[] }> = [];
  const runner: Runner = {
    run(command, args) {
      calls.push({ command, args });
      return result;
    },
  };
  return { answer: showChart(runner, "/charts", "demo"), calls };
}

test("returns the record for a listed repository", () => {
  const entry = { id: "demo", local_path: "/work/demo", local_path_status: "ok" };
  const result = lookup({ code: 0, stdout: JSON.stringify(entry), stderr: "" });
  assert.deepEqual(result.answer, { listed: true, entry });
  assert.deepEqual(result.calls, [{
    command: "npm",
    args: ["--prefix", "/charts", "run", "-s", "charts", "--", "show", "demo", "--json"],
  }]);
});

test("returns not listed when stdout names the requested repository", () => {
  assert.deepEqual(lookup({
    code: 2,
    stdout: JSON.stringify({ error: "unknown entry ID: demo" }),
    stderr: "",
  }).answer, { listed: false });
});

test("returns not listed when stderr names the requested repository", () => {
  assert.deepEqual(lookup({
    code: 2,
    stdout: "",
    stderr: "unknown entry ID: demo",
  }).answer, { listed: false });
});

test("throws when the unknown entry names a repository with the requested ID as a prefix", () => {
  assert.throws(() => lookup({
    code: 2,
    stdout: "unknown entry ID: demo-other",
    stderr: "",
  }), /charts show failed: unknown entry ID: demo-other/);
});

test("throws the existing Charts error for another command failure", () => {
  assert.throws(() => lookup({ code: 1, stdout: "", stderr: "charts broke" }), /charts show failed: charts broke/);
});

test("throws when Charts returns a non-object record", () => {
  assert.throws(() => lookup({ code: 0, stdout: "[]", stderr: "" }), /charts show returned an invalid record/);
});
