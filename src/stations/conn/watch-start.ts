import type { ErrorCode } from "../../shared/errors.ts";
import { machineName } from "../../shared/machine.ts";
import { discoverModules } from "../../shared/modules.ts";
import {
  bridgeVersion as readBridgeVersion,
  checkModuleVersion,
  logbookVersionMessage,
  MODULE_VERSION_RANGES,
  parseVersion,
  type BridgeVersion,
} from "../../shared/versions.ts";
import type { HostTool } from "../../shared/remote.ts";
import type { ModuleDiscovery, Runner } from "../../shared/types.ts";
import { readDelegateTemplate } from "../helm/delegate-prompt.ts";
import { readReviewTemplate } from "../helm/review-prompt.ts";
import { detectBackend, NOT_IN_HERDR_MESSAGE, type Backend } from "../helm/backend.ts";
import { hcVersionProblem } from "../helm/hc-agent-pane.ts";
import { HOST_TIMEOUT_MS } from "../radio/refresh.ts";
import { watchEvent, type WatchEvent } from "../../shared/watch-events.ts";
import type { WatchDependencies } from "./watch.ts";
import { WATCH, errorMessage } from "./watch-support.ts";
import type { WatchArguments } from "./watch-arguments.ts";

// The checks before the watcher starts, and the Bridge version check of each poll.

export const HOST_TOOLS: readonly HostTool[] = ["gh", "glab"];

export type WatchStart = {
  machine: { ok: true; name: string };
  modules: ModuleDiscovery;
  chartsWarning: string | undefined;
  startVersion: string;
  pinnedTemplates: { delegate: string; review: string } | undefined;
  missing: Map<HostTool, string>;
  backend: Backend;
  herdrProblem: string | undefined;
};

// The checks before the watcher starts: machine name, module versions, the
// Bridge version, the prompt templates, gh and glab, and the backend. A failed
// check returns the exit code of its refusal.
export async function startChecks(
  parsed: WatchArguments,
  dependencies: WatchDependencies,
  refuse: (code: ErrorCode, message: string, details?: object) => number,
): Promise<WatchStart | number> {
  const { runner, environment, homeDirectory } = dependencies;
  const machine = machineName(environment, dependencies.hostname);
  if (!machine.ok) return refuse("usage", machine.error);
  const modules = discoverModules(environment, homeDirectory);
  if (modules.logbook.available) {
    const version = await checkModuleVersion(modules.logbook, "logbook", (command, commandArgs) =>
      runner.run(command, commandArgs),
    );
    if (!version.supported)
      return refuse("module-version-unsupported", logbookVersionMessage(version, modules.logbook), {
        module: "logbook",
        version: version.version ?? "unknown",
        supported_range: MODULE_VERSION_RANGES.logbook,
      });
  }
  if (!modules.logbook.available)
    return refuse(
      "logbook-unavailable",
      "Logbook is required but was not found. Its command is not available on PATH or through NAUTILUS_LOGBOOK.",
    );
  let chartsWarning: string | undefined;
  if (modules.charts.available) {
    const version = await checkModuleVersion(modules.charts, "charts", (command, commandArgs) =>
      runner.run(command, commandArgs),
    );
    if (!version.supported) {
      chartsWarning = `Charts was skipped because ${version.reason}.`;
      modules.charts = { ...modules.charts, available: false, unavailableReason: version.reason };
    }
  }
  const startingVersion = (dependencies.bridgeVersion ?? readBridgeVersion)();
  if ("error" in startingVersion) {
    return refuse("external", `cannot read the Bridge version: ${startingVersion.error}`);
  }
  const startVersion = startingVersion.version;
  let pinnedTemplates: { delegate: string; review: string } | undefined;
  if (!parsed.once) {
    try {
      pinnedTemplates = (
        dependencies.readTemplates ??
        (() => ({
          delegate: readDelegateTemplate(),
          review: readReviewTemplate(),
        }))
      )();
    } catch (error) {
      return refuse("external", errorMessage(error));
    }
  }
  const missing = new Map<HostTool, string>();
  for (const tool of HOST_TOOLS) {
    const problem = hostCheck(runner, tool);
    if (problem !== undefined) missing.set(tool, problem);
  }
  if (missing.size === HOST_TOOLS.length) {
    const details = HOST_TOOLS.map((tool) => `${tool}: ${missing.get(tool)}`).join("; ");
    return refuse(
      "external",
      `neither gh nor glab is available (${details}). The watcher needs at least one of them logged in.`,
    );
  }
  // The watcher runs inside Herdr TUI or herdr-core. A once run starts
  // without either and only skips the cleanup. Outside both it asks hc
  // first, so a herdr-core machine never runs herdr (ADR 0032), and Herdr
  // only when hc does not answer.
  const detected = detectBackend(environment);
  if (!parsed.backend && !detected && !parsed.once) {
    return refuse(
      "not-in-herdr",
      `${NOT_IN_HERDR_MESSAGE} Outside both, start it with --backend hc or --backend herdr.`,
    );
  }
  let backend: Backend = parsed.backend ?? detected ?? "hc";
  let herdrProblem = backendProblem(runner, backend);
  if (!parsed.backend && !detected && herdrProblem !== undefined) {
    backend = "herdr";
    herdrProblem = backendProblem(runner, backend);
  }
  if (herdrProblem !== undefined && (parsed.backend !== undefined || !parsed.once)) {
    return refuse("not-in-herdr", herdrProblem);
  }
  return { machine, modules, chartsWarning, startVersion, pinnedTemplates, missing, backend, herdrProblem };
}

export function noteBridgeVersion(
  startVersion: string,
  readVersion: () => BridgeVersion,
  note: (event: WatchEvent, key?: string) => void,
): void {
  let current: BridgeVersion;
  try {
    current = readVersion();
  } catch (error) {
    current = { error: errorMessage(error) };
  }
  if ("error" in current) {
    note(watchEvent.versionUnreadable(current.error), `${WATCH} bridge version`);
    return;
  }
  const started = parseVersion(startVersion)!;
  const version = parseVersion(current.version)!;
  const newer =
    version.major > started.major ||
    (version.major === started.major && version.minor > started.minor) ||
    (version.major === started.major && version.minor === started.minor && version.patch > started.patch);
  if (newer) {
    note(watchEvent.versionChanged(startVersion, current.version), `${WATCH} bridge version`);
  }
}

// Why the backend cannot be used, or undefined when it answers.
function backendProblem(runner: Runner, backend: Backend): string | undefined {
  const probe =
    backend === "hc" ? runner.run("hc", ["server", "status", "--json"]) : runner.run("herdr", ["workspace", "list"]);
  if (probe.code !== 0)
    return `${backend} does not answer: ${(probe.stderr || probe.stdout).trim() || `exit code ${probe.code}`}`;
  return backend === "hc" ? hcVersionProblem(runner) : undefined;
}

// Returns undefined when the tool is logged in, and otherwise the first line
// of its failure.
function hostCheck(runner: Runner, tool: HostTool): string | undefined {
  const result = runner.run(tool, ["auth", "status"], { timeoutMs: HOST_TIMEOUT_MS });
  if (result.code === 0) return undefined;
  return (result.stderr || result.stdout).trim().split(/\r?\n/)[0] || `exit code ${result.code}`;
}
