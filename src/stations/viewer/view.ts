import { booleanOption, integerOption, parseCommandArguments } from "../../shared/arguments.ts";
import { bridgeCommand } from "../../shared/commands.ts";
import { bridgeError } from "../../shared/errors.ts";
import type { BridgeError } from "../../shared/errors.ts";
import type { WatcherState as WatcherFailures } from "../../shared/watcher-files.ts";
import type { Logbook, LogbookRunner } from "../../shared/logbook.ts";
import type { ModuleLocation, ProcessStarter } from "../../shared/types.ts";
import type { WatcherControllerOptions } from "./watcher.ts";
import type { DelegationPauseControllerOptions } from "./delegation-pause.ts";

// The viewer's parts live in view-*.ts; this file re-exports them, so the
// screens and tests import the viewer from one place.
export * from "./view-state.ts";
export * from "./view-text.ts";
export * from "./view-keys.ts";
export * from "./view-log.ts";
export * from "./view-list.ts";
export * from "./view-screens.ts";
export * from "./view-load.ts";

type Optional<T, K extends keyof T> = Omit<T, K> & Partial<Pick<T, K>>;

// The viewer's process ports. scripts/bridge.ts passes the real ones from
// src/shared/processes.ts; tests pass fakes.
export type ViewerProcesses = {
  start: ProcessStarter;
  commandRunner(signal: AbortSignal): LogbookRunner;
};

export type ViewerOptions = {
  logbook: ModuleLocation;
  processes: ViewerProcesses;
  temporaryDirectory: string;
  logbookApi?: Logbook;
  run?: LogbookRunner;
  // A `spawn` here replaces processes.start for the watcher.
  startWatcher?: Optional<WatcherControllerOptions, "spawn">;
  now?: () => Date;
  readWatcherLog?: (date: Date) => Promise<string | undefined>;
  renderError?: (error: BridgeError) => number;
  // Reads the running watcher's failures; by default its state file while the
  // lock names a live watcher.
  readWatcherFailures?: () => WatcherFailures;
  readDelegationPaused?: () => boolean;
  delegationPause?: Optional<DelegationPauseControllerOptions, "spawn">;
};

export type ParsedViewArguments = {
  noWatch: boolean;
  interval?: number;
  maxAgents?: number;
};

const DEFAULT_VIEW_INTERVAL_SECONDS = 300;

const MINIMUM_VIEW_INTERVAL_SECONDS = 60;

const DEFAULT_VIEW_MAX_AGENTS = 3;

export function viewUsage(): string {
  return [
    "Usage: bridge view [--no-watch] [--interval <seconds>] [--max-agents <n>]",
    "",
    "Shows recorded and unrecorded changes in a read-only terminal viewer.",
    "It starts a watcher unless --no-watch is set; press w on the log screen to start or stop it.",
    "",
    "Options:",
    "  --no-watch            Do not start the watcher.",
    `  --interval <seconds>  Time between watcher polls (default: ${DEFAULT_VIEW_INTERVAL_SECONDS}, minimum: ${MINIMUM_VIEW_INTERVAL_SECONDS}).`,
    `  --max-agents <n>      Changes this machine may hold at once (default: ${DEFAULT_VIEW_MAX_AGENTS}, minimum: 1).`,
    "  -h, --help            Show this help.",
  ].join("\n");
}

export function parseViewArguments(args: string[]): ParsedViewArguments | { help: true } | { error: string } {
  const parsed = parseCommandArguments(bridgeCommand("view"), args);
  if (!parsed.ok) return { error: parsed.message };
  if (parsed.help) return { help: true };
  const noWatch = booleanOption(parsed.options, "no-watch");
  const interval = integerOption(parsed.options, "interval");
  const maxAgents = integerOption(parsed.options, "max-agents");
  if (noWatch && interval !== undefined) return { error: "--interval cannot be used with --no-watch" };
  if (noWatch && maxAgents !== undefined) return { error: "--max-agents cannot be used with --no-watch" };
  return {
    noWatch,
    ...(interval === undefined ? {} : { interval }),
    ...(maxAgents === undefined ? {} : { maxAgents }),
  };
}

// The viewer needs at least one registered Logbook volume. Other warnings and
// errors in the Logbook's content do not stop it. If check cannot run, refresh
// shows the list errors. The warning text comes from `logbook check` and is
// checked against its output (NBR-0036, T01).
export async function startupProblem(location: ModuleLocation, logbook: Logbook): Promise<BridgeError | undefined> {
  if (!location.available) return bridgeError("logbook-unavailable", "The Logbook command was not found.");
  const result = await logbook.check();
  if (!result.ok) return undefined;
  const noVolume = result.value.warnings.some((warning) => warning.startsWith("no volumes are registered"));
  return noVolume
    ? bridgeError("refused", "The Logbook has no volume. Create one with `logbook init <name> <path>`.")
    : undefined;
}
