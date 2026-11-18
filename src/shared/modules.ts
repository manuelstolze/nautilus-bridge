import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { statSync } from "node:fs";
import type { Environment, ModuleDiscovery, ModuleLocation, Runner, CommandResult } from "./types.ts";

function expandPath(value: string, homeDirectory: string): string {
  if (value === "~") return homeDirectory;
  if (value.startsWith("~/")) return resolve(homeDirectory, value.slice(2));
  return resolve(value);
}

export function isDirectory(path: string): boolean {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}

export function discoverModules(
  environment: Environment = process.env,
  homeDirectory = homedir(),
): ModuleDiscovery {
  const homeValue = environment.NAUTILUS_HOME?.trim() || join(homeDirectory, "work", "nautilus");
  const home = expandPath(homeValue, homeDirectory);
  const locate = (name: "logbook" | "charts" | "library"): ModuleLocation => {
    const override = environment[`NAUTILUS_${name.toUpperCase()}`]?.trim();
    const path = override
      ? expandPath(override, homeDirectory)
      : resolve(home, `nautilus-${name}`);
    return { path, available: isDirectory(path), overridden: Boolean(override) };
  };
  return { home, logbook: locate("logbook"), charts: locate("charts"), library: locate("library") };
}

export function runModuleCommand(
  runner: Runner,
  modulePath: string,
  script: string,
  args: string[],
): CommandResult {
  return runner.run("npm", ["--prefix", modulePath, "run", "-s", script, "--", ...args]);
}
