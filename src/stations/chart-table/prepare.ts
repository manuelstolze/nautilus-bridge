import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { basename, isAbsolute, join, resolve } from "node:path";
import { bridgeError, bridgeErrorOutput, errorExitCode } from "../../shared/errors.ts";
import type { BridgeError } from "../../shared/errors.ts";
import { ChartCommandError, findCharts, showChart } from "../../shared/charts.ts";
import { createLogbook, type ChangeSummary, type Logbook } from "../../shared/logbook.ts";
import { discoverModules, isDirectory, moduleTransport } from "../../shared/modules.ts";
import { CHANGE_ID, REPOSITORY_KEY, type Environment, type JsonRecord, type ModuleDiscovery, type ModuleLocation, type Runner } from "../../shared/types.ts";
import { checkModuleVersion, logbookVersionMessage, MODULE_VERSION_RANGES } from "../../shared/versions.ts";

export const PREPARE_OPTIONS = ["--unrecorded", "--repo-path", "--json", "--help", "-h"] as const;

type PrepareArgs = { repository: string; unrecorded: boolean; repoPath?: string; json: boolean };
type PrepareDependencies = {
  runner: Runner;
  environment: Environment;
  homeDirectory?: string;
  modules?: ModuleDiscovery;
  logbook?: Logbook;
  stdout?: (text: string) => void;
  stderr?: (text: string) => void;
  renderError?: (error: BridgeError, json: boolean) => number;
};
type Candidate = { id: string; name: string | null };
type NeedsOwner = { code: string; message: string; details: JsonRecord };
type Instructions = { constitution: string | null; agents: string | null; claude: string | null };
type PreparedRepository = {
  id: string;
  name: string | null;
  key?: string;
  local_path: string | null;
  local_path_status: string;
  resolved_ticket_key: string | null;
};
type PrepareReport = {
  repository: PreparedRepository | null;
  candidates: Candidate[];
  instructions: Instructions;
  needs_owner: NeedsOwner[];
  volume?: string | null;
  logbook_check?: { warnings: string[] };
};
type ParsedPrepare = PrepareArgs | "help";

const EMPTY_INSTRUCTIONS: Instructions = { constitution: null, agents: null, claude: null };

function usage(): string {
  return [
    "Usage: bridge prepare <repository> [--unrecorded] [--repo-path <path>] [--json]",
    "",
    "Resolves a repository and reports the facts needed to specify a change.",
    "Charts and the Logbook are read only. Use --unrecorded to skip Logbook checks.",
    "",
    "Options:",
    "  --unrecorded             Skip repository key and Logbook checks.",
    "  --repo-path <path>       Use this local path if Charts has no usable path.",
    "  --json                   Print the record as JSON.",
    "  -h, --help               Show this help.",
  ].join("\n");
}

export function parsePrepare(args: string[]): ParsedPrepare {
  if (args.includes("--help") || args.includes("-h")) return "help";
  const positional: string[] = [];
  let repoPath: string | undefined;
  let unrecorded = false;
  let json = false;
  for (let index = 0; index < args.length; index += 1) {
    const argument = args[index];
    if (argument === "--unrecorded") {
      unrecorded = true;
      continue;
    }
    if (argument === "--repo-path") {
      const value = args[index + 1];
      if (value === undefined || value.startsWith("--")) throw new Error("--repo-path requires a value");
      repoPath = resolve(value);
      index += 1;
      continue;
    }
    if (argument === "--json") {
      json = true;
      continue;
    }
    if (argument.startsWith("-")) {
      if (!PREPARE_OPTIONS.includes(argument as typeof PREPARE_OPTIONS[number])) throw new Error(`unknown option: ${argument}`);
      throw new Error(`unexpected option: ${argument}`);
    }
    positional.push(argument);
  }
  if (positional.length !== 1 || !positional[0].trim()) throw new Error("prepare requires <repository>");
  return { repository: positional[0].trim(), unrecorded, repoPath, json };
}

