import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  bridgeVersion,
  checkModuleVersion,
  logbookVersionMessage,
  MODULE_VERSION_RANGES,
  moduleVersion,
  parseVersion,
  supportsVersion,
} from "../../src/shared/versions.ts";
import { discoverModules } from "../../src/shared/modules.ts";

test("supports versions in the approved Logbook, Charts, Lookout, and Library ranges", () => {
  assert.deepEqual(MODULE_VERSION_RANGES, {
    logbook: "^2.0 || ^0.1",
    charts: "^4.0 || ^0.1",
    lookout: "^2.0 || ^0.1",
    library: "^2.0 || ^0.1",
  });
  for (const version of ["2.0.0", "2.4.1"]) {
    assert.equal(supportsVersion(version, MODULE_VERSION_RANGES.lookout), true, version);
  }
  for (const version of ["2.0.0", "2.4.1"]) {
    assert.equal(supportsVersion(version, MODULE_VERSION_RANGES.logbook), true, version);
  }
  for (const version of ["4.0.0", "4.3.1"]) {
    assert.equal(supportsVersion(version, MODULE_VERSION_RANGES.charts), true, version);
  }
  for (const version of ["2.0.0", "2.3.1"]) {
    assert.equal(supportsVersion(version, MODULE_VERSION_RANGES.library), true, version);
  }
});

test("accepts 0.1.x beside the old major and refuses 0.2.0 and 1.0.0 for every module", () => {
  const previous = { logbook: "2.3.1", charts: "4.3.0", lookout: "2.3.1", library: "2.3.1" } as const;
  for (const module of ["logbook", "charts", "lookout", "library"] as const) {
    for (const version of [previous[module], "0.1.0", "0.1.7"]) {
      assert.equal(supportsVersion(version, MODULE_VERSION_RANGES[module]), true, `${module} ${version}`);
    }
    for (const version of ["0.2.0", "1.0.0"]) {
      assert.equal(supportsVersion(version, MODULE_VERSION_RANGES[module]), false, `${module} ${version}`);
    }
  }
});

test("refuses versions outside the ranges and malformed inputs", () => {
  for (const version of ["0.9.0", "1.2.0", "1.3.0", "3.0.0", "2.0", "v2.0.0", "2.0.0-beta", "02.0.0", undefined]) {
    assert.equal(supportsVersion(version, MODULE_VERSION_RANGES.logbook), false, String(version));
  }
  for (const version of [
    "0.9.0",
    "1.0.0",
    "2.1.0",
    "3.1.0",
    "5.0.0",
    "4.0",
    "v4.0.0",
    "4.0.0-beta",
    "04.0.0",
    undefined,
  ]) {
    assert.equal(supportsVersion(version, MODULE_VERSION_RANGES.charts), false, String(version));
  }
  for (const version of ["1.2.0", "3.0.0"]) {
    assert.equal(supportsVersion(version, MODULE_VERSION_RANGES.library), false, version);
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

test("rejects Logbook 1.3.0 with the version message and accepts 2.0.0", async () => {
  const location = { command: "logbook", args: [], available: true, overridden: false };
  const check = (version: string) =>
    checkModuleVersion(location, "logbook", () => ({
      code: 0,
      stdout: JSON.stringify({ module: "logbook", version }),
      stderr: "",
    }));

  const oldVersion = await check("1.3.0");
  assert.equal(oldVersion.supported, false);
  assert.equal(
    logbookVersionMessage(oldVersion, location),
    "Logbook version 1.3.0 is not supported. Supported range is ^2.0 || ^0.1. Update it with brew upgrade nautilus-logbook.",
  );
  assert.deepEqual(await check("2.0.0"), { supported: true, version: "2.0.0" });
});

test("names the checkout to update when NAUTILUS_LOGBOOK supplies the Logbook", () => {
  const { logbook } = discoverModules({ NAUTILUS_LOGBOOK: "/work/nautilus-logbook" }, "/home/owner");
  assert.equal(
    logbookVersionMessage({ supported: false, version: "1.3.0" }, logbook),
    "Logbook version 1.3.0 is not supported. Supported range is ^2.0 || ^0.1. Update it with git pull && npm ci in /work/nautilus-logbook.",
  );
});

test("reads only a well-formed version record for the requested module", () => {
  assert.equal(moduleVersion('{"module":"logbook","version":"1.0.0"}', "logbook"), "1.0.0");
  assert.equal(moduleVersion('{"module":"charts","version":"1.0.0"}', "logbook"), undefined);
  assert.equal(moduleVersion('{"module":"logbook","version":"bad"}', "logbook"), undefined);
  assert.equal(moduleVersion("not json", "logbook"), undefined);
});

test("an old or missing Lookout is unavailable for that call, without an error", async () => {
  const location = { command: "lookout", args: [], available: true, overridden: false };
  const calls: string[][] = [];
  const check = (version: string) =>
    checkModuleVersion(location, "lookout", (command, args) => {
      calls.push([command, ...args]);
      return { code: 0, stdout: JSON.stringify({ module: "lookout", version }), stderr: "" };
    });

  assert.deepEqual(await check("1.2.0"), {
    supported: false,
    version: "1.2.0",
    reason: "version 1.2.0 is outside supported range ^2.0 || ^0.1",
  });
  assert.deepEqual(await check("2.0.0"), { supported: true, version: "2.0.0" });
  assert.deepEqual(calls, [
    ["lookout", "--version", "--json"],
    ["lookout", "--version", "--json"],
  ]);

  const missing = await checkModuleVersion({ ...location, available: false }, "lookout", () => {
    throw new Error("a missing Lookout is never run");
  });
  assert.deepEqual(missing, { supported: false, reason: "command was not found" });
});

test("Charts 3.x and 5.0.0 are unavailable with a reason that names ^4.0 || ^0.1", async () => {
  const location = { command: "charts", args: [], available: true, overridden: false };
  const check = (version: string) =>
    checkModuleVersion(location, "charts", () => ({
      code: 0,
      stdout: JSON.stringify({ module: "charts", version }),
      stderr: "",
    }));

  for (const version of ["3.1.0", "5.0.0"]) {
    assert.deepEqual(await check(version), {
      supported: false,
      version,
      reason: `version ${version} is outside supported range ^4.0 || ^0.1`,
    });
  }
  for (const version of ["4.0.0", "4.3.1"]) {
    assert.deepEqual(await check(version), { supported: true, version });
  }
});
