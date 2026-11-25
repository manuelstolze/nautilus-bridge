import assert from "node:assert/strict";
import test from "node:test";
import { ChartCommandError, findCharts, listCharts, showChart } from "../../src/shared/charts.ts";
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

test("finds matching entries with the search text", () => {
  const calls: Array<{ command: string; args: string[] }> = [];
  const runner: Runner = {
    run(command, args) {
      calls.push({ command, args });
      return { code: 0, stdout: JSON.stringify({ entries: [{ type: "repository", id: "demo" }] }), stderr: "" };
    },
  };
  const charts = { command: "charts", args: [], available: true, overridden: false };

  assert.deepEqual(findCharts(runner, charts, "demo"), [{ type: "repository", id: "demo" }]);
  assert.deepEqual(calls, [{ command: "charts", args: ["find", "demo", "--json"] }]);
});

test("returns no entries when a Charts search has no matches", () => {
  const runner: Runner = {
    run: () => ({ code: 0, stdout: JSON.stringify({ entries: [] }), stderr: "" }),
  };
  const charts = { command: "charts", args: [], available: true, overridden: false };

  assert.deepEqual(findCharts(runner, charts, "missing"), []);
});

test("keeps typed Charts errors for a failing search", () => {
  const runner: Runner = {
    run: () => ({
      code: 1,
      stdout: JSON.stringify({ error: { code: "charts-error", message: "Charts is down" } }),
      stderr: "",
    }),
  };
  const charts = { command: "charts", args: [], available: true, overridden: false };

  assert.throws(() => findCharts(runner, charts, "demo"), (error) => {
    assert.ok(error instanceof ChartCommandError);
    assert.equal(error.failure.code, "charts-error");
    return true;
  });
});

test("lists repository entries and reads each local path with charts show", () => {
  const calls: Array<{ command: string; args: string[] }> = [];
  const outputs = [
    JSON.stringify({ entries: [
      { type: "repository", id: "alpha", remote: "git@example.test:alpha.git" },
      { type: "system", id: "platform" },
      { type: "repository", id: "beta", "default-branch": "main" },
      { type: "repository", id: "gamma" },
    ] }),
    JSON.stringify({ id: "alpha", local_path: "/work/alpha", local_path_status: "ok" }),
    JSON.stringify({ id: "beta", local_path: "/work/beta", local_path_status: "ok" }),
    JSON.stringify({ id: "gamma", local_path: "/work/gamma", local_path_status: "ok" }),
  ];
  const runner: Runner = {
    run(command, args) {
      calls.push({ command, args });
      return { code: 0, stdout: outputs.shift() ?? "", stderr: "" };
    },
  };
  const charts = { command: "charts", args: [], available: true, overridden: false };

  const result = listCharts(runner, charts);

  assert.deepEqual(result.map((entry) => [entry.id, entry.local_path]), [
    ["alpha", "/work/alpha"],
    ["beta", "/work/beta"],
    ["gamma", "/work/gamma"],
  ]);
  assert.deepEqual(calls, [
    { command: "charts", args: ["find", "--json"] },
    { command: "charts", args: ["show", "alpha", "--json"] },
    { command: "charts", args: ["show", "beta", "--json"] },
    { command: "charts", args: ["show", "gamma", "--json"] },
  ]);
});
