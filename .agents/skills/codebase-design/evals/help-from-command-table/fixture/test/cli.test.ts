import assert from "node:assert/strict";
import { test } from "node:test";
import { run } from "../src/cli.ts";

test("list prints every note", () => {
  assert.equal(run(["list"]).stdout, "groceries\nideas\nreading-list");
});

test("--help lists the commands", () => {
  assert.match(run(["--help"]).stdout, /list\s+List all notes/);
});
