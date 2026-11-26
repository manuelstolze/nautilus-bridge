import assert from "node:assert/strict";
import test from "node:test";
import { MODULE_VERSION_RANGES, moduleVersion, parseVersion, supportsVersion } from "../../src/shared/versions.ts";

test("supports versions in the approved Logbook and Charts ranges", () => {
  assert.deepEqual(MODULE_VERSION_RANGES, { logbook: "^1.1", charts: "^1.0 || ^2.0" });
  for (const version of ["1.1.0", "1.4.2"]) {
    assert.equal(supportsVersion(version, MODULE_VERSION_RANGES.logbook), true, version);
    assert.equal(supportsVersion(version, MODULE_VERSION_RANGES.charts), true, version);
  }
  for (const version of ["1.0.0", "1.7.3", "2.0.0"]) {
    assert.equal(supportsVersion(version, MODULE_VERSION_RANGES.charts), true, version);
  }
});

test("refuses versions outside the ranges and malformed inputs", () => {
  for (const version of ["0.9.0", "1.0.0", "2.0.0", "1.4", "v1.0.0", "1.0.0-beta", "01.0.0", undefined]) {
    assert.equal(supportsVersion(version, MODULE_VERSION_RANGES.logbook), false, String(version));
  }
  for (const version of ["0.9.0", "3.0.0", "1.4", "v1.0.0", "1.0.0-beta", "01.0.0", undefined]) {
    assert.equal(supportsVersion(version, MODULE_VERSION_RANGES.charts), false, String(version));
  }
  for (const range of ["^1.0 ||", "|| ^2.0", "^1.0 || invalid", ""]) {
    assert.equal(supportsVersion("1.0.0", range), false, range);
  }
  assert.equal(parseVersion("1.0.0")?.patch, 0);
  assert.equal(parseVersion("1.4.2")?.minor, 4);
  assert.equal(parseVersion("1.4"), undefined);
});

test("reads only a well-formed version record for the requested module", () => {
  assert.equal(moduleVersion('{"module":"logbook","version":"1.0.0"}', "logbook"), "1.0.0");
  assert.equal(moduleVersion('{"module":"charts","version":"1.0.0"}', "logbook"), undefined);
  assert.equal(moduleVersion('{"module":"logbook","version":"bad"}', "logbook"), undefined);
  assert.equal(moduleVersion("not json", "logbook"), undefined);
});
