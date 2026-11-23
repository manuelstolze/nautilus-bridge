#!/usr/bin/env node

import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { bridgeError, bridgeErrorOutput, errorExitCode } from "../src/shared/errors.ts";
import type { BridgeError } from "../src/shared/errors.ts";
import { discoverModules } from "../src/shared/modules.ts";
import { stateDirectory } from "../src/shared/watcher-files.ts";
import type { Logbook } from "../src/shared/logbook.ts";
import type { Environment, Runner } from "../src/shared/types.ts";
import { HARNESS_TYPES, runDelegateCommand, type AgentPane, type DelegateReport } from "../src/stations/helm/helm.ts";

const systemRunner: Runner = {
  run(command, args, options = {}) {
    const result = spawnSync(command, args, {
      cwd: options.cwd,
      encoding: "utf8",
      timeout: options.timeoutMs,
      env: options.env ?? process.env,
    });
    return {
      code: result.status ?? 1,
      stdout: result.stdout ?? "",
      stderr: result.error ? `${result.stderr ?? ""}${result.error.message}` : result.stderr ?? "",
    };
  },
};

function helpText(): string {
  const harnessTypes = HARNESS_TYPES.map((harness) => harness.name);
  const defaultHarnessType = HARNESS_TYPES[0].name;
  return [
    "Usage: bridge view [--no-watch] [--interval <seconds>] [--max-agents <n>]",
    "       bridge delegate <change-id> --branch <branch> --base <ref> [options]",
    "       bridge delegate <repository-id>/<slug> --unrecorded --branch <branch> --base <ref> [options]",
    "       bridge queue <change-id> --branch <branch> --harness-type <type> [--repo-path <path>] [--json]",
    "       bridge unqueue <change-id> [--json]",
    "       bridge watch [--interval <seconds>] [--max-agents <n>]",
    "       bridge watch --once",
    "",
    "view shows recorded and unrecorded changes in a read-only terminal viewer.",
    "It starts a watcher unless --no-watch is set; press w on the log screen to start or stop it.",
    "queue records a recorded change's branch and harness type and queues it for the watcher;",
    "unqueue removes the queue flag. Run bridge queue --help for its options.",
    "watch runs in a Herdr pane, records merge requests, marks merged changes done, and",
    "cleans up their worktrees. watch --once runs one poll without delegation, for when no",
    "watcher runs. Run bridge watch --help for its options.",
    "",
    "Options:",
    "  --repo-path <path>     Use this local repository path if Charts has no usable path.",
    `  --harness-type <${harnessTypes.join("|")}>  Harness that runs the implementation agent (default: ${defaultHarnessType}).`,
    "                         On --resume, leave it out unless the owner names one.",
    "  --resume               Resume an existing worktree after owner approval.",
    "  --unrecorded           Read an unrecorded change from the temporary folder, not the Logbook.",
    "  --timeout <seconds>   Wait limit for a new agent (default: 120).",
    "  --json                 Print the compact result as JSON.",
    "  -h, --help             Show this help.",
  ].join("\n");
}

export function renderError(error: BridgeError, json: boolean): number {
  if (json) process.stdout.write(`${JSON.stringify(bridgeErrorOutput(error))}\n`);
  else process.stderr.write(`${error.message}\n`);
  return errorExitCode(error);
}

function printText(report: DelegateReport): string {
  const lines = [report.message];
  if (report.change) lines.push(`change: ${report.change}`);
  if (report.workspace) lines.push(`workspace: ${report.workspace}`);
  if (report.worktree) lines.push(`worktree: ${report.worktree}`);
  if (report.branch) lines.push(`branch: ${report.branch}${report.base ? ` (base ${report.base})` : ""}`);
  if (report.agent) lines.push(`agent: ${report.agent}`);
  if (report.agent_status) lines.push(`agent status: ${report.agent_status}`);
  for (const warning of report.warnings ?? []) lines.push(`warning: ${warning}`);
  return `${lines.join("\n")}\n`;
}

export function watcherLaunch(interval?: number, maxAgents?: number): { command: string; args: string[] } {
  const args = [fileURLToPath(new URL("./bridge.ts", import.meta.url)), "watch"];
  if (interval !== undefined) args.push("--interval", String(interval));
  if (maxAgents !== undefined) args.push("--max-agents", String(maxAgents));
  return { command: process.execPath, args: [...process.execArgv, ...args] };
}

export async function main(
  argv = process.argv.slice(2),
  runner: Runner = systemRunner,
  environment: Environment = process.env,
  logbook?: Logbook,
  agentPane?: AgentPane,
): Promise<number> {
  const [command, ...args] = argv;
  if (command === "--version") {
    const manifest = JSON.parse(readFileSync(fileURLToPath(new URL("../package.json", import.meta.url)), "utf8")) as { version: string };
    process.stdout.write(args.includes("--json")
      ? `${JSON.stringify({ module: "bridge", version: manifest.version })}\n`
      : `bridge ${manifest.version}\n`);
    return 0;
  }
  if (command === "--help" || command === "-h" || command === "help") {
    process.stdout.write(`${helpText()}\n`);
    return 0;
  }
  if (command === "view") {
    const { parseViewArguments, runViewer, viewUsage } = await import("../src/stations/viewer/view.ts");
    const parsed = parseViewArguments(args);
    if ("help" in parsed) {
      process.stdout.write(`${viewUsage()}\n`);
      return 0;
    }
    if ("error" in parsed) {
      const code = renderError(bridgeError("usage", parsed.error), false);
      process.stderr.write(`${viewUsage()}\n`);
      return code;
    }
    const launch = watcherLaunch(parsed.interval, parsed.maxAgents);
    return runViewer({
      logbook: discoverModules(environment, homedir()).logbook,
      temporaryDirectory: tmpdir(),
      startWatcher: {
        ...launch,
        directory: stateDirectory(environment, homedir()),
        enabled: !parsed.noWatch,
      },
      renderError: (error) => renderError(error, false),
    });
  }
  if (command === "watch") {
    const { runWatch } = await import("../src/stations/radio/watch.ts");
    const { delegateQueued } = await import("../src/stations/helm/helm.ts");
    return runWatch(args, {
      runner,
      environment,
      homeDirectory: homedir(),
      delegate: (request, watchLogbook) => delegateQueued(request, watchLogbook, { runner, environment, homeDirectory: homedir() }),
      renderError: (error) => renderError(error, false),
    });
  }
  if (command === "queue" || command === "unqueue") {
    const { runQueue, runUnqueue } = await import("../src/stations/helm/queue.ts");
    const dependencies = { runner, environment, homeDirectory: homedir(), logbook, renderError };
    return command === "queue" ? runQueue(args, dependencies) : runUnqueue(args, dependencies);
  }
  if (command !== "delegate") {
    if (!command) {
      process.stderr.write(`${helpText()}\n`);
      return 0;
    }
    return renderError(bridgeError("usage", `unknown command: ${command}`), args.includes("--json"));
  }

  const result = await runDelegateCommand(args, runner, environment, logbook, agentPane);
  if (result.kind === "help") {
    process.stdout.write(`${helpText()}\n`);
    return 0;
  }
  if (!result.report.ok) return renderError(result.report.error!, result.json);
  if (result.json) process.stdout.write(`${JSON.stringify(result.report)}\n`);
  else process.stdout.write(printText(result.report));
  return result.code;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  void main().then((code) => {
    process.exitCode = code;
  });
}
