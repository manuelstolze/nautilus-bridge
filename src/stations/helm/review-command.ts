import { homedir, tmpdir } from "node:os";
import { resolve } from "node:path";
import { booleanOption, parseCommandArguments, stringOption } from "../../shared/arguments.ts";
import { bridgeCommand } from "../../shared/commands.ts";
import { bridgeError, errorExitCode, type ErrorCode } from "../../shared/errors.ts";
import { createLogbook } from "../../shared/logbook.ts";
import { discoverModules, moduleTransport } from "../../shared/modules.ts";
import type { Environment, Runner } from "../../shared/types.ts";
import { checkModuleVersion, logbookVersionMessage, MODULE_VERSION_RANGES } from "../../shared/versions.ts";
import { detectBackend } from "./backend.ts";
import { HARNESS_TYPE_NAMES, isHarnessType } from "./harness-types.ts";
import { changeIdError } from "./delegate-command.ts";
import { review, reviewTabsFor, type ReviewDependencies, type ReviewOptions, type ReviewReport } from "./review.ts";
import { REVIEW_TEMPLATE_PATH } from "./review-prompt.ts";

// `bridge review` on the command line: its usage, arguments, and text output.

export type ReviewCommandResult =
  { kind: "help"; code: 0 } | { kind: "report"; code: number; report: ReviewReport; json: boolean };

export async function runReviewCommand(
  args: string[],
  runner: Runner,
  environment: Environment,
  overrides: Partial<Pick<ReviewDependencies, "logbook" | "reviewTabs" | "modules" | "temporaryDirectory">> = {},
): Promise<ReviewCommandResult> {
  const options = parseReviewOptions(args);
  if (typeof options === "object" && "error" in options) {
    const report = stop("usage", options.error);
    return { kind: "report", code: errorExitCode(report.error!), report, json: args.includes("--json") };
  }
  if (options === "help") return { kind: "help", code: 0 };

  const modules = overrides.modules ?? discoverModules(environment, homedir());
  const run = (command: string, commandArgs: string[]) => runner.run(command, commandArgs);
  if (!options.unrecorded && modules.logbook.available) {
    const version = await checkModuleVersion(modules.logbook, "logbook", run);
    if (!version.supported) {
      const report = stop("module-version-unsupported", logbookVersionMessage(version, modules.logbook), {
        change: options.changeId,
      });
      report.error!.details = {
        ...report.error!.details,
        module: "logbook",
        version: version.version ?? "unknown",
        supported_range: MODULE_VERSION_RANGES.logbook,
      };
      return { kind: "report", code: errorExitCode(report.error!), report, json: options.json };
    }
  }
  if (modules.charts.available) {
    const version = await checkModuleVersion(modules.charts, "charts", run);
    if (!version.supported) modules.charts = { ...modules.charts, available: false, unavailableReason: version.reason };
  }
  const asyncRunner = (command: string, commandArgs: string[], env?: NodeJS.ProcessEnv) =>
    Promise.resolve(runner.run(command, commandArgs, env ? { env } : undefined));
  const logbook = overrides.logbook ?? createLogbook(modules.logbook, moduleTransport(asyncRunner));
  const report = await review(options, {
    runner,
    environment,
    homeDirectory: homedir(),
    templatePath: REVIEW_TEMPLATE_PATH,
    temporaryDirectory: overrides.temporaryDirectory ?? tmpdir(),
    logbook,
    modules,
    reviewTabs: overrides.reviewTabs ?? reviewTabsFor(detectBackend(environment), runner),
  });
  return { kind: "report", code: report.ok ? 0 : errorExitCode(report.error!), report, json: options.json };
}

export function reviewUsage(): string {
  return [
    "Usage: bridge review <change-id> [options]",
    "       bridge review <repository-id>/<slug> --unrecorded --branch <branch> [options]",
    "",
    "Starts an advisory review of a delegated change: one review agent per review",
    "axis, each in its own Herdr tab or hc terminal in the change's worktree. The review never",
    "approves, marks ready, or merges a merge request.",
    "",
    "Options:",
    `  --harness-type <${HARNESS_TYPE_NAMES.join("|")}>  Harness for the review agents (default: the recorded one, else the picker;`,
    "                         herdr-core has no picker).",
    "  --repo-path <path>     Use this local repository path if Charts has no usable path.",
    "  --branch <branch>      The change's branch when none is recorded.",
    "  --base <ref>           Compare with this base (default: the repository's default branch).",
    "  --unrecorded           Read an unrecorded change from the temporary folder, not the Logbook.",
    "  --json                 Print the result as JSON.",
    "  -h, --help             Show this help.",
  ].join("\n");
}

export function parseReviewOptions(args: string[]): ReviewOptions | "help" | { error: string } {
  const parsed = parseCommandArguments(bridgeCommand("review"), args);
  if (!parsed.ok) return { error: parsed.message };
  if (parsed.help) return "help";
  const { options } = parsed;
  const changeId = parsed.positionals[0];
  const unrecorded = booleanOption(options, "unrecorded");
  const idError = changeIdError(changeId, unrecorded);
  if (idError) return { error: idError };
  const harnessType = stringOption(options, "harness-type");
  const branch = stringOption(options, "branch");
  const base = stringOption(options, "base");
  const repoPath = stringOption(options, "repo-path");
  return {
    changeId,
    unrecorded,
    ...(branch !== undefined ? { branch } : {}),
    ...(base !== undefined ? { base } : {}),
    repoPath: repoPath === undefined ? undefined : resolve(repoPath),
    harnessType: harnessType !== undefined && isHarnessType(harnessType) ? harnessType : undefined,
    json: booleanOption(options, "json"),
  };
}

export function reviewText(report: ReviewReport): string {
  const lines = [report.message];
  if (report.change) lines.push(`change: ${report.change}`);
  if (report.worktree) lines.push(`worktree: ${report.worktree}`);
  if (report.commit) lines.push(`commit: ${report.commit} (merge base ${report.merge_base} with ${report.base})`);
  if (report.uncommitted_changes) lines.push("uncommitted changes: present, not reviewed");
  if (report.trusted_repository)
    lines.push(`trusted in ${report.trusted_in ?? "Claude"}: ${report.trusted_repository}`);
  if (report.report) lines.push(`report: ${report.report}`);
  for (const tab of report.tabs ?? []) {
    const outcome = tab.ok ? `prompt sent to ${tab.harness_type}` : `failed: ${tab.message ?? "unknown"}`;
    lines.push(`${tab.axis}: ${tab.tab ? `tab ${tab.tab}, ` : ""}${outcome}`);
  }
  for (const warning of report.warnings ?? []) lines.push(`warning: ${warning}`);
  return `${lines.join("\n")}\n`;
}

function stop(code: ErrorCode, message: string, details: Partial<ReviewReport> = {}): ReviewReport {
  return { ok: false, message, error: bridgeError(code, message, details), ...details };
}
