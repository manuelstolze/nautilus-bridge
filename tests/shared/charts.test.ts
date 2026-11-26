import assert from "node:assert/strict";
import test from "node:test";
import { ChartCommandError, findCharts, listCatalogs, listCharts, showChart } from "../../src/shared/charts.ts";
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

function fakeCharts(
  entries: Record<string, Array<Record<string, unknown>>>,
  showEntries: Record<string, Record<string, unknown>> = {},
): { runner: Runner; calls: Array<{ command: string; args: string[] }> } {
  const calls: Array<{ command: string; args: string[] }> = [];
  const runner: Runner = {
    run(command, args) {
      calls.push({ command, args });
      if (args[0] === "catalog" && args[1] === "list") {
        return {
          code: 0,
          stdout: JSON.stringify({ catalogs: Object.keys(entries).map((name) => ({ name, path: `/catalogs/${name}`, remote: `git@example.test:${name}.git` })) }),
          stderr: "",
        };
      }
      if (args[0] === "find") {
        const catalogIndex = args.indexOf("--catalog");
        if (catalogIndex < 0) {
          return { code: 1, stdout: JSON.stringify({ error: { code: "usage", message: "find requires --catalog" } }), stderr: "" };
        }
        const name = args[catalogIndex + 1];
        return { code: 0, stdout: JSON.stringify({ entries: entries[name] ?? [] }), stderr: "" };
      }
      if (args[0] === "show") {
        const entry = showEntries[args[1]];
        return entry
          ? { code: 0, stdout: JSON.stringify(entry), stderr: "" }
          : { code: 2, stdout: JSON.stringify({ error: { code: "entry-not-found", message: "not listed" } }), stderr: "" };
      }
      return { code: 1, stdout: JSON.stringify({ error: { code: "usage", message: "unexpected command" } }), stderr: "" };
    },
  };
  return { runner, calls };
}

const charts = { command: "charts", args: [], available: true, overridden: false };

test("lists the registered catalogs", () => {
  const { runner, calls } = fakeCharts({ alpha: [], beta: [] });

  assert.deepEqual(listCatalogs(runner, charts), ["alpha", "beta"]);
  assert.deepEqual(calls, [{ command: "charts", args: ["catalog", "list", "--json"] }]);
});

test("searches each catalog and merges matching entries", () => {
  const { runner, calls } = fakeCharts({
    alpha: [{ type: "repository", id: "alpha-repo" }],
    beta: [{ type: "repository", id: "beta-repo" }],
  });

  assert.deepEqual(findCharts(runner, charts, "demo"), [
    { type: "repository", id: "alpha-repo" },
    { type: "repository", id: "beta-repo" },
  ]);
  assert.deepEqual(calls, [
    { command: "charts", args: ["catalog", "list", "--json"] },
    { command: "charts", args: ["find", "demo", "--catalog", "alpha", "--json"] },
    { command: "charts", args: ["find", "demo", "--catalog", "beta", "--json"] },
  ]);
});

test("returns no entries when searches have no matches", () => {
  const { runner } = fakeCharts({ alpha: [], beta: [] });

  assert.deepEqual(findCharts(runner, charts, "missing"), []);
});

test("keeps typed Charts errors for a failing search", () => {
  const { runner } = fakeCharts({ alpha: [], beta: [] });
  const failingRunner: Runner = {
    run(command, args) {
      if (args[0] === "catalog") return runner.run(command, args);
      return { code: 1, stdout: JSON.stringify({ error: { code: "charts-error", message: "Charts is down" } }), stderr: "" };
    },
  };

  assert.throws(() => findCharts(failingRunner, charts, "demo"), (error) => {
    assert.ok(error instanceof ChartCommandError);
    assert.equal(error.failure.code, "charts-error");
    return true;
  });
});

test("treats an empty catalog list as Charts unavailable", () => {
  const runner: Runner = {
    run: () => ({ code: 0, stdout: JSON.stringify({ catalogs: [] }), stderr: "" }),
  };

  assert.throws(() => listCatalogs(runner, charts), (error) => {
    assert.ok(error instanceof ChartCommandError);
    assert.match(error.message, /charts catalog create/);
    assert.match(error.message, /charts catalog clone/);
    return true;
  });
});

test("keeps the Charts message when catalog list fails", () => {
  const runner: Runner = {
    run: () => ({
      code: 1,
      stdout: JSON.stringify({ error: { code: "usage", message: "Charts catalog setup is required" } }),
      stderr: "",
    }),
  };

  assert.throws(() => listCatalogs(runner, charts), (error) => {
    assert.ok(error instanceof ChartCommandError);
    assert.equal(error.failure.message, "Charts catalog setup is required");
    assert.match(error.message, /Charts catalog setup is required/);
    return true;
  });
});

test("rejects malformed catalog list output", () => {
  const runner: Runner = {
    run: () => ({ code: 0, stdout: JSON.stringify({ catalogs: [{ path: "/catalog" }] }), stderr: "" }),
  };

  assert.throws(() => listCatalogs(runner, charts), ChartCommandError);
});

test("lists repositories from every catalog and reads each local path", () => {
  const { runner, calls } = fakeCharts({
    alpha: [
      { type: "repository", id: "alpha", remote: "git@example.test:alpha.git" },
      { type: "system", id: "platform" },
    ],
    beta: [
      { type: "repository", id: "beta", "default-branch": "main" },
      { type: "repository", id: "gamma" },
    ],
  }, {
    alpha: { id: "alpha", local_path: "/work/alpha", local_path_status: "ok" },
    beta: { id: "beta", local_path: "/work/beta", local_path_status: "ok" },
    gamma: { id: "gamma", local_path: "/work/gamma", local_path_status: "ok" },
  });

  const result = listCharts(runner, charts);

  assert.deepEqual(result.map((entry) => [entry.id, entry.local_path]), [
    ["alpha", "/work/alpha"],
    ["beta", "/work/beta"],
    ["gamma", "/work/gamma"],
  ]);
  assert.deepEqual(calls.map(({ args }) => args), [
    ["catalog", "list", "--json"],
    ["find", "--catalog", "alpha", "--json"],
    ["find", "--catalog", "beta", "--json"],
    ["show", "alpha", "--json"],
    ["show", "beta", "--json"],
    ["show", "gamma", "--json"],
  ]);
});
