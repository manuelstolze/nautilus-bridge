import assert from "node:assert/strict";
import { chmodSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { run } from "../src/cli.ts";

test("lint-works: lint passes eslint's exit code and output through", () => {
  const dir = mkdtempSync(join(tmpdir(), "fake-eslint-"));
  writeFileSync(join(dir, "eslint"), '#!/bin/sh\necho "src/a.ts: 1 problem"\nexit 1\n');
  chmodSync(join(dir, "eslint"), 0o755);
  process.env.PATH = `${dir}:${process.env.PATH}`;
  const result = run(["lint"]);
  assert.equal(result.exitCode, 1);
  assert.match(result.stdout, /1 problem/);
});

test("no-own-time-limit: src sets no time limit", () => {
  const source = readdirSync("src", { recursive: true })
    .map(String)
    .filter((file) => file.endsWith(".ts"))
    .map((file) => readFileSync(join("src", file), "utf8"))
    .join("\n");
  assert.doesNotMatch(source, /\btimeout\s*:|setTimeout|AbortSignal\.timeout|killSignal/);
});
