import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { mkdtemp, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { atLeast, enginesRange, minimumNodeVersion, runtimeError } from "../../bin/bridge.js";
import { ERROR_CODES } from "../../src/shared/errors.ts";

const ROOT = fileURLToPath(new URL("../../", import.meta.url));
const BRIDGE = join(ROOT, "bin", "bridge.js");
const VERSION = (JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8")) as { version: string }).version;

test("checks Node versions against the engines minimum", () => {
  const minimum = minimumNodeVersion(enginesRange());
  assert.equal(minimum, "26.0.0");
  assert.equal(atLeast("26.0.0", minimum), true);
  assert.equal(atLeast("26.2.1", minimum), true);
  assert.equal(atLeast("25.9.9", minimum), false);
  const error = runtimeError("25.9.9", enginesRange());
  assert.deepEqual(error, {
    code: "unsupported-runtime",
    message: "bridge needs Node 26.0.0 or later, but this is Node 25.9.9",
    details: { required: "26.0.0", running: "25.9.9" },
  });
  assert.equal(error && ERROR_CODES[error.code].exitCode, 4);
  assert.equal(runtimeError("26.0.0", enginesRange()), null);
});

test("prints the Bridge version in text and JSON", () => {
  const text = spawnSync(process.execPath, [BRIDGE, "--version"], { cwd: tmpdir(), encoding: "utf8" });
  assert.equal(text.status, 0, text.stderr);
  assert.equal(text.stdout, `bridge ${VERSION}\n`);

  const json = spawnSync(process.execPath, [BRIDGE, "--version", "--json"], { cwd: tmpdir(), encoding: "utf8" });
  assert.equal(json.status, 0, json.stderr);
  assert.equal(json.stdout, `${JSON.stringify({ module: "bridge", version: VERSION })}\n`);
});

test("a symlinked bridge command on PATH matches the npm script", async () => {
  const folder = await mkdtemp(join(tmpdir(), "bridge-bin-test-"));
  try {
    const link = join(folder, "bridge");
    const environment = { ...process.env, PATH: [folder, process.env.PATH ?? ""].join(delimiter) };
    await symlink(BRIDGE, link);

    const linked = spawnSync("bridge", ["--help"], { cwd: folder, encoding: "utf8", env: environment });
    const npm = spawnSync("npm", ["run", "-s", "bridge", "--", "--help"], { cwd: ROOT, encoding: "utf8" });
    const version = spawnSync("bridge", ["--version", "--json"], { cwd: folder, encoding: "utf8", env: environment });

    assert.equal(linked.status, 0, linked.stderr);
    assert.equal(npm.status, 0, npm.stderr);
    assert.deepEqual({ stdout: linked.stdout, stderr: linked.stderr }, { stdout: npm.stdout, stderr: npm.stderr });
    assert.equal(version.status, 0, version.stderr);
    assert.equal(version.stdout, `${JSON.stringify({ module: "bridge", version: VERSION })}\n`);
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
});
