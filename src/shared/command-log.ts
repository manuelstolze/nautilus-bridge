import { openDailyLog, type DailyLog, type DailyLogName } from "./daily-log.ts";
import { logRecord, type LogRecord, type Severity } from "./log-record.ts";
import { moduleFailure } from "./modules.ts";
import { redactSecrets } from "./output-excerpt.ts";
import { CHANGE_ID } from "./types.ts";
import type { CommandResult, ModuleDiscovery, ModuleLocation, Runner } from "./types.ts";

// The command log: a daily log of one machine's one-shot Bridge commands, with
// one record for each failed call to another module (ADR 0038). It is separate
// from the watcher log, and its retention deletes only its own days.
export const COMMAND_LOG: DailyLogName = { prefix: "commands" };

export const COMMAND_EVENTS = {
  "bridge.command.module_failed": {
    severity: "WARN",
    attributes: ["bridge.command", "module", "module.args", "process.exit.code", "error.code", "reason", "process.pid"],
    optionalAttributes: ["change.id"],
  },
  "bridge.command.log.retention_failed": {
    severity: "WARN",
    attributes: ["reason"],
    optionalAttributes: [],
  },
} as const satisfies Record<
  string,
  { severity: Severity; attributes: readonly string[]; optionalAttributes: readonly string[] }
>;

// The events as `bridge describe --json` lists them, in the shape of the
// watcher's events.
export function describeCommandEvents(): Array<{
  name: string;
  severity: Severity;
  attributes: string[];
  optional_attributes: string[];
}> {
  return Object.entries(COMMAND_EVENTS).map(([name, spec]) => ({
    name,
    severity: spec.severity,
    attributes: [...spec.attributes],
    optional_attributes: [...spec.optionalAttributes],
  }));
}

// What a recording runner needs to know about the run.
export type CommandLogContext = {
  directory: string;
  command: string;
  // The Bridge command's first positional argument; it becomes `change.id` when
  // it is a change ID.
  firstArgument?: string;
  processId: number;
  now: () => Date;
};

// Wraps a runner for one run of a one-shot command. Every call goes through
// unchanged; a call to a module that exits non-zero or cannot start is also
// written to the command log. A log that cannot be written gives one warning
// through `warn`, and nothing more is recorded in this run.
export function recordingRunner(
  runner: Runner,
  modules: ModuleDiscovery,
  context: CommandLogContext,
  warn: (line: string) => void,
): Runner {
  const log = lazyLog(context, warn);
  return {
    run(command, args, options) {
      const result = runner.run(command, args, options);
      if (result.code !== 0) {
        const call = moduleCall(modules, command, args);
        if (call) log.write(failureRecord(context, call, result));
      }
      return result;
    },
  };
}

type ModuleCall = { module: string; args: string[] };

// The module a call runs, with its arguments after the module's own leading
// arguments and without `--json`; undefined when the call is not to a module.
function moduleCall(modules: ModuleDiscovery, command: string, args: string[]): ModuleCall | undefined {
  for (const [module, location] of Object.entries(modules) as Array<[string, ModuleLocation]>) {
    if (location.command !== command) continue;
    if (!location.args.every((argument, index) => args[index] === argument)) continue;
    return { module, args: args.slice(location.args.length).filter((argument) => argument !== "--json") };
  }
  return undefined;
}

const TEXT_LIMIT = 1000;

function failureRecord(context: CommandLogContext, call: ModuleCall, result: CommandResult): LogRecord {
  const failure = moduleFailure(result, call.module);
  const reason = capped(redactSecrets(failure.message));
  const moduleArguments = redactSecrets(call.args.join(" "));
  const changeId = context.firstArgument && CHANGE_ID.test(context.firstArgument) ? context.firstArgument : undefined;
  return logRecord(
    "bridge.command.module_failed",
    "WARN",
    capped(`${context.command}: ${call.module} ${moduleArguments} exited ${result.code}: ${reason}`),
    {
      "bridge.command": context.command,
      module: call.module,
      "module.args": moduleArguments,
      "process.exit.code": result.code,
      "error.code": failure.code,
      reason,
      "process.pid": context.processId,
      ...(changeId ? { "change.id": changeId } : {}),
    },
    context.now(),
  );
}

function capped(text: string): string {
  return text.length <= TEXT_LIMIT ? text : text.slice(0, TEXT_LIMIT);
}

// Opens the command log at the first failed call, so a run without a failure
// creates no file.
function lazyLog(context: CommandLogContext, warn: (line: string) => void): { write(record: LogRecord): void } {
  let log: DailyLog | undefined;
  let stopped = false;
  return {
    write(record) {
      if (stopped) return;
      try {
        log ??= openDailyLog({
          directory: context.directory,
          name: COMMAND_LOG,
          today: context.now(),
          retentionRecord: retentionRecord,
        });
        log.write(record);
      } catch (error) {
        stopped = true;
        warn(`bridge: warning: ${error instanceof Error ? error.message : String(error)}`);
      }
    },
  };
}

function retentionRecord(reason: string, time: Date): LogRecord {
  return logRecord("bridge.command.log.retention_failed", "WARN", reason, { reason }, time);
}
