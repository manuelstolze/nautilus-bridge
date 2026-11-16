#!/usr/bin/env node

import { spawnSync } from "node:child_process";
import { homedir, tmpdir } from "node:os";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { discoverModules } from "../src/shared/modules.ts";
import type { Environment, Runner } from "../src/shared/types.ts";
import { bridgeHelpText, runDelegateCommand } from "../src/stations/helm/helm.ts";

export * from "../src/stations/helm/helm.ts";

const systemRunner: Runner = {
  run(command, args, options = {}) {
    const result = spawnSync(command, args, {
      cwd: options.cwd,
      encoding: "utf8",
      timeout: options.timeoutMs,
      env: process.env,
    });
    return {
      code: result.status ?? 1,
      stdout: result.stdout ?? "",
      stderr: result.error ? `${result.stderr ?? ""}${result.error.message}` : result.stderr ?? "",
    };
  },
};

export async function main(
  argv = process.argv.slice(2),
  runner: Runner = systemRunner,
  environment: Environment = process.env,
): Promise<number> {
  const [command, ...args] = argv;
  if (command === "--help" || command === "-h" || command === "help") {
    process.stdout.write(`${bridgeHelpText()}\n`);
    return 0;
  }
  if (command === "view") {
    if (args.length > 0) {
      process.stderr.write(`view takes no arguments\n${bridgeHelpText()}\n`);
      return 2;
    }
    const { runViewer } = await import("../src/stations/viewer/view.ts");
    return runViewer({ logbook: discoverModules(environment, homedir()).logbook, temporaryDirectory: tmpdir() });
  }
  if (command === "merge-request") {
    const { runMergeRequest } = await import("../src/stations/radio/merge-request.ts");
    return runMergeRequest(args, { runner, environment, homeDirectory: homedir() });
  }
  if (command !== "delegate") {
    process.stderr.write(`${bridgeHelpText()}\n`);
    return command ? 2 : 0;
  }
  return runDelegateCommand(args, runner, environment);
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  void main().then((code) => {
    process.exitCode = code;
  });
}
