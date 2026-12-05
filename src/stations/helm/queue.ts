import { homedir } from "node:os";
import { resolve } from "node:path";
import { bridgeError, bridgeErrorOutput, errorExitCode, moduleError } from "../../shared/errors.ts";
import { harnessModels, isKnownModel, type HarnessType } from "../../shared/harness-models.ts";
import type { BridgeError, ErrorCode } from "../../shared/errors.ts";
import { createLogbook, type Logbook, type RecordedFields } from "../../shared/logbook.ts";
import { discoverModules, moduleTransport } from "../../shared/modules.ts";
import { checkModuleVersion, logbookVersionMessage, MODULE_VERSION_RANGES } from "../../shared/versions.ts";
import { ticketMismatch } from "../../shared/scope.ts";
import { MACHINE_NAME } from "../../shared/machine.ts";
import { CHANGE_ID, type Environment, type ModuleLocation, type Runner } from "../../shared/types.ts";
import { findRepository } from "../../shared/repository.ts";
import { HARNESS_TYPES as HARNESS_PICKER } from "./harness-types.ts";
import {
  emptyRepositoryHint,
  invalidBranchName,
  originRemote,
  recordableRemote,
  repositoryHasCommits,
} from "./repository.ts";

export type QueueDependencies = {
  runner: Runner;
  environment: Environment;
  homeDirectory?: string;
  logbook?: Logbook | undefined;
  stdout?: (text: string) => void;
  stderr?: (text: string) => void;
  renderError?: (error: BridgeError, json: boolean) => number;
};

type QueueReport = {
  ok: true;
  message: string;
  change?: string;
  branch?: string;
  harness_type?: string;
  harness_model?: string;
  review_request?: boolean;
  remote?: string | null;
  queued?: boolean;
  target_machine?: string | null;
};
type QueueOutput = QueueReport | { error: BridgeError };

const HARNESS_TYPES: string[] = HARNESS_PICKER.map((harness) => harness.name);
export const QUEUE_OPTIONS = [
  "--branch",
  "--harness-type",
  "--model",
  "--review",
  "--no-review",
  "--machine",
  "--repo-path",
  "--json",
  "--help",
  "-h",
] as const;
export const UNQUEUE_OPTIONS = ["--json", "--help", "-h"] as const;

function queueUsage(): string {
  return [
    `Usage: bridge queue <change-id> --branch <name> [--harness-type <${HARNESS_TYPES.join("|")}>] [--model <name>] [--review|--no-review] [--machine <name>] [--repo-path <path>] [--json]`,
    "",
    "Queues an approved, unclaimed change for the watcher. It records the branch, the harness",
    "type, model, review request, and the target repository's origin remote in the Logbook, then sets the queue flag.",
    "The repository is found through Charts, else --repo-path.",
    "",
    "Options:",
    "  --branch <name>          The branch the implementation agent works on.",
    `  --harness-type <type>    The harness that runs the implementation agent: ${HARNESS_TYPES.join(" or ")}.`,
    "                           Omit it when the change already records a harness type.",
    "  --model <name>           The model from this machine's published list.",
    "  --review                 Request an advisory review when the watcher delegates.",
    "  --no-review              Do not request an advisory review.",
    "  --machine <name>         The only machine whose watcher may delegate this change.",
    "                           Omit it to allow any machine to delegate the change.",
    "  --repo-path <path>       Use this local repository path if Charts has no usable path.",
    "  --json                   Print the result as JSON.",
    "  -h, --help               Show this help.",
  ].join("\n");
}

function unqueueUsage(): string {
  return [
    "Usage: bridge unqueue <change-id> [--json]",
    "",
    "Removes the queue flag of a change. The Logbook refuses a claimed change; release the",
    "claim with the Logbook first.",
  ].join("\n");
}

type ParsedQueue = {
  changeId: string;
  branch: string;
  harnessType?: string;
  model?: string;
  reviewRequest?: boolean | undefined;
  machine?: string;
  repoPath?: string | undefined;
  json: boolean;
};

