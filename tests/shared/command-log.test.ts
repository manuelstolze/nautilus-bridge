import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  COMMAND_LOG,
  describeCommandEvents,
  recordingRunner,
  type CommandLogContext,
} from "../../src/shared/command-log.ts";
import { logFileName } from "../../src/shared/daily-log.ts";
import { parseLogRecord, type LogRecord } from "../../src/shared/log-record.ts";
import { discoverModules } from "../../src/shared/modules.ts";
import type { CommandResult, Runner } from "../../src/shared/types.ts";

const NOW = new Date("2026-12-04T10:00:00Z");

async function withDirectory(run: (directory: string) => Promise<void>): Promise<void> {
  const directory = await mkdtemp(join(tmpdir(), "command-log-"));
  try {
    await run(directory);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

function context(directory: string, overrides: Partial<CommandLogContext> = {}): CommandLogContext {
  return { directory, command: "delegate", firstArgument: "NBR-0119", processId: 4242, now: () => NOW, ...overrides };
}

function runnerReturning(result: CommandResult): Runner {
  return { run: () => result };
}

function records(directory: string): LogRecord[] {
  const path = join(directory, logFileName(COMMAND_LOG, NOW));
  return readFileSync(path, "utf8")
    .trimEnd()
    .split("\n")
    .map((line) => {
      const parsed = parseLogRecord(line);
      assert.notEqual(parsed, "unreadable");
      return parsed as LogRecord;
    });
}

const modules = discoverModules({ PATH: "" }, "/nonexistent");
const failure = {
  code: 1,
  stdout: JSON.stringify({ error: { code: "change-not-found", message: "no change NBR-0119" } }),
  stderr: "",
};

test("a failed Logbook call becomes one record with the listed attributes", async () => {
  await withDirectory(async (directory) => {
    const runner = recordingRunner(runnerReturning(failure), modules, context(directory), () =>
      assert.fail("no warning"),
    );
    const result = runner.run("logbook", ["show", "NBR-0119", "--document", "spec", "--json"]);
    assert.deepEqual(result, failure);
    const [record, ...rest] = records(directory);
    assert.equal(rest.length, 0);
    assert.equal(record!.SeverityText, "WARN");
    assert.equal(record!.Attributes["event.name"], "bridge.command.module_failed");
    assert.equal(record!.Attributes["bridge.command"], "delegate");
    assert.equal(record!.Attributes.module, "logbook");
    assert.equal(record!.Attributes["module.args"], "show NBR-0119 --document spec");
    assert.equal(record!.Attributes["change.id"], "NBR-0119");
    assert.equal(record!.Attributes["process.exit.code"], 1);
    assert.equal(record!.Attributes["error.code"], "change-not-found");
    assert.equal(record!.Attributes.reason, "no change NBR-0119");
    assert.equal(record!.Attributes["process.pid"], 4242);
    assert.ok(!record!.Body.includes("\n"));
  });
});

test("a failed Charts call is recorded and a command that is no module is not", async () => {
  await withDirectory(async (directory) => {
    const runner = recordingRunner(
      runnerReturning(failure),
      modules,
      context(directory, { command: "prepare", firstArgument: "nautilus-bridge" }),
      () => {},
    );
    runner.run("git", ["status"]);
    runner.run("charts", ["show", "NBR", "--json"]);
    const [record, ...rest] = records(directory);
    assert.equal(rest.length, 0);
    assert.equal(record!.Attributes.module, "charts");
    assert.equal(record!.Attributes["bridge.command"], "prepare");
    assert.equal("change.id" in record!.Attributes, false);
  });
});

test("successful module calls create no file", async () => {
  await withDirectory(async (directory) => {
    const runner = recordingRunner(
      runnerReturning({ code: 0, stdout: "{}", stderr: "" }),
      modules,
      context(directory),
      () => {},
    );
    runner.run("logbook", ["list", "--json"]);
    assert.equal(existsSync(join(directory, logFileName(COMMAND_LOG, NOW))), false);
    assert.deepEqual(readdirSync(directory), []);
  });
});

test("a module override is matched by its script path", async () => {
  await withDirectory(async (directory) => {
    const overridden = {
      ...modules,
      logbook: { command: "/usr/bin/node", args: ["/checkout/bin/logbook.js"], available: true, overridden: true },
    };
    const runner = recordingRunner(runnerReturning(failure), overridden, context(directory), () => {});
    runner.run("/usr/bin/node", ["/other/script.js", "x"]);
    assert.equal(existsSync(join(directory, logFileName(COMMAND_LOG, NOW))), false);
    runner.run("/usr/bin/node", ["/checkout/bin/logbook.js", "show", "NBR-0119", "--json"]);
    assert.equal(records(directory)[0]!.Attributes["module.args"], "show NBR-0119");
  });
});

test("a module that cannot start is recorded with the start error as its reason", async () => {
  await withDirectory(async (directory) => {
    const missing = { code: 1, stdout: "", stderr: "spawnSync logbook ENOENT" };
    const runner = recordingRunner(runnerReturning(missing), modules, context(directory), () => {});
    runner.run("logbook", ["list", "--json"]);
    const record = records(directory)[0]!;
    assert.equal(record.Attributes["process.exit.code"], 1);
    assert.match(String(record.Attributes.reason), /spawnSync logbook ENOENT/);
  });
});

test("secret-like values are replaced in the body, arguments, and reason", async () => {
  await withDirectory(async (directory) => {
    const leaking = { code: 1, stdout: "", stderr: "denied token=abc123 and glpat-abc123" };
    const runner = recordingRunner(runnerReturning(leaking), modules, context(directory), () => {});
    runner.run("charts", ["show", "x", "Bearer abc123", "--json"]);
    const text = readFileSync(join(directory, logFileName(COMMAND_LOG, NOW)), "utf8");
    assert.ok(!text.includes("abc123"));
    assert.match(text, /\[redacted\]/);
  });
});

test("the body and the reason are capped at 1000 characters", async () => {
  await withDirectory(async (directory) => {
    const long = { code: 1, stdout: "", stderr: "x ".repeat(2000) };
    const runner = recordingRunner(runnerReturning(long), modules, context(directory), () => {});
    runner.run("charts", ["list", "--json"]);
    const record = records(directory)[0]!;
    assert.ok(record.Body.length <= 1000);
    assert.ok(String(record.Attributes.reason).length <= 1000);
  });
});

test("a recorded failure removes old commands days and leaves watch days alone", async () => {
  await withDirectory(async (directory) => {
    writeFileSync(join(directory, "commands-2026-11-01.jsonl"), "");
    writeFileSync(join(directory, "commands-2026-12-03.jsonl"), "");
    writeFileSync(join(directory, "watch-2026-11-01.jsonl"), "");
    const runner = recordingRunner(runnerReturning(failure), modules, context(directory), () => {});
    runner.run("logbook", ["list", "--json"]);
    assert.deepEqual(readdirSync(directory).sort(), [
      "commands-2026-12-03.jsonl",
      "commands-2026-12-04.jsonl",
      "watch-2026-11-01.jsonl",
    ]);
  });
});

test("a log that cannot be opened gives one warning naming its path and stops recording", async () => {
  await withDirectory(async (directory) => {
    const blocked = join(directory, "file");
    writeFileSync(blocked, "");
    const warnings: string[] = [];
    const runner = recordingRunner(runnerReturning(failure), modules, context(join(blocked, "state")), (line) =>
      warnings.push(line),
    );
    assert.deepEqual(runner.run("logbook", ["list", "--json"]), failure);
    runner.run("logbook", ["list", "--json"]);
    assert.equal(warnings.length, 1);
    assert.match(warnings[0]!, /^bridge: warning: cannot open the log .*commands-2026-12-04\.jsonl/);
  });
});

test("describeCommandEvents lists both events with their attributes", () => {
  const events = describeCommandEvents();
  assert.deepEqual(
    events.map((event) => event.name),
    ["bridge.command.module_failed", "bridge.command.log.retention_failed"],
  );
  assert.deepEqual(events[0]!.optional_attributes, ["change.id"]);
  assert.equal(events[0]!.severity, "WARN");
});