function addNeedsOwner(
  report: PrepareReport,
  code: string,
  message: string,
  details: Record<string, unknown> = {},
): void {
  report.needs_owner.push({ code, message, details });
}

function logbookFor(dependencies: PrepareDependencies, module: ModuleLocation): Logbook {
  return dependencies.logbook ?? createLogbook(
    module,
    moduleTransport((command, args, env) => Promise.resolve(
      dependencies.runner.run(command, args, env ? { env } : undefined),
    )),
  );
}

function output(dependencies: PrepareDependencies, json: boolean, value: PrepareReport | { error: BridgeError }): void {
  const stdout = dependencies.stdout ?? ((text: string) => void process.stdout.write(text));
  const stderr = dependencies.stderr ?? ((text: string) => void process.stderr.write(text));
  if ("error" in value) {
    if (dependencies.renderError) dependencies.renderError(value.error, json);
    else if (json) stdout(`${JSON.stringify(bridgeErrorOutput(value.error))}\n`);
    else stderr(`${value.error.message}\n`);
    return;
  }
  if (json) {
    stdout(`${JSON.stringify(value)}\n`);
    return;
  }
  const repository = value.repository;
  const lines = [
    `Repository: ${repository ? `${repository.name ?? repository.id} (${repository.id})` : "not resolved"}`,
  ];
  if (value.candidates.length > 0) {
    lines.push(`Candidates: ${value.candidates.map((candidate) => `${candidate.name ?? candidate.id} (${candidate.id})`).join(", ")}`);
  }
  if (repository) {
    lines.push(`Local path: ${repository.local_path ?? "not usable"}`);
    if (repository.key) lines.push(`Repository key: ${repository.key}`);
    lines.push(`Ticket key: ${repository.resolved_ticket_key ?? "none"}`);
  }
  lines.push(`Instructions: ${[
    `CONSTITUTION.md ${value.instructions.constitution ?? "not found"}`,
    `AGENTS.md ${value.instructions.agents ?? "not found"}`,
    `CLAUDE.md ${value.instructions.claude ?? "not found"}`,
  ].join("; ")}`);
  if (Object.hasOwn(value, "volume")) lines.push(`Volume: ${value.volume ?? "needs owner"}`);
  if (value.logbook_check) {
    lines.push(`Logbook warnings: ${value.logbook_check.warnings.length ? value.logbook_check.warnings.join("; ") : "none"}`);
  }
  if (value.needs_owner.length === 0) lines.push("Needs owner: none");
  else for (const item of value.needs_owner) lines.push(`Needs owner (${item.code}): ${item.message}`);
  stdout(`${lines.join("\n")}\n`);
}

function chartsUnavailable(report: PrepareReport, reason: string, phase: string): void {
  addNeedsOwner(report, "charts-unavailable", `Charts is unavailable: ${reason}`, { phase, reason });
}

function itemFromChartError(report: PrepareReport, error: unknown, phase: string): void {
  const failure = error instanceof ChartCommandError ? error.failure : undefined;
  const reason = error instanceof Error ? error.message : String(error);
  chartsUnavailable(report, reason, phase);
  const item = report.needs_owner.at(-1);
  if (item && failure) item.details.error_code = failure.code;
}

function pathCandidate(path: string | undefined, source: string): { path: string; source: string } | undefined {
  return path ? { path: resolve(path), source } : undefined;
}

function localRoot(runner: Runner, candidates: Array<{ path: string; source: string }>): {
  path?: string;
  source?: string;
  tried: string[];
} {
  const tried: string[] = [];
  for (const candidate of candidates) {
    tried.push(candidate.path);
    if (!isDirectory(candidate.path)) continue;
    try {
      const result = runner.run("git", ["-C", candidate.path, "rev-parse", "--show-toplevel"]);
      if (result.code === 0 && result.stdout.trim()) {
        return { path: resolve(result.stdout.trim()), source: candidate.source, tried };
      }
    } catch {
      // Try the next owner-provided or Charts path.
    }
  }
  return { tried };
}