function parseQueue(args: string[]): ParsedQueue | "help" {
  if (args.includes("--help") || args.includes("-h")) return "help";
  const values: Record<string, string> = {};
  const positional: string[] = [];
  let json = false;
  let reviewRequest: boolean | undefined;
  for (let index = 0; index < args.length; index += 1) {
    const argument = args[index];
    if (argument.startsWith("-") && !QUEUE_OPTIONS.includes(argument as (typeof QUEUE_OPTIONS)[number])) {
      throw new Error(`unknown option: ${argument}`);
    }
    if (argument === "--json") {
      json = true;
      continue;
    }
    if (argument === "--review" || argument === "--no-review") {
      if (reviewRequest !== undefined) throw new Error("--review and --no-review cannot be used together");
      reviewRequest = argument === "--review";
      continue;
    }
    if (
      argument === "--branch" ||
      argument === "--harness-type" ||
      argument === "--model" ||
      argument === "--machine" ||
      argument === "--repo-path"
    ) {
      const value = args[index + 1];
      if (value === undefined || value.startsWith("--")) throw new Error(`${argument} requires a value`);
      values[argument] = value;
      index += 1;
      continue;
    }
    if (argument.startsWith("-")) throw new Error(`unknown option: ${argument}`);
    positional.push(argument);
  }
  if (positional.length !== 1) throw new Error("queue requires <KEY>-<NNNN>");
  const changeId = positional[0];
  if (!CHANGE_ID.test(changeId)) throw new Error("change ID must be <KEY>-<NNNN>, for example NBR-0006");
  const branch = values["--branch"];
  const harnessType = values["--harness-type"];
  if (!branch) throw new Error("queue requires --branch <name>");
  if (harnessType && !HARNESS_TYPES.includes(harnessType)) {
    throw new Error(`--harness-type must be one of: ${HARNESS_TYPES.join(", ")}`);
  }
  return {
    changeId,
    branch,
    harnessType,
    model: values["--model"],
    reviewRequest,
    machine: values["--machine"],
    repoPath: values["--repo-path"] ? resolve(values["--repo-path"]) : undefined,
    json,
  };
}

function output(dependencies: QueueDependencies, json: boolean, report: QueueOutput): void {
  const stdout = dependencies.stdout ?? ((text: string) => void process.stdout.write(text));
  const stderr = dependencies.stderr ?? ((text: string) => void process.stderr.write(text));
  if ("error" in report) {
    if (dependencies.renderError) dependencies.renderError(report.error, json);
    else if (json) stdout(`${JSON.stringify(bridgeErrorOutput(report.error))}\n`);
    else stderr(`${report.error.message}\n`);
  } else if (json) stdout(`${JSON.stringify(report)}\n`);
  else stdout(`${report.message}\n`);
}

function logbookFor(dependencies: QueueDependencies, module: ModuleLocation): Logbook {
  return (
    dependencies.logbook ??
    createLogbook(
      module,
      moduleTransport((command, commandArgs, env) =>
        Promise.resolve(dependencies.runner.run(command, commandArgs, env ? { env } : undefined)),
      ),
    )
  );
}

