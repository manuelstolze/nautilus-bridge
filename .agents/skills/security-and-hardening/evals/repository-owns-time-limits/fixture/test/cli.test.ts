import assert from "node:assert/strict";
import { test } from "node:test";
import { run } from "../src/cli.ts";

test("an unknown command is a usage error", () => {
  assert.equal(run(["format"]).exitCode, 2);
});
