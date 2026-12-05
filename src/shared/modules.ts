import { accessSync, constants, statSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, join, resolve } from "node:path";
import { bridgeError, moduleError } from "./errors.ts";
import { record } from "./json.ts";
import type { BridgeError } from "./errors.ts";
import type { CommandResult, Environment, ModuleDiscovery, ModuleLocation } from "./types.ts";

function expandPath(value: string, homeDirectory: string): string {
  if (value === "~") return homeDirectory;
  if (value.startsWith("~/")) return resolve(homeDirectory, value.slice(2));
  return resolve(value);
}

// The codes of a path that is not there: missing, or under a file.
const ABSENT_CODES = ["ENOENT", "ENOTDIR"];

export function isDirectory(path: string): boolean {
  try {
    return statSync(path).isDirectory();
  } catch (error) {
    if (ABSENT_CODES.includes((error as NodeJS.ErrnoException).code ?? "")) return false;
    throw error;
  }
}

function isExecutableFile(path: string): boolean {
  try {
    if (!statSync(path).isFile()) return false;
    accessSync(path, constants.X_OK);
    return true;
  } catch (error) {
    // A PATH folder may be missing, a file, or closed to the user.
    if ([...ABSENT_CODES, "EACCES"].includes((error as NodeJS.ErrnoException).code ?? "")) return false;
    throw error;
  }
}

function findOnPath(name: string, pathValue: string | undefined): boolean {
  if (!pathValue) return false;
  return pathValue.split(delimiter).some((folder) => folder !== "" && isExecutableFile(join(folder, name)));
}

// The modules the Bridge finds by name: on PATH, or through
// NAUTILUS_<NAME> naming a checkout. The Bridge itself never runs `lookout`;
// `bridge-specify` runs it for readiness requests with the same lookup.
export const MODULE_NAMES = ["logbook", "charts", "lookout"] as const;

function locateModule(
  name: typeof MODULE_NAMES[number],
  environment: Environment,
  homeDirectory: string,
): ModuleLocation {
  const override = environment[`NAUTILUS_${name.toUpperCase()}`]?.trim();
  if (override) {
    const script = join(expandPath(override, homeDirectory), "bin", `${name}.js`);
    let available = false;
    try {
      available = statSync(script).isFile();
    } catch {
      // A set override with no command is unavailable.
    }
    return { command: process.execPath, args: [script], available, overridden: true };
  }

  return {
    command: name,
    args: [],
    available: findOnPath(name, environment.PATH),
    overridden: false,
  };
}

export function discoverModules(
  environment: Environment = process.env,
  homeDirectory = homedir(),
): ModuleDiscovery {
  return {
    logbook: locateModule("logbook", environment, homeDirectory),
    charts: locateModule("charts", environment, homeDirectory),
    lookout: locateModule("lookout", environment, homeDirectory),
  };
}

export type ModuleRunner<Result extends CommandResult | Promise<CommandResult>> = (
  command: string,
  args: string[],
  env?: NodeJS.ProcessEnv,
) => Result;

export type ModuleTransport<Result extends CommandResult | Promise<CommandResult>> = (
  module: ModuleLocation,
  args: string[],
  env?: NodeJS.ProcessEnv,
) => Result;

export function moduleTransport<Result extends CommandResult | Promise<CommandResult>>(
  run: ModuleRunner<Result>,
): ModuleTransport<Result> {
  return (module, args, env) => run(module.command, [...module.args, ...args, "--json"], env);
}

export function moduleFailure(result: CommandResult, label: string): BridgeError {
  let value: unknown;
  try {
    value = JSON.parse(result.stdout);
  } catch {
    // Use command output when it is not JSON.
  }

  const failureValue = record(value)?.error ?? value;
  const failure = record(failureValue);
  const code = typeof failure?.code === "string" ? failure.code : "external";
  const details = record(failure?.details) ?? {};
  if (typeof failureValue === "string" && failureValue.trim()) {
    return bridgeError("external", failureValue.trim());
  }
  if (typeof failure?.message === "string" && failure.message.trim()) {
    return moduleError(code, failure.message.trim(), details);
  }

  const detail = (result.stderr || result.stdout).trim();
  const message = detail ? `${label} failed: ${detail}` : `${label} failed with exit code ${result.code}`;
  return moduleError(code, message, details);
}
