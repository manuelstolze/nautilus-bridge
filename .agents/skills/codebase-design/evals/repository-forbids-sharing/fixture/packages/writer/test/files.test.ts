import assert from "node:assert/strict";
import { test } from "node:test";
import { firstLine } from "../src/files.ts";

test("firstLine is the note's heading", () => {
  assert.equal(firstLine(" Ideas "), "# Ideas");
});
