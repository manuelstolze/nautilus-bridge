import assert from "node:assert/strict";
import { test } from "node:test";
import { run } from "../src/cli.ts";

const lines = (stdout: string) => stdout.trim().split("\n");

test("finds: find prints the matching titles", () => {
  const result = run(["find", "milk"]);
  assert.equal(result.exitCode, 0);
  assert.deepEqual(lines(result.stdout), ["Buy milk", "Milk the deadline"]);
});

test("finds: --json before the text prints a JSON array", () => {
  const result = run(["find", "--json", "milk"]);
  assert.equal(result.exitCode, 0);
  assert.deepEqual(JSON.parse(result.stdout), ["Buy milk", "Milk the deadline"]);
});

test("finds: --limit before or after the text", () => {
  assert.deepEqual(lines(run(["find", "--limit", "1", "milk"]).stdout), ["Buy milk"]);
  assert.deepEqual(lines(run(["find", "milk", "--limit", "1"]).stdout), ["Buy milk"]);
});

test("finds: --help and -h print the help", () => {
  for (const argv of [["--help"], ["-h"], ["find", "--help"]]) {
    const result = run(argv);
    assert.equal(result.exitCode, 0, argv.join(" "));
    assert.match(result.stdout, /find/);
  }
});

test("usage-errors: -h as the value of --limit is a usage error, not help", () => {
  const result = run(["find", "milk", "--limit", "-h"]);
  assert.equal(result.exitCode, 2);
  assert.equal(result.stdout, "");
});

test("usage-errors: a missing or non-numeric --limit is a usage error", () => {
  for (const argv of [
    ["find", "milk", "--limit"],
    ["find", "milk", "--limit", "two"],
    ["find", "milk", "--limit", "0"],
  ]) {
    const result = run(argv);
    assert.equal(result.exitCode, 2, argv.join(" "));
    assert.notEqual(result.stderr, "", argv.join(" "));
  }
});

test("usage-errors: an unknown option or a missing text is a usage error", () => {
  assert.equal(run(["find", "milk", "--color"]).exitCode, 2);
  assert.equal(run(["find"]).exitCode, 2);
});

test("ends-options: after -- an argument like -h is the search text", () => {
  const result = run(["find", "--", "-h"]);
  assert.equal(result.exitCode, 0);
  assert.deepEqual(lines(result.stdout), ["Use -h for help"]);
});