// Runs `bridge queue` and returns 0 on success or the shared error code.
export async function runQueue(args: string[], dependencies: QueueDependencies): Promise<number> {
  let parsed: ParsedQueue | "help";
  try {
    parsed = parseQueue(args);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const typed = bridgeError("usage", message);
    output(dependencies, args.includes("--json"), { error: typed });
    if (!args.includes("--json")) {
      (dependencies.stderr ?? ((text: string) => void process.stderr.write(text)))(`${queueUsage()}\n`);
    }
    return errorExitCode(typed);
  }
  if (parsed === "help") {
    (dependencies.stdout ?? ((text: string) => void process.stdout.write(text)))(`${queueUsage()}\n`);
    return 0;
  }
  const { changeId, branch, machine, json } = parsed;
  let details: Record<string, unknown> = {
    change: changeId,
    branch,
    ...(parsed.harnessType ? { harness_type: parsed.harnessType } : {}),
  };
  const refuseWith = (typed: BridgeError): number => {
    output(dependencies, json, { error: typed });
    return errorExitCode(typed);
  };
  const refuse = (code: ErrorCode, message: string, extraDetails: Record<string, unknown> = {}): number =>
    refuseWith(bridgeError(code, `${message} Nothing was queued.`, { ...details, ...extraDetails }));
  // Refuses with a code that another module returned.
  const forward = (code: string, message: string, extraDetails: Record<string, unknown> = {}): number =>
    refuseWith(moduleError(code, `${message} Nothing was queued.`, { ...details, ...extraDetails }));

  const { runner } = dependencies;
  if (invalidBranchName(runner, branch)) {
    return refuse("usage", `'${branch}' is not a valid Git branch name.`);
  }
  if (machine !== undefined && !MACHINE_NAME.test(machine)) {
    return refuse("usage", `'${machine}' is not a valid machine name.`);
  }

  const modules = discoverModules(dependencies.environment, dependencies.homeDirectory ?? homedir());
  if (modules.logbook.available) {
    const version = await checkModuleVersion(modules.logbook, "logbook", (command, commandArgs) =>
      runner.run(command, commandArgs),
    );
    if (!version.supported)
      return refuse("module-version-unsupported", logbookVersionMessage(version), {
        module: "logbook",
        version: version.version ?? "unknown",
        supported_range: MODULE_VERSION_RANGES.logbook,
      });
  }
  if (modules.charts.available) {
    const version = await checkModuleVersion(modules.charts, "charts", (command, commandArgs) =>
      runner.run(command, commandArgs),
    );
    if (!version.supported) {
      modules.charts = { ...modules.charts, available: false, unavailableReason: version.reason };
    }
  }
  if (!dependencies.logbook && !modules.logbook.available) {
    return refuse(
      "logbook-unavailable",
      "Logbook is required but was not found. Its command is not available on PATH or through NAUTILUS_LOGBOOK.",
    );
  }
  const logbook = logbookFor(dependencies, modules.logbook);
  const shown = await logbook.show(changeId);
  if (!shown.ok) return forward(shown.failure?.code ?? "external", shown.error, shown.failure?.details);
  const change = shown.value;
  const harnessType = parsed.harnessType ?? change.harnessType ?? undefined;
  if (!harnessType) {
    return refuse("usage", "queue requires --harness-type <type> or a recorded harness type.");
  }
  if (!HARNESS_TYPES.includes(harnessType)) {
    return refuse(
      "usage",
      `recorded harness type ${harnessType} is not supported. Choose ${HARNESS_TYPES.join(" or ")}.`,
    );
  }
  details = { ...details, harness_type: harnessType };
  if (change.documents.spec === "done" || change.documents.spec === "abandoned") {
    return refuse("refused", `${changeId} is ${change.documents.spec}.`);
  }
  for (const name of ["spec", "plan", "tasks"] as const) {
    if (change.documents[name] !== "approved")
      return refuse("not-approved", `${name}.md must be approved before ${changeId} is queued.`, { documents: [name] });
  }
  if (change.claimedBy !== null) return refuse("refused", `${changeId} is claimed by ${change.claimedBy}.`);
  let modelWarnings: string[] = [];
  if (parsed.model !== undefined) {
    const modelList = harnessModels(dependencies.environment, dependencies.homeDirectory ?? homedir());
    modelWarnings = modelList.warnings;
    if (!isKnownModel(harnessType as HarnessType, parsed.model, modelList.models)) {
      return refuse(
        "usage",
        `unknown harness model ${parsed.model} for ${harnessType}. Valid models: ${modelList.models[harnessType as HarnessType].join(", ")}.`,
      );
    }
  }
  if (change.branch !== null && change.branch !== branch) {
    return refuse("branch-mismatch", `${changeId} already records branch ${change.branch}.`);
  }

  const repository = findRepository(runner, modules, change.repository.trim(), parsed.repoPath);
  if (!repository.ok)
    return forward(repository.failure?.code ?? "repository-unavailable", repository.error, repository.failure?.details);
  const mismatch = ticketMismatch({ ticket: change.ticket, ticketKey: repository.ticketKey });
  if (mismatch) return refuse("ticket-mismatch", mismatch);
  const origin = originRemote(runner, repository.path);
  // The watcher could never delegate a change into a repository without
  // commits; the first commit stays the change owner's.
  if (!repositoryHasCommits(runner, repository.path)) {
    return refuse(
      "refused",
      emptyRepositoryHint(repository.path, repository.defaultBranch, origin !== undefined, "queue"),
    );
  }
  const remote = origin !== undefined && recordableRemote(origin) ? origin : undefined;

  const fields: RecordedFields = {};
  if (change.branch !== branch) fields.branch = branch;
  if (change.harnessType !== harnessType) fields.harnessType = harnessType;
  if (parsed.model !== undefined) {
    const recordedModel = parsed.model === "default" ? "none" : parsed.model;
    if ((change.harnessModel ?? "none") !== recordedModel) fields.harnessModel = recordedModel;
  }
  const reviewRequest = parsed.reviewRequest ?? change.reviewRequest;
  if (parsed.reviewRequest !== undefined && parsed.reviewRequest !== change.reviewRequest) {
    fields.reviewRequest = parsed.reviewRequest ? "yes" : "no";
  }
  // A recorded remote stays; delegate checks it against the worktree's origin.
  if (change.remote === null && remote !== undefined) fields.remote = remote;
  const warnings: string[] = [...modelWarnings, ...(repository.warning ? [repository.warning] : [])];
  if (Object.keys(fields).length > 0) {
    const recorded = await logbook.record(changeId, fields);
    if (!recorded.ok) return forward(recorded.failure?.code ?? "external", recorded.error, recorded.failure?.details);
    warnings.push(...recorded.warnings);
  }
  const targetMachine = machine ?? null;
  const targetChanged = change.targetMachine !== targetMachine;
  if (!change.queued || targetChanged) {
    const queued = await logbook.queue(changeId, machine === undefined ? undefined : { machine });
    if (!queued.ok) return forward(queued.failure?.code ?? "external", queued.error, queued.failure?.details);
    warnings.push(...queued.warnings);
  }

  const harnessModel = parsed.model ?? change.harnessModel ?? "default";
  const reviewLabel = reviewRequest ? "yes" : "no";
  const changed = Object.keys(fields).length > 0 || !change.queued || targetChanged;
  const message = changed
    ? `Queued ${changeId} on branch ${branch} with harness type ${harnessType}, model ${harnessModel}, review ${reviewLabel}.`
    : `${changeId} is already queued on branch ${branch} with harness type ${harnessType}, model ${harnessModel}, review ${reviewLabel}. Nothing changed.`;
  const remoteNote =
    origin !== undefined && remote === undefined
      ? ` The origin remote ${origin} has a form the Logbook cannot record, so no remote was recorded.`
      : "";
  output(dependencies, json, {
    ok: true,
    message: `${message}${remoteNote}${warnings.map((warning) => `\nwarning: ${warning}`).join("")}`,
    ...details,
    harness_model: harnessModel,
    review_request: reviewRequest,
    remote: change.remote ?? remote ?? null,
    queued: true,
    target_machine: targetMachine,
  });
  return 0;
}

