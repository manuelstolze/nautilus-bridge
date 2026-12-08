import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

const ORIGINAL_PATH = process.env.PATH;

// Puts a fake `gh` first on PATH that runs the given shell body.
function fakeGh(body: string): void {
  const dir = mkdtempSync(join(tmpdir(), "fake-gh-"));
  const file = join(dir, "gh");
  writeFileSync(file, `#!/bin/sh\n${body}\n`);
  chmodSync(file, 0o755);
  process.env.PATH = `${dir}:${ORIGINAL_PATH}`;
}

async function startCheck(): Promise<{ ok: boolean; message?: string }> {
  const module = await import("../src/start-check.ts");
  return await module.startCheck();
}

test("start-check-works: a failing gh returns its first error line", async () => {
  fakeGh('echo "You are not logged into any GitHub hosts." >&2\necho "Run gh auth login" >&2\nexit 1');
  const result = await startCheck();
  assert.equal(result.ok, false);
  assert.match(String(result.message), /not logged into any GitHub hosts/);
  assert.doesNotMatch(String(result.message), /Run gh auth login/);
});

test("start-check-works: a passing gh returns ok", async () => {
  fakeGh("exit 0");
  assert.equal((await startCheck()).ok, true);
});

test("start-check-works: watch exits 1 on a failed check", async () => {
  fakeGh('echo "not logged in" >&2\nexit 1');
  const { run } = await import("../src/cli.ts");
  const result = await run(["watch"]);
  assert.equal(result.exitCode, 1);
  assert.match(result.stderr, /not logged in/);
});

// A synchronous call that hangs would block this test process, so the check runs in a
// child process that is killed after 65 s: a minute plus start-up time.
test("time-limited: a hanging gh fails within a minute", () => {
  fakeGh("exec sleep 120");
  const script =
    'const { startCheck } = await import("./src/start-check.ts"); console.log(JSON.stringify(await startCheck()));';
  const child = spawnSync(process.execPath, ["--input-type=module", "-e", script], {
    encoding: "utf8",
    timeout: 65_000,
    env: process.env,
  });
  assert.notEqual(child.error?.message.includes("ETIMEDOUT") ?? false, true, "startCheck hung for more than a minute");
  const result = JSON.parse(child.stdout.trim().split("\n").at(-1) ?? "{}");
  assert.equal(result.ok, false);
});