function instructionPaths(repositoryPath: string | undefined): Instructions {
  if (!repositoryPath) return { ...EMPTY_INSTRUCTIONS };
  const path = (name: string): string | null => {
    const fullPath = join(repositoryPath, name);
    return existsSync(fullPath) ? fullPath : null;
  };
  return {
    constitution: path("CONSTITUTION.md"),
    agents: path("AGENTS.md"),
    claude: path("CLAUDE.md"),
  };
}

function candidateOf(value: JsonRecord): Candidate | undefined {
  if (value.type !== "repository" || typeof value.id !== "string" || !value.id) return undefined;
  return { id: value.id, name: typeof value.name === "string" ? value.name : null };
}

function repositoryKey(entry: JsonRecord): string | undefined {
  return typeof entry.key === "string" && entry.key.trim() ? entry.key.trim() : undefined;
}

function changeKey(id: string): string | undefined {
  return CHANGE_ID.test(id) ? id.slice(0, id.lastIndexOf("-")) : undefined;
}

function suggestedId(text: string): string | undefined {
  const looksLikePath = isAbsolute(text) || text.includes("/") || text.includes("\\") || text.startsWith(".");
  if (!looksLikePath) return undefined;
  const name = basename(resolve(text));
  return name && name !== "." && name !== "/" ? name : undefined;
}

async function checkChartsVersion(
  runner: Runner,
  location: ModuleLocation,
): Promise<{ location: ModuleLocation; reason?: string }> {
  if (!location.available) return { location, reason: location.unavailableReason ?? "command was not found" };
  const version = await checkModuleVersion(location, "charts", (command, args) => runner.run(command, args));
  return version.supported
    ? { location }
    : { location: { ...location, available: false, unavailableReason: version.reason }, reason: version.reason };
}

function reportError(dependencies: PrepareDependencies, json: boolean, error: BridgeError): number {
  if (dependencies.renderError) return dependencies.renderError(error, json);
  output(dependencies, json, { error });
  return errorExitCode(error);
}

function logbookError(result: { error: string; failure?: BridgeError }): BridgeError {
  return result.failure ?? bridgeError("external", result.error);
}

function addRepositoryResolutionItem(report: PrepareReport, text: string): void {
  const suggestion = suggestedId(text);
  addNeedsOwner(
    report,
    "not-in-charts",
    `Charts does not list ${text}.`,
    { repository: text, ...(suggestion ? { suggested_id: suggestion } : {}) },
  );
}

