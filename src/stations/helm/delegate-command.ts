import { homedir, tmpdir } from "node:os";
import { resolve } from "node:path";
import { booleanOption, integerOption, parseCommandArguments, stringOption } from "../../shared/arguments.ts";
import { bridgeCommand } from "../../shared/commands.ts";
import { errorExitCode } from "../../shared/errors.ts";
import { createLogbook, type Logbook } from "../../shared/logbook.ts";
import { readSettings } from "../../shared/settings.ts";
import { discoverModules, moduleTransport } from "../../shared/modules.ts";
import { CHANGE_ID, type Environment, type Runner } from "../../shared/types.ts";
import { checkModuleVersion, logbookVersionMessage, MODULE_VERSION_RANGES } from "../../shared/versions.ts";
import type { AgentPane } from "./agent-pane.ts";
import { detectBackend, type Backend } from "./backend.ts";
import { DELEGATE_TEMPLATE_PATH } from "./delegate-prompt.ts";
import { stop, type Report } from "./delegate-report.ts";
import { defaultHarness, isHarnessType } from "./harness-types.ts";
import { agentPaneFor, DEFAULT_TIMEOUT_MS, delegate, realRuntime, type DelegateOptions } from "./helm.ts";

// `bridge delegate` on the command line: its arguments and its report.

export type DelegateCommandResult =
  { kind: "help"; code: 0 } | { kind: "report"; code: number; report: Report; json: boolean };

export async function runDelegateCommand(
  args: string[],
  runner: Runner,
  environment: Environment,
  logbookOverride?: Logbook,
  agentPaneOverride?: AgentPane,
): Promise<DelegateCommandResult> {
  const options = parseDelegateOptions(args, environment);
  if (typeof options === "object" && "error" in options) {
    const report: Report = stop("usage", options.error, { claimed: false });
    return { kind: "report", code: errorExitCode(report.error!), report, json: args.includes("--json") };
  }
  if (options === "help") return { kind: "help", code: 0 };

  const modules = discoverModules(environment, homedir());
  const run = (command: string, commandArgs: string[]) => runner.run(command, commandArgs);
  if (!options.unrecorded && modules.logbook.available) {
    const version = await checkModuleVersion(modules.logbook, "logbook", run);
    if (!version.supported) {
      const details = {
        change: options.changeId,
        branch: options.branch,
        base: options.base,
        agent: options.harnessType,
        claimed: false,
      };
      const report = stop("module-version-unsupported", logbookVersionMessage(version, modules.logbook), {
        ...details,
        module: "logbook",
        version: version.version ?? "unknown",
        supported_range: MODULE_VERSION_RANGES.logbook,
      });
      return { kind: "report", code: errorExitCode(report.error!), report, json: options.json };
    }
  }
  if (modules.charts.available) {
    const version = await checkModuleVersion(modules.charts, "charts", run);
    if (!version.supported) {
      modules.charts = { ...modules.charts, available: false, unavailableReason: version.reason };
    }
  }
  const asyncRunner = (command: string, commandArgs: string[], env?: NodeJS.ProcessEnv) =>
    Promise.resolve(runner.run(command, commandArgs, env ? { env } : undefined));
  const logbook = logbookOverride ?? createLogbook(modules.logbook, moduleTransport(asyncRunner));
  const backend = options.backend ?? detectBackend(environment);
  const report = await delegate(options, {
    runner,
    environment,
    homeDirectory: homedir(),
    templatePath: DELEGATE_TEMPLATE_PATH,
    runtime: realRuntime,
    temporaryDirectory: tmpdir(),
    logbook,
    modules,
    agentPane: agentPaneOverride ?? agentPaneFor(backend, runner),
    backend,
  });
  return { kind: "report", code: report.ok ? 0 : errorExitCode(report.error!), report, json: options.json };
}

function parseDelegateOptions(args: string[], environment: Environment): DelegateOptions | "help" | { error: string } {
  const parsed = parseCommandArguments(bridgeCommand("delegate"), args);
  if (!parsed.ok) return { error: parsed.message };
  if (parsed.help) return "help";
  const { options } = parsed;
  const changeId = parsed.positionals[0];
  const unrecorded = booleanOption(options, "unrecorded");
  const idError = changeIdError(changeId, unrecorded);
  if (idError) return { error: idError };
  const resume = booleanOption(options, "resume");
  const withReview = booleanOption(options, "with-review");
  if (withReview && !resume) return { error: "--with-review is valid only with --resume" };
  const givenHarnessType = stringOption(options, "harness-type");
  const savedHarness = defaultHarness(readSettings(environment, homedir()));
  const repoPath = stringOption(options, "repo-path");
  return {
    changeId,
    branch: stringOption(options, "branch") ?? "",
    base: stringOption(options, "base") ?? "",
    repoPath: repoPath === undefined ? undefined : resolve(repoPath),
    harnessType:
      givenHarnessType !== undefined && isHarnessType(givenHarnessType) ? givenHarnessType : savedHarness.harnessType,
    harnessTypeGiven: givenHarnessType !== undefined,
    model: stringOption(options, "model"),
    resume,
    timeoutMs: (integerOption(options, "timeout") ?? DEFAULT_TIMEOUT_MS / 1000) * 1000,
    json: booleanOption(options, "json"),
    unrecorded,
    review: booleanOption(options, "review"),
    withReview,
    backend: backendOption(stringOption(options, "backend")),
  };
}

// The command table allows only hc and herdr, so any other value is already
// a usage error.
function backendOption(value: string | undefined): Backend | undefined {
  return value === "hc" || value === "herdr" ? value : undefined;
}

// The ID form rules the command table cannot express, shared with review:
// --unrecorded takes only <repository-id>/<slug> with a slug that is not four
// digits, and a recorded change only <KEY>-<NNNN>.
export function changeIdError(changeId: string, unrecorded: boolean): string | undefined {
  if (unrecorded) {
    const match = /^[a-z0-9]+(?:-[a-z0-9]+)*\/([a-z0-9]+(?:-[a-z0-9]+)*)$/.exec(changeId);
    if (!match || /^[0-9]{4}$/.test(match[1]))
      return "unrecorded change ID must be <repository-id>/<slug>, both lowercase kebab-case, and the slug must not be four digits only";
    return undefined;
  }
  if (!CHANGE_ID.test(changeId)) return "change ID must be <KEY>-<NNNN>, for example NBR-0006";
  return undefined;
}