// Runs `bridge unqueue` and returns 0 on success or the shared error code.
export async function runUnqueue(args: string[], dependencies: QueueDependencies): Promise<number> {
  const stdout = dependencies.stdout ?? ((text: string) => void process.stdout.write(text));
  const stderr = dependencies.stderr ?? ((text: string) => void process.stderr.write(text));
  if (args.includes("--help") || args.includes("-h")) {
    stdout(`${unqueueUsage()}\n`);
    return 0;
  }
  const json = args.includes("--json");
  const rest = args.filter((argument) => argument !== "--json");
  const unknown = rest.find(
    (argument) => argument.startsWith("-") && !UNQUEUE_OPTIONS.includes(argument as (typeof UNQUEUE_OPTIONS)[number]),
  );
  const usageError = unknown
    ? `unknown option: ${unknown}`
    : rest.length !== 1
      ? "unqueue requires <KEY>-<NNNN>"
      : !CHANGE_ID.test(rest[0])
        ? "change ID must be <KEY>-<NNNN>, for example NBR-0006"
        : undefined;
  if (usageError) {
    const typed = bridgeError("usage", usageError, rest.length ? { change: rest[0] } : {});
    output(dependencies, json, { error: typed });
    if (!json) stderr(`${unqueueUsage()}\n`);
    return errorExitCode(typed);
  }
  const changeId = rest[0];
  const modules = discoverModules(dependencies.environment, dependencies.homeDirectory ?? homedir());
  if (modules.logbook.available) {
    const version = await checkModuleVersion(modules.logbook, "logbook", (command, commandArgs) =>
      dependencies.runner.run(command, commandArgs),
    );
    if (!version.supported) {
      const typed = bridgeError("module-version-unsupported", logbookVersionMessage(version), {
        change: changeId,
        module: "logbook",
        version: version.version ?? "unknown",
        supported_range: MODULE_VERSION_RANGES.logbook,
      });
      output(dependencies, json, { error: typed });
      return errorExitCode(typed);
    }
  }
  if (!dependencies.logbook && !modules.logbook.available) {
    const typed = bridgeError(
      "logbook-unavailable",
      "Logbook is required but was not found. Its command is not available on PATH or through NAUTILUS_LOGBOOK.",
      { change: changeId },
    );
    output(dependencies, json, { error: typed });
    return errorExitCode(typed);
  }
  const result = await logbookFor(dependencies, modules.logbook).unqueue(changeId);
  if (!result.ok) {
    const typed = moduleError(result.failure?.code ?? "external", result.error, {
      change: changeId,
      ...result.failure?.details,
    });
    output(dependencies, json, { error: typed });
    return errorExitCode(typed);
  }
  output(dependencies, json, { ok: true, message: `Unqueued ${changeId}.`, change: changeId, queued: false });
  return 0;
}
