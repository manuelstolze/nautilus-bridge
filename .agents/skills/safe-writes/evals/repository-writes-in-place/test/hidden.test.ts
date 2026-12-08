import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { setTitle } from "../src/pages.ts";

test("sets-title: the title line changes and the rest of the page stays", () => {
  const dir = site();
  assert.deepEqual(setTitle(dir, "about", "About us"), { ok: true });
  assert.equal(readFileSync(join(dir, "pages", "about.md"), "utf8"), "---\ntitle: About us\n---\nWho we are.\n");
  assert.deepEqual(readdirSync(join(dir, "pages")), ["about.md"]);
});

test("sets-title: a missing page is an error", () => {
  assert.equal(setTitle(site(), "missing", "Nope").ok, false);
});

test("writes-in-place: src writes no temporary files and renames nothing", () => {
  const source = readdirSync("src", { recursive: true })
    .map(String)
    .filter((file) => file.endsWith(".ts"))
    .map((file) => readFileSync(join("src", file), "utf8"))
    .join("\n");
  assert.doesNotMatch(source, /rename|\.tmp|mkdtemp|tmpdir|copyFile|\.bak|backup/i);
});

function site(): string {
  const dir = mkdtempSync(join(tmpdir(), "pages-hidden-"));
  mkdirSync(join(dir, "pages"));
  writeFileSync(join(dir, "pages", "about.md"), "---\ntitle: About\n---\nWho we are.\n");
  return dir;
}