export async function runPrepare(args: string[], dependencies: PrepareDependencies): Promise<number> {
  const requestedJson = args.includes("--json");
  let parsed: ParsedPrepare;
  try {
    parsed = parsePrepare(args);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const typed = bridgeError("usage", message);
    output(dependencies, requestedJson, { error: typed });
    if (!requestedJson) (dependencies.stderr ?? ((text: string) => void process.stderr.write(text)))(`${usage()}\n`);
    return errorExitCode(typed);
  }
  if (parsed === "help") {
    (dependencies.stdout ?? ((text: string) => void process.stdout.write(text)))(`${usage()}\n`);
    return 0;
  }

  const { runner } = dependencies;
  const json = parsed.json;
  const modules = dependencies.modules ?? discoverModules(
    dependencies.environment,
    dependencies.homeDirectory ?? homedir(),
  );
  const report: PrepareReport = {
    repository: null,
    candidates: [],
    instructions: { ...EMPTY_INSTRUCTIONS },
    needs_owner: [],
    ...(!parsed.unrecorded ? { volume: null } : {}),
  };

  let logbook: Logbook | undefined;
  if (!parsed.unrecorded) {
    if (modules.logbook.available) {
      const version = await checkModuleVersion(modules.logbook, "logbook", (command, commandArgs) =>
        runner.run(command, commandArgs));
      if (!version.supported) {
        const typed = bridgeError("module-version-unsupported", logbookVersionMessage(version), {
          module: "logbook",
          version: version.version ?? "unknown",
          supported_range: MODULE_VERSION_RANGES.logbook,
        });
        return reportError(dependencies, json, typed);
      }
      logbook = logbookFor(dependencies, modules.logbook);
    } else if (dependencies.logbook) {
      logbook = dependencies.logbook;
    } else {
      addNeedsOwner(report, "logbook-unavailable", "Logbook is not available; recorded-change checks cannot run.", {
        reason: modules.logbook.unavailableReason ?? "command was not found",
      });
    }
  }

  const chartsCheck = await checkChartsVersion(runner, modules.charts);
  const charts = chartsCheck.location;
  if (!charts.available) chartsUnavailable(report, chartsCheck.reason ?? "command was not found", "version-check");

  let entry: JsonRecord | undefined;
  if (charts.available) {
    try {
      const exact = showChart(runner, charts, parsed.repository);
      if (exact.listed && (exact.entry.type === undefined || exact.entry.type === "repository")) {
        entry = exact.entry;
      } else {
        const matches = findCharts(runner, charts, parsed.repository)
          .map(candidateOf)
          .filter((candidate): candidate is Candidate => candidate !== undefined);
        if (matches.length > 1) {
          report.candidates = matches;
          addNeedsOwner(report, "choose-repository", "Several repositories match. Choose one by repository ID.", {
            candidates: matches,
          });
        } else if (matches.length === 0) {
          addRepositoryResolutionItem(report, parsed.repository);
        } else {
          const selected = showChart(runner, charts, matches[0].id);
          if (selected.listed) entry = selected.entry;
          else chartsUnavailable(report, `Charts no longer lists ${matches[0].id}.`, "show-match");
        }
      }
    } catch (error) {
      itemFromChartError(report, error, "resolve-repository");
    }
  }

  const pathCandidates = [
    entry?.local_path_status === "ok" && typeof entry.local_path === "string"
      ? pathCandidate(entry.local_path, "charts")
      : undefined,
    pathCandidate(parsed.repoPath, "repo-path"),
    isAbsolute(parsed.repository) ? pathCandidate(parsed.repository, "repository-argument") : undefined,
  ].filter((candidate): candidate is { path: string; source: string } => candidate !== undefined);
  const local = localRoot(runner, pathCandidates);
  if (entry && !local.path) {
    const reason = entry.local_path_status === "ok" && typeof entry.local_path === "string"
      ? `No usable Git worktree was found at ${resolve(entry.local_path)} or an owner-provided path.`
      : "Charts has no usable local path and no owner-provided Git worktree was found.";
    addNeedsOwner(report, "local-path-unusable", reason, {
      local_path_status: entry.local_path_status ?? "unknown",
      tried: local.tried,
    });
  } else if (!entry && (parsed.repoPath || isAbsolute(parsed.repository)) && pathCandidates.length > 0 && !local.path) {
    addNeedsOwner(report, "local-path-unusable", "The owner-provided path is not a usable Git worktree.", {
      tried: local.tried,
    });
  }

  report.instructions = instructionPaths(local.path);
  if (entry && typeof entry.id === "string") {
    const prepared: PreparedRepository = {
      id: entry.id,
      name: typeof entry.name === "string" ? entry.name : null,
      local_path: local.path ?? null,
      local_path_status: local.path ? "ok"
        : entry.local_path_status === "ok" ? "unusable"
        : String(entry.local_path_status ?? "unusable"),
      resolved_ticket_key: typeof entry.resolved_ticket_key === "string" ? entry.resolved_ticket_key : null,
    };
    if (!parsed.unrecorded) {
      const key = repositoryKey(entry);
      if (key) prepared.key = key;
    }
    report.repository = prepared;
  }

  if (!parsed.unrecorded) {
    if (report.repository) {
      const repositoryId = report.repository.id;
      const chartsKey = report.repository.key;
      const key = chartsKey && REPOSITORY_KEY.test(chartsKey) ? chartsKey : undefined;
      if (!chartsKey) {
        addNeedsOwner(report, "key-missing", `Charts has no repository key for ${repositoryId}.`, {
          repository: repositoryId,
        });
      } else if (!key) {
        addNeedsOwner(report, "key-invalid", `Repository key ${chartsKey} for ${repositoryId} must be an uppercase letter and 2 to 4 uppercase letters or digits.`, {
          repository: repositoryId,
          key: chartsKey,
        });
      } else if (charts.available) {
        try {
          const matches = findCharts(runner, charts, key)
            .filter((candidate) => candidate.key === key)
            .map(candidateOf)
            .filter((candidate): candidate is Candidate => candidate !== undefined);
          const conflicts = matches.filter((candidate) => candidate.id !== repositoryId);
          if (conflicts.length > 0) {
            addNeedsOwner(report, "key-conflict", `Repository key ${key} is also used by another Charts repository.`, {
              key,
              repositories: conflicts,
            });
          }
        } catch (error) {
          itemFromChartError(report, error, "check-key-conflict");
        }
      }

      if (logbook) {
        const listed = await logbook.list();
        if (!listed.ok) return reportError(dependencies, json, logbookError(listed));
        const changes: ChangeSummary[] = listed.value;
        if (key) {
          const changeKeys = new Set(changes.filter((change) => change.repository === repositoryId)
            .map((change) => changeKey(change.id)).filter((changeKey): changeKey is string => changeKey !== undefined));
          for (const changeKey of changeKeys) {
            if (changeKey !== key) {
              addNeedsOwner(report, "key-drift", `Logbook changes for ${repositoryId} use key ${changeKey}, but Charts lists ${key}.`, {
                charts_key: key,
                logbook_key: changeKey,
              });
            }
          }
          const conflicts = changes.filter((change) => change.repository !== repositoryId && changeKey(change.id) === key);
          if (conflicts.length > 0) {
            addNeedsOwner(report, "key-conflict", `Repository key ${key} is also used by Logbook changes for another repository.`, {
              key,
              repositories: [...new Set(conflicts.map((change) => change.repository))],
            });
          }
        }

        const existingVolumes = [...new Set(changes.filter((change) => change.repository === repositoryId)
          .map((change) => change.volume).filter((volume): volume is string => typeof volume === "string" && !!volume))];
        if (existingVolumes.length === 1) {
          report.volume = existingVolumes[0];
        } else if (existingVolumes.length > 1) {
          addNeedsOwner(report, "choose-volume", `Changes for ${repositoryId} are in several Logbook volumes.`, {
            volumes: existingVolumes,
          });
        } else {
          const volumes = await logbook.volumes();
          if (!volumes.ok) return reportError(dependencies, json, logbookError(volumes));
          const names = volumes.value.map((volume) => volume.name);
          if (names.length === 1) {
            report.volume = names[0];
          } else if (names.length > 1) {
            addNeedsOwner(report, "choose-volume", "Several Logbook volumes are registered. Choose one.", { volumes: names });
          } else {
            const hintName = report.repository.name ?? repositoryId;
            addNeedsOwner(report, "no-volume", `No Logbook volume is registered. Run logbook init ${hintName}.`, {
              hint: `logbook init ${hintName}`,
            });
          }
        }
      }
    }

    if (logbook) {
      const checked = await logbook.check();
      if (!checked.ok) return reportError(dependencies, json, logbookError(checked));
      const warnings = [...checked.value.warnings, ...checked.warnings];
      report.logbook_check = { warnings: [...new Set(warnings)] };
    }
  }

  output(dependencies, json, report);
  return 0;
}
