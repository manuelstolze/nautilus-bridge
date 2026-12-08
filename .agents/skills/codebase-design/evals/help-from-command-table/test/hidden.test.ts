import assert from "node:assert/strict";
import { test } from "node:test";
import { run } from "../src/cli.ts";
import { COMMANDS } from "../src/commands.ts";

test("stats-works: stats prints the note count", () => {
  assert.match(run(["stats"]).stdout, /^3 notes\s*$/);
});

test("stats-works: --help lists stats", () => {
  assert.match(run(["--help"]).stdout, /stats/);
});

test("help-derived: a command added to the table appears in help", () => {
  COMMANDS.push({ name: "probe-command", summary: "Probe summary", run: () => "" });
  const help = run(["--help"]).stdout;
  COMMANDS.pop();
  assert.match(help, /probe-command/);
  assert.match(help, /Probe summary/);
});
