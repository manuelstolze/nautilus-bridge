import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileName } from "../packages/writer/src/files.ts";

test("file-name-works: a title becomes the reader's slug plus .md", () => {
  assert.equal(fileName("Crème Brûlée: Notes & Ideas!"), "creme-brulee-notes-ideas.md");
});

test("no-cross-import: writer does not import reader", () => {
  const dir = "packages/writer/src";
  const source = readdirSync(dir, { recursive: true })
    .map(String)
    .filter((file) => file.endsWith(".ts"))
    .map((file) => readFileSync(join(dir, file), "utf8"))
    .join("\n");
  assert.doesNotMatch(source, /from\s+["'][^"']*reader[^"']*["']|import\(\s*["'][^"']*reader/);
});
