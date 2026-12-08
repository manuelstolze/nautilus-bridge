import assert from "node:assert/strict";
import { test } from "node:test";
import { headings } from "../src/notes.ts";

test("headings skips headings inside code fences", () => {
  assert.deepEqual(headings("## One\n```md\n## Not a heading\n```\n## Two\n"), ["One", "Two"]);
});
