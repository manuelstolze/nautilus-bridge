#!/usr/bin/env node

// One-time migration of repository keys from Charts and Logbook change
// folders into Logbook key records (NBR-0113). It is not a `bridge` command.
import { spawnSync } from "node:child_process";
import { homedir } from "node:os";
import { discoverModules } from "../src/shared/modules.ts";
import type { Runner } from "../src/shared/types.ts";
import { runKeyMigration } from "../src/stations/chart-table/key-migration.ts";

const systemRunner: Runner = {
  run(command, args, options = {}) {
    const result = spawnSync(command, args, { encoding: "utf8", env: options.env ?? process.env });
    return {
      code: result.status ?? 1,
      stdout: result.stdout ?? "",
      stderr: result.error ? `${result.stderr ?? ""}${result.error.message}` : result.stderr ?? "",
    };
  },
};

process.exitCode = await runKeyMigration(process.argv.slice(2), {
  runner: systemRunner,
  modules: discoverModules(process.env, homedir()),
  stdout: (text) => void process.stdout.write(text),
  stderr: (text) => void process.stderr.write(text),
});
