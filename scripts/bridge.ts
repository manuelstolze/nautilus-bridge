#!/usr/bin/env node

import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { bridgeError, bridgeErrorOutput, errorExitCode } from "../src/shared/errors.ts";
import { booleanOption, parseCommandArguments } from "../src/shared/arguments.ts";
import { BRIDGE_COMMANDS, bridgeCommand } from "../src/shared/commands.ts";
import { describeBridge, describeBridgeText } from "../src/shared/describe.ts";
import type { BridgeError } from "../src/shared/errors.ts";
import { recordingRunner } from "../src/shared/command-log.ts";
import { discoverModules } from "../src/shared/modules.ts";
import { stateDirectory } from "../src/shared/watcher-files.ts";
import type { Logbook } from "../src/shared/logbook.ts";
import type { ReviewTabs } from "../src/stations/helm/agent-pane.ts";
import type { Environment, Runner } from "../src/shared/types.ts";
import { HARNESS_TYPES, type AgentPane } from "../src/stations/helm/helm.ts";
import { runDelegateCommand } from "../src/stations/helm/delegate-command.ts";
import type { DelegateReport } from "../src/stations/helm/delegate-report.ts";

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
      stderr: result.error ? `${result.stderr ?? ""}${result.error.message}` : (result.stderr ?? ""),
    };
  },
};

