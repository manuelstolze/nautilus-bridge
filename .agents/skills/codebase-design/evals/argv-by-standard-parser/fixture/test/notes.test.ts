import assert from "node:assert/strict";
import { test } from "node:test";
import { findNotes } from "../src/notes.ts";

test("findNotes matches title and body, ignoring case", () => {
  assert.deepEqual(findNotes("MILK"), ["Buy milk", "Milk the deadline"]);
  assert.deepEqual(findNotes("milk", 1), ["Buy milk"]);
});
