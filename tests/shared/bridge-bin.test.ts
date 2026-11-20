import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { atLeast, enginesRange, minimumNodeVersion, runtimeError } from "../../bin/bridge.js";

const ROOT = fileURLToPath(new URL("../../", import.meta.url));
const BRIDGE = join(ROOT, "bin", "bridge.js");

test("checks Node versions against the engines minimum", () => {
  const minimum = minimumNodeVersion(enginesRange());
  assert.equal(minimum, "26.0.0");
  assert.equal(atLeast("26.0.0", minimum), true);
  assert.equal(atLeast("26.2.1", minimum), true);
  assert.equal(atLeast("25.9.9", minimum), false);
  assert.deepEqual(runtimeError("25.9.9", enginesRange()), {
    code: "unsupported-runtime",
    message: "bridge needs Node 26.0.0 or later, but this is Node 25.9.9",
    details: { required: "26.0.0", running: "25.9.9" },
  });
  assert.equal(runtimeError("26.0.0", enginesRange()), null);
});

test("prints the Bridge version in text and JSON", () => {
  const text = spawnSync(process.execPath, [BRIDGE, "--version"], { cwd: tmpdir(), encoding: "utf8" });
  assert.equal(text.status, 0, text.stderr);
  assert.equal(text.stdout, "bridge 1.0.0\n");

  const json = spawnSync(process.execPath, [BRIDGE, "--version", "--json"], { cwd: tmpdir(), encoding: "utf8" });
  assert.equal(json.status, 0, json.stderr);
  assert.equal(json.stdout, '{"module":"bridge","version":"1.0.0"}\n');
});

test("a symlinked bridge command shows the same help as the npm script", async () => {
  const folder = await mkdtemp(join(tmpdir(), "bridge-bin-test-"));
  try {
    const link = join(folder, "bridge");
    await symlink(BRIDGE, link);

    const linked = spawnSync(process.execPath, [link, "--help"], { cwd: folder, encoding: "utf8" });
    const npm = spawnSync("npm", ["run", "-s", "bridge", "--", "--help"], { cwd: ROOT, encoding: "utf8" });

    assert.equal(linked.status, 0, linked.stderr);
    assert.equal(npm.status, 0, npm.stderr);
    assert.deepEqual({ stdout: linked.stdout, stderr: linked.stderr }, { stdout: npm.stdout, stderr: npm.stderr });
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
});