function helpText(): string {
  const harnessTypes = HARNESS_TYPES.map((harness) => harness.name);
  const defaultHarnessType = HARNESS_TYPES[0].name;
  const usages = BRIDGE_COMMANDS.flatMap((command, index) =>
    command.usage.map((usage, usageIndex) => {
      const prefix = index === 0 && usageIndex === 0 ? "Usage: bridge" : "       bridge";
      return `${prefix} ${command.name}${usage ? ` ${usage}` : ""}`;
    }),
  );
  const summaries = BRIDGE_COMMANDS.map(({ name, summary }) => `${name}: ${summary}`);
  return [
    ...usages,
    "",
    ...summaries,
    "It starts a watcher unless --no-watch is set; press w on the log screen to start or stop it.",
    "Run bridge queue --help, bridge review --help, bridge prepare --help, and",
    "bridge specify --help for their options, and bridge deck --help for the deck.",
    "watch --once runs one poll without delegation, for when no",
    "watcher runs. Run bridge watch --help for its options.",
    "",
    "Options:",
    "  --repo-path <path>     Use this local repository path if Charts has no usable path.",
    `  --harness-type <${harnessTypes.join("|")}>  Harness that runs the implementation agent (default: ${defaultHarnessType}).`,
    "                         On --resume, leave it out unless the owner names one.",
    "  --resume               Resume an existing worktree after owner approval.",
    "  --review               Have the agent add the nautilus-review label to the merge request,",
    "                         so the watcher reviews each new head commit.",
    "  --with-review          With --resume, give the agent the change's latest review report.",
    "  --unrecorded           Read an unrecorded change from the temporary folder, not the Logbook.",
    "  --backend <hc|herdr>   Delegate on herdr-core (hc) or Herdr TUI (herdr) from any process;",
    "                         stops before the claim when that backend does not answer.",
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

export function printText(report: DelegateReport): string {
  const lines = [report.message];
  if (report.change) lines.push(`change: ${report.change}`);
  if (report.workspace) lines.push(`workspace: ${report.workspace}`);
  if (report.worktree) lines.push(`worktree: ${report.worktree}`);
  if (report.branch) lines.push(`branch: ${report.branch}${report.base ? ` (base ${report.base})` : ""}`);
  if (report.agent) lines.push(`agent: ${report.agent}`);
  if (report.agent_status) lines.push(`agent status: ${report.agent_status}`);
  if (report.trusted_repository)
    lines.push(`trusted in ${report.agent === "copilot" ? "Copilot" : "Claude"}: ${report.trusted_repository}`);
  for (const warning of report.warnings ?? []) lines.push(`warning: ${warning}`);
  return `${lines.join("\n")}\n`;
}

export function watcherLaunch(): { command: string; args: string[] } {
  const args = [fileURLToPath(new URL("./bridge.ts", import.meta.url)), "watch"];
  return { command: process.execPath, args: [...process.execArgv, ...args] };
}

const ONE_SHOT_COMMANDS = ["delegate", "review", "prepare", "specify", "queue", "unqueue"];

function isOneShot(command: string | undefined): command is string {
  return command !== undefined && ONE_SHOT_COMMANDS.includes(command);
}

// The runner of a one-shot command: it records each failed module call in the
// command log and warns once on standard error when the log cannot be written.
function commandLogRunner(command: string, args: string[], runner: Runner, environment: Environment): Runner {
  return recordingRunner(
    runner,
    discoverModules(environment, homedir()),
    {
      directory: stateDirectory(environment, homedir()),
      command,
      ...(args[0] !== undefined ? { firstArgument: args[0] } : {}),
      processId: process.pid,
      now: () => new Date(),
    },
    (line) => process.stderr.write(`${line}\n`),
  );
}

export async function main(
  argv = process.argv.slice(2),
  runner: Runner = systemRunner,
  environment: Environment = process.env,
  logbook?: Logbook,
  agentPane?: AgentPane,
  reviewTabs?: ReviewTabs,
): Promise<number> {
  const [command, ...args] = argv;
  if (command === "--version") {
    const manifest = JSON.parse(readFileSync(fileURLToPath(new URL("../package.json", import.meta.url)), "utf8")) as {
      version: string;
    };
    process.stdout.write(
      args.includes("--json")
        ? `${JSON.stringify({ module: "bridge", version: manifest.version })}\n`
        : `bridge ${manifest.version}\n`,
    );
    return 0;
  }
  if (command === "describe") {
    const parsed = parseCommandArguments(bridgeCommand("describe"), args);
    if (parsed.ok && parsed.help) {
      process.stdout.write("Usage: bridge describe [--json]\n");
      return 0;
    }
    if (!parsed.ok) return renderError(bridgeError("usage", parsed.message), false);
    const manifest = JSON.parse(readFileSync(fileURLToPath(new URL("../package.json", import.meta.url)), "utf8")) as {
      version: string;
    };
    const description = describeBridge(manifest.version);
    process.stdout.write(
      booleanOption(parsed.options, "json") ? `${JSON.stringify(description)}\n` : describeBridgeText(description),
    );
    return 0;
  }
  if (command === "--help" || command === "-h" || command === "help") {
    process.stdout.write(`${helpText()}\n`);
    return 0;
  }
  if (command === "view") {
    const { parseViewArguments, viewUsage } = await import("../src/stations/viewer/view.ts");
    const { runViewer } = await import("../src/stations/viewer/ui/app.ts");
    const { commandRunner, startProcess } = await import("../src/shared/processes.ts");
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
    const launch = watcherLaunch();
    return runViewer({
      logbook: discoverModules(environment, homedir()).logbook,
      temporaryDirectory: tmpdir(),
      processes: { start: startProcess, commandRunner },
      startWatcher: {
        ...launch,
        directory: stateDirectory(environment, homedir()),
        enabled: !parsed.noWatch,
      },
      renderError: (error) => renderError(error, false),
    });
  }
  if (command === "watch") {
    const { runWatch } = await import("../src/stations/conn/watch.ts");
    return runWatch(args, {
      runner,
      environment,
      homeDirectory: homedir(),
      renderError: (error) => renderError(error, false),
    });
  }
  if (command === "settings") {
    const { runSettingsCommand, settingsText, settingsUsage } = await import("../src/shared/settings.ts");
    const { signalWatcher } = await import("../src/stations/conn/watch-control.ts");
    const result = runSettingsCommand(args, environment, homedir(), (signal, directory) => {
      signalWatcher(signal, directory);
    });
    if (result.kind === "help") {
      process.stdout.write(`${settingsUsage()}\n`);
      return 0;
    }
    if (result.kind === "error") return renderError(result.error, result.json);
    process.stdout.write(result.json ? `${JSON.stringify(result.report)}\n` : settingsText(result.report));
    return 0;
  }
  if (command === "trust") {
    const { runTrustCommand, trustUsage } = await import("../src/stations/helm/trust-command.ts");
    const { claudeTrustFiles } = await import("../src/stations/helm/claude-trust.ts");
    const { copilotTrustFiles } = await import("../src/stations/helm/copilot-trust.ts");
    const home = environment.HOME || homedir();
    const result = runTrustCommand(args, runner, claudeTrustFiles(home), copilotTrustFiles(environment, home));
    if (result.kind === "help") {
      process.stdout.write(`${trustUsage()}\n`);
      return 0;
    }
    if (result.kind === "error") return renderError(result.error, result.json);
    process.stdout.write(result.json ? `${JSON.stringify(result.report)}\n` : `${result.report.message}\n`);
    return 0;
  }
  if (command === "deck") {
    const { deckText, deckUsage, runDeckCommand } = await import("../src/shared/deck.ts");
    const { claudeTrustFiles, recordFolderTrust } = await import("../src/stations/helm/claude-trust.ts");
    const home = environment.HOME || homedir();
    const result = runDeckCommand(args, {
      environment,
      home,
      entryPath: fileURLToPath(import.meta.url),
      trust: (folder) => recordFolderTrust(folder, claudeTrustFiles(home)),
    });
    if (result.kind === "help") {
      process.stdout.write(`${deckUsage()}\n`);
      return 0;
    }
    if (result.kind === "error") return renderError(result.error, result.json);
    process.stdout.write(result.json ? `${JSON.stringify(result.report)}\n` : deckText(result.report));
    return 0;
  }
  if (isOneShot(command)) runner = commandLogRunner(command, args, runner, environment);
  if (command === "review") {
    const { reviewText, reviewUsage, runReviewCommand } = await import("../src/stations/helm/review-command.ts");
    const result = await runReviewCommand(args, runner, environment, {
      ...(logbook ? { logbook } : {}),
      ...(reviewTabs ? { reviewTabs } : {}),
    });
    if (result.kind === "help") {
      process.stdout.write(`${reviewUsage()}\n`);
      return 0;
    }
    if (!result.report.ok) {
      if (!result.json && result.report.tabs) process.stderr.write(reviewText(result.report));
      else return renderError(result.report.error!, result.json);
      return result.code;
    }
    if (result.json) process.stdout.write(`${JSON.stringify(result.report)}\n`);
    else process.stdout.write(reviewText(result.report));
    return result.code;
  }
  if (command === "specify") {
    const { runSpecifyCommand, specifyJson, specifyText, specifyUsage } =
      await import("../src/stations/helm/specify.ts");
    const result = await runSpecifyCommand(args, {
      runner,
      environment,
      homeDirectory: homedir(),
      ...(reviewTabs ? { tabs: reviewTabs } : {}),
    });
    if (result.kind === "help") {
      process.stdout.write(`${specifyUsage()}\n`);
      return 0;
    }
    if (!result.report.ok) return renderError(result.report.error!, result.json);
    process.stdout.write(result.json ? `${JSON.stringify(specifyJson(result.report))}\n` : specifyText(result.report));
    return result.code;
  }
  if (command === "queue" || command === "unqueue") {
    const { runQueue, runUnqueue } = await import("../src/stations/helm/queue.ts");
    const dependencies = { runner, environment, homeDirectory: homedir(), logbook, renderError };
    return command === "queue" ? runQueue(args, dependencies) : runUnqueue(args, dependencies);
  }
  if (command === "prepare") {
    const { runPrepare } = await import("../src/stations/chart-table/prepare.ts");
    return runPrepare(args, { runner, environment, homeDirectory: homedir(), logbook, renderError });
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
