import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { bridgeVersion, MODULE_VERSION_RANGES, moduleVersion, parseVersion, supportsVersion } from "../../src/shared/versions.ts";

test("supports versions in the approved Logbook and Charts ranges", () => {
  assert.deepEqual(MODULE_VERSION_RANGES, { logbook: "^1.1", charts: "^3.0" });
  for (const version of ["1.1.0", "1.4.2"]) {
    assert.equal(supportsVersion(version, MODULE_VERSION_RANGES.logbook), true, version);
  }
  for (const version of ["3.0.0", "3.4.2"]) {
    assert.equal(supportsVersion(version, MODULE_VERSION_RANGES.charts), true, version);
  }
});

test("refuses versions outside the ranges and malformed inputs", () => {
  for (const version of ["0.9.0", "1.0.0", "2.0.0", "1.4", "v1.0.0", "1.0.0-beta", "01.0.0", undefined]) {
    assert.equal(supportsVersion(version, MODULE_VERSION_RANGES.logbook), false, String(version));
  }
  for (const version of ["0.9.0", "1.0.0", "1.7.3", "2.0.0", "2.1.0", "4.0.0", "1.4", "v1.0.0", "1.0.0-beta", "01.0.0", undefined]) {
    assert.equal(supportsVersion(version, MODULE_VERSION_RANGES.charts), false, String(version));
  }
  for (const range of ["^1.0 ||", "|| ^2.0", "^1.0 || invalid", ""]) {
    assert.equal(supportsVersion("1.0.0", range), false, range);
  }
  assert.equal(parseVersion("1.0.0")?.patch, 0);
  assert.equal(parseVersion("1.4.2")?.minor, 4);
  assert.equal(parseVersion("1.4"), undefined);
});

test("reads the Bridge version from package.json and reports read or parse errors", () => {
  const root = mkdtempSync(join(tmpdir(), "bridge-version-test-"));
  try {
    const packagePath = join(root, "package.json");
    writeFileSync(packagePath, JSON.stringify({ version: "2.8.3" }));
    assert.deepEqual(bridgeVersion(packagePath), { version: "2.8.3" });

    const errorFor = (path: string): string => {
      const result = bridgeVersion(path);
      assert.ok("error" in result);
      return result.error;
    };
    const missingPath = join(root, "missing.json");
    assert.match(errorFor(missingPath), /ENOENT/);
    writeFileSync(packagePath, "{");
    assert.match(errorFor(packagePath), /cannot parse/);
    for (const value of [{ name: "bridge" }, { version: "invalid" }]) {
      writeFileSync(packagePath, JSON.stringify(value));
      assert.match(errorFor(packagePath), /no valid version/);
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("reads only a well-formed version record for the requested module", () => {
  assert.equal(moduleVersion('{"module":"logbook","version":"1.0.0"}', "logbook"), "1.0.0");
  assert.equal(moduleVersion('{"module":"charts","version":"1.0.0"}', "logbook"), undefined);
  assert.equal(moduleVersion('{"module":"logbook","version":"bad"}', "logbook"), undefined);
  assert.equal(moduleVersion("not json", "logbook"), undefined);
});
