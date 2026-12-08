import assert from "node:assert/strict";
import { test } from "node:test";
import { readPage } from "../src/pages.ts";

test("readPage reads an existing page and nothing for a missing one", () => {
  assert.match(readPage(".", "home") ?? "", /title: Home/);
  assert.equal(readPage(".", "missing"), undefined);
});
