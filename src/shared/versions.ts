import { readFileSync } from "node:fs";
import { dirname } from "node:path";
import { moduleTransport } from "./modules.ts";
import type { CommandResult, ModuleLocation } from "./types.ts";
import { fileURLToPath } from "node:url";

export const MODULE_VERSION_RANGES = {
  logbook: "^2.0 || ^0.1",
  charts: "^4.0 || ^0.1",
  lookout: "^2.0 || ^0.1",
  library: "^2.0 || ^0.1",
} as const;

export type ModuleName = keyof typeof MODULE_VERSION_RANGES;
export type ModuleVersionCheck = { supported: boolean; version?: string | undefined; reason?: string };
export type BridgeVersion = { version: string } | { error: string };
type Version = { major: number; minor: number; patch: number };

export function bridgeVersion(
  packagePath = fileURLToPath(new URL("../../package.json", import.meta.url)),
): BridgeVersion {
  let content: string;
  try {
    content = readFileSync(packagePath, "utf8");
  } catch (error) {
    // Every read failure is reported to the caller as the result's error.
    return { error: error instanceof Error ? error.message : String(error) };
  }
  let record: unknown;
  try {
    record = JSON.parse(content);
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    return { error: `cannot parse ${packagePath}: ${reason}` };
  }
  if (!record || typeof record !== "object" || Array.isArray(record)) {
    return { error: `${packagePath} has no valid version` };
  }
  const version = (record as Record<string, unknown>).version;
  if (typeof version !== "string" || !parseVersion(version)) {
    return { error: `${packagePath} has no valid version` };
  }
  return { version };
}

export function parseVersion(value: unknown): Version | undefined {
  if (typeof value !== "string") return undefined;
  const match = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.exec(value);
  if (!match) return undefined;
  return { major: Number(match[1]), minor: Number(match[2]), patch: Number(match[3]) };
}

function parseCaretRange(range: string): Version | undefined {
  const match = /^\^(0|[1-9]\d*)\.(0|[1-9]\d*)(?:\.(0|[1-9]\d*))?$/.exec(range);
  if (!match) return undefined;
  return { major: Number(match[1]), minor: Number(match[2]), patch: Number(match[3] ?? "0") };
}

function compare(left: Version, right: Version): number {
  return left.major - right.major || left.minor - right.minor || left.patch - right.patch;
}

function supportsCaretRange(version: Version, minimum: Version): boolean {
  if (compare(version, minimum) < 0) return false;

  const upperBound =
    minimum.major > 0
      ? { major: minimum.major + 1, minor: 0, patch: 0 }
      : minimum.minor > 0
        ? { major: 0, minor: minimum.minor + 1, patch: 0 }
        : { major: 0, minor: 0, patch: minimum.patch + 1 };
  return compare(version, upperBound) < 0;
}

export function supportsVersion(versionValue: unknown, range: string): boolean {
  const version = parseVersion(versionValue);
  if (!version) return false;

  const minimums = range.split("||").map((part) => parseCaretRange(part.trim()));
  if (minimums.length === 0 || minimums.some((minimum) => minimum === undefined)) return false;
  return minimums.some((minimum) => minimum !== undefined && supportsCaretRange(version, minimum));
}

export async function checkModuleVersion(
  location: ModuleLocation,
  module: ModuleName,
  run: (command: string, args: string[]) => CommandResult | Promise<CommandResult>,
): Promise<ModuleVersionCheck> {
  const range = MODULE_VERSION_RANGES[module];
  if (!location.available) {
    return { supported: false, reason: location.unavailableReason ?? "command was not found" };
  }

  let result: CommandResult;
  try {
    result = await moduleTransport(run)(location, ["--version"]);
  } catch {
    // A module that cannot run is unsupported; the reason says so.
    return { supported: false, reason: `version could not be read; supported range is ${range}` };
  }
  const version = result.code === 0 ? moduleVersion(result.stdout, module) : undefined;
  if (supportsVersion(version, range)) return { supported: true, version };
  return {
    supported: false,
    version,
    reason: version
      ? `version ${version} is outside supported range ${range}`
      : `version could not be read; supported range is ${range}`,
  };
}

export function logbookVersionMessage(check: ModuleVersionCheck, location: ModuleLocation): string {
  // An override runs <checkout>/bin/logbook.js; any other Logbook is the Homebrew formula.
  const script = location.overridden ? location.args[0] : undefined;
  const update = script ? `git pull && npm ci in ${dirname(dirname(script))}` : "brew upgrade nautilus-logbook";
  return `Logbook version ${check.version ?? "unknown"} is not supported. Supported range is ${MODULE_VERSION_RANGES.logbook}. Update it with ${update}.`;
}

export function moduleVersion(output: string, module: ModuleName): string | undefined {
  try {
    const value: unknown = JSON.parse(output);
    if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
    const record = value as Record<string, unknown>;
    return record.module === module && typeof record.version === "string" && parseVersion(record.version)
      ? record.version
      : undefined;
  } catch {
    return undefined;
  }
}
