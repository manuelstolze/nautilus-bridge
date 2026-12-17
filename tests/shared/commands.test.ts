import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import "./temporary-state.ts";
import test from "node:test";
import { main } from "../../scripts/bridge.ts";
import { ERROR_CODES } from "../../src/shared/errors.ts";
import { BRIDGE_COMMANDS } from "../../src/shared/commands.ts";
import { describeBridge } from "../../src/shared/describe.ts";
import { MODULE_VERSION_RANGES } from "../../src/shared/versions.ts";
import { toRecord, WATCH_EVENTS, watchEvent } from "../../src/shared/watch-events.ts";
import type { Runner } from "../../src/shared/types.ts";

const noCommands: Runner = {
  run(command, args) {
    throw new Error(`unexpected command ${command} ${args.join(" ")}`);
  },
};

async function capture(run: () => Promise<number>): Promise<{ code: number; stdout: string; stderr: string }> {
  let stdout = "";
  let stderr = "";
  const originalStdout = process.stdout.write;
  const originalStderr = process.stderr.write;
  process.stdout.write = ((chunk: string | Uint8Array) => {
    stdout += String(chunk);
    return true;
  }) as typeof process.stdout.write;
  process.stderr.write = ((chunk: string | Uint8Array) => {
    stderr += String(chunk);
    return true;
  }) as typeof process.stderr.write;
  try {
    return { code: await run(), stdout, stderr };
  } finally {
    process.stdout.write = originalStdout;
    process.stderr.write = originalStderr;
  }
}

test("describes each command with summary, schemas, output fields, and error codes", () => {
  const description = describeBridge("2.0.0", { XDG_CONFIG_HOME: "/missing-bridge-config" }, "/tmp");
  assert.equal(description.module, "bridge");
  assert.equal(description.version, "2.0.0");
  assert.deepEqual(description.harness_models, {
    claude: ["default", "opus", "sonnet", "haiku"],
    pi: ["default"],
    copilot: ["default"],
  });
  assert.deepEqual(description.warnings, []);
  // Every harness-type enum lists the shared harness types (NBR-0150).
  const enums = JSON.stringify(description.commands).match(/"enum":\["pi","claude","copilot"(,"default")?\]/g) ?? [];
  assert.equal(enums.length, 5);
  for (const name of ["delegate", "queue"]) {
    const command = description.commands.find((item) => item.name === name);
    assert.ok(command);
    assert.ok("model" in (command.options.properties as Record<string, unknown>));
  }
  assert.deepEqual(
    description.errors.map((error) => error.code),
    Object.keys(ERROR_CODES),
  );
  assert.deepEqual(
    description.errors.map(({ code, category, exit_code, meaning }) => ({
      code,
      category,
      exit_code,
      meaning,
    })),
    Object.entries(ERROR_CODES).map(([code, value]) => ({
      code,
      category: value.category,
      exit_code: value.exitCode,
      meaning: value.meaning,
    })),
  );
  assert.deepEqual(
    description.commands.map((command) => command.name),
    BRIDGE_COMMANDS.map((command) => command.name),
  );
  for (const command of description.commands) {
    assert.ok(command.summary.trim(), `${command.name} has no summary`);
    assert.equal(command.arguments.type, "array", `${command.name} has no argument schema`);
    assert.equal(command.options.type, "object", `${command.name} has no option schema`);
    assert.ok(command.errors.length > 0, `${command.name} has no error codes`);
    assert.ok(
      command.errors.every((code) => Object.hasOwn(ERROR_CODES, code)),
      `${command.name} lists an unknown error code`,
    );
  }
});

test("every command has its usage forms from the command table in one string joined by ' | '", () => {
  const description = describeBridge("2.0.0", { XDG_CONFIG_HOME: "/missing-bridge-config" }, "/tmp");
  for (const command of description.commands) {
    assert.equal(typeof command.usage, "string", `${command.name} has no usage string`);
    assert.ok(command.usage.trim(), `${command.name} has an empty usage`);
    const forms = BRIDGE_COMMANDS.find((item) => item.name === command.name)?.usage ?? [];
    assert.equal(command.usage, forms.join(" | "), command.name);
  }
  const watch = description.commands.find((command) => command.name === "watch");
  assert.ok(watch);
  const watchForms = BRIDGE_COMMANDS.find((command) => command.name === "watch")?.usage ?? [];
  assert.ok(watchForms.length > 1);
  for (const form of watchForms) assert.ok(watch.usage.includes(form), form);
  assert.equal(watch.usage, watchForms.join(" | "));
});

test("every command has an output with a type and described fields; view's names the error", () => {
  const description = describeBridge("2.0.0", { XDG_CONFIG_HOME: "/missing-bridge-config" }, "/tmp");
  for (const command of description.commands) {
    assert.ok(["object", "array"].includes(command.output.type), `${command.name} has no output type`);
    const fields = Object.entries(command.output.fields);
    assert.ok(fields.length > 0, `${command.name} has no output fields`);
    for (const [field, meaning] of fields) assert.ok(meaning.trim(), `${command.name} ${field}`);
  }
  const view = description.commands.find((command) => command.name === "view");
  assert.deepEqual(Object.keys(view?.output.fields ?? {}), ["error"]);
  assert.match(view?.output.fields.error ?? "", /nothing on standard output/);
  assert.match(
    view?.summary ?? "",
    /settings screen, opened with ",".* with Enter .* with r, each through bridge settings/,
  );
});

test("the watch entry lists --status, --json, and --stop and the status output fields", () => {
  const description = describeBridge("2.0.0", { XDG_CONFIG_HOME: "/missing-bridge-config" }, "/tmp");
  const watch = description.commands.find((command) => command.name === "watch");
  assert.ok(watch);
  const options = watch.options.properties as Record<string, unknown>;
  for (const option of ["status", "json", "stop", "poll-now"]) assert.ok(option in options, option);
  for (const option of ["interval", "max-agents", "max-reviews"]) assert.equal(option in options, false, option);
  const view = description.commands.find((command) => command.name === "view");
  const viewOptions = view?.options.properties as Record<string, unknown>;
  assert.deepEqual(Object.keys(viewOptions), ["no-watch"]);
  assert.deepEqual(Object.keys(watch.output?.fields ?? {}), [
    "watcher_running",
    "delegation_paused",
    "delegation_paused_since",
    "agents_held",
    "max_agents",
    "reviews_running",
    "max_reviews",
    "interval",
    "delegate_untargeted",
    "warnings",
  ]);
});

test("the watch entry lists --log, --date, --follow and every catalog event with severity and attributes", () => {
  const description = describeBridge("2.0.0", { XDG_CONFIG_HOME: "/missing-bridge-config" }, "/tmp");
  const watch = description.commands.find((command) => command.name === "watch");
  assert.ok(watch);
  const options = watch.options.properties as Record<string, unknown>;
  for (const option of ["log", "date", "follow"]) assert.ok(option in options, option);
  assert.deepEqual(
    watch.events?.map((event) => event.name),
    Object.keys(WATCH_EVENTS),
  );
  for (const event of watch.events ?? []) {
    const spec = WATCH_EVENTS[event.name as keyof typeof WATCH_EVENTS];
    assert.equal(event.severity, spec.severity, event.name);
    for (const key of spec.attributes) assert.ok(event.attributes.includes(key), `${event.name} ${key}`);
  }
  const delegated = watch.events?.find((event) => event.name === "bridge.watch.change.delegated");
  assert.deepEqual(delegated, {
    name: "bridge.watch.change.delegated",
    severity: "INFO",
    attributes: ["change.id", "branch", "harness.type"],
    optional_attributes: [],
  });
  const described = JSON.parse(JSON.stringify(description)) as typeof description;
  assert.deepEqual(described.commands.find((command) => command.name === "watch")?.events, watch.events);
});

test("every event a watcher writes has exactly the attribute keys describe lists", () => {
  const events =
    describeBridge("2.0.0", { XDG_CONFIG_HOME: "/missing-bridge-config" }, "/tmp").commands.find(
      (command) => command.name === "watch",
    )?.events ?? [];
  const described = new Map(events.map((event) => [event.name, event]));
  const time = new Date("2026-12-04T09:00:00Z");
  const samples = [
    watchEvent.started({
      mode: "once",
      machine: "m",
      processId: 1,
      backend: "hc",
      backendName: "herdr-core",
      backendFromOption: false,
      delegateUntargeted: false,
    }),
    watchEvent.delegated("NBR-0001", "b", "claude"),
    watchEvent.hostSkipped("NBR-0001", "github.com", "down"),
    watchEvent.retrying({ host: "github.com" }, "down", 1, 60_000, time),
    watchEvent.recovered("watcher", 1),
    watchEvent.stoppedError("x"),
    watchEvent.reviewEnded("NBR-0001", "findings", "0123456789"),
    watchEvent.cleanupSkipped("x"),
  ];
  for (const event of samples) {
    const entry = described.get(event.name)!;
    const keys = Object.keys(toRecord(event, time).Attributes).filter((key) => key !== "event.name");
    assert.deepEqual(
      keys.filter((key) => !entry.optional_attributes.includes(key)).sort(),
      [...entry.attributes].sort(),
      event.name,
    );
  }
});

test("no command's options schema lists help", () => {
  const description = describeBridge("2.0.0", { XDG_CONFIG_HOME: "/missing-bridge-config" }, "/tmp");
  for (const command of description.commands) {
    assert.equal(Object.hasOwn(command.options.properties as Record<string, unknown>, "help"), false, command.name);
  }
});

test("--help and -h print help with exit code 0 for every command, also after an unknown option", async () => {
  for (const { name } of BRIDGE_COMMANDS) {
    for (const args of [["--help"], ["-h"], ["--bogus", "--help"], ["--bogus", "-h"]]) {
      const label = `${name} ${args.join(" ")}`;
      const result = await capture(() => main([...name.split(" "), ...args], noCommands, {}));
      assert.equal(result.code, 0, label);
      assert.equal(result.stderr, "", label);
      assert.match(result.stdout, new RegExp(`^(?:Usage: )?\\s*bridge ${name}\\b`, "m"), label);
    }
  }
});

test("delegate help and describe list --backend <hc|herdr>, and --backend tmux is a usage error", async () => {
  const help = await capture(() => main(["delegate", "--help"], noCommands, {}));
  assert.equal(help.code, 0);
  assert.match(help.stdout, /^ {2}--backend <hc\|herdr> {3}Delegate on herdr-core \(hc\) or Herdr TUI \(herdr\)/m);
  const delegate = describeBridge("2.0.0", { XDG_CONFIG_HOME: "/missing-bridge-config" }, "/tmp").commands.find(
    (command) => command.name === "delegate",
  )!;
  assert.deepEqual((delegate.options.properties as Record<string, unknown>).backend, {
    type: "string",
    enum: ["hc", "herdr"],
    description: "delegate on this backend instead of the detected one, from any process",
  });
  const usage = await capture(() =>
    main(
      ["delegate", "NBR-0001", "--branch", "feat/x", "--base", "main", "--backend", "tmux", "--json"],
      noCommands,
      {},
    ),
  );
  assert.equal(usage.code, 1);
  const error = JSON.parse(usage.stdout) as { error: { code: string; message: string } };
  assert.equal(error.error.code, "usage");
  assert.match(error.error.message, /backend must be one of hc, herdr/);
});

// view, watch, and describe print a usage error as text on standard error
// even with --json, as before the shared parser; the others print it as JSON
// on standard output when --json is given.
const TEXT_USAGE_ERRORS = ["view", "watch", "describe"];

test("an invalid argument is a usage error with exit code 1 on each command's stream, with and without --json", async () => {
  for (const name of TEXT_USAGE_ERRORS)
    assert.ok(
      BRIDGE_COMMANDS.some((command) => command.name === name),
      name,
    );
  for (const { name } of BRIDGE_COMMANDS) {
    const text = await capture(() => main([...name.split(" "), "--bogus"], noCommands, {}));
    assert.equal(text.code, 1, name);
    assert.equal(text.stdout, "", name);
    assert.match(text.stderr, /^unknown option: --bogus\n/, name);

    const json = await capture(() => main([...name.split(" "), "--bogus", "--json"], noCommands, {}));
    assert.equal(json.code, 1, `${name} --json`);
    if (TEXT_USAGE_ERRORS.includes(name)) {
      assert.equal(json.stdout, "", `${name} --json`);
      assert.match(json.stderr, /^unknown option: --bogus\n/, `${name} --json`);
    } else {
      assert.equal(json.stderr, "", `${name} --json`);
      const output = JSON.parse(json.stdout) as { error: { code: string; message: string } };
      assert.equal(output.error.code, "usage", `${name} --json`);
      assert.equal(output.error.message, "unknown option: --bogus", `${name} --json`);
    }
  }
});

test("--option=value and option values with a leading dash are usage errors", async () => {
  for (const args of [
    ["queue", "NBR-0001", "--branch=feat/x", "--json"],
    ["review", "NBR-0001", "--harness-type", "-x", "--json"],
    ["delegate", "NBR-0001", "--branch", "-x", "--base", "main", "--json"],
  ]) {
    const result = await capture(() => main(args, noCommands, {}));
    assert.equal(result.code, 1, args.join(" "));
    assert.equal((JSON.parse(result.stdout) as { error: { code: string } }).error.code, "usage", args.join(" "));
  }
});

test("describe --json prints the stored snapshot, apart from the version", async () => {
  const snapshot = readFileSync(new URL("../fixtures/describe.json", import.meta.url), "utf8");
  const configHome = process.env.XDG_CONFIG_HOME;
  process.env.XDG_CONFIG_HOME = "/missing-bridge-config";
  try {
    const result = await capture(() => main(["describe", "--json"], noCommands, {}));
    assert.equal(result.code, 0);
    assert.equal(result.stderr, "");
    const described = JSON.parse(result.stdout) as ReturnType<typeof describeBridge>;
    assert.match(described.version, /^\d+\.\d+\.\d+$/);
    assert.deepEqual(described.requires, MODULE_VERSION_RANGES);
    assert.deepEqual(Object.keys(described.requires).sort(), ["charts", "library", "logbook", "lookout"]);
    // The version changes with every release, so the snapshot holds 0.0.0.
    assert.equal(JSON.stringify({ ...described, version: "0.0.0" }), JSON.stringify(JSON.parse(snapshot)));
  } finally {
    if (configHome === undefined) delete process.env.XDG_CONFIG_HOME;
    else process.env.XDG_CONFIG_HOME = configHome;
  }
});

test("describe JSON and top-level help list the same commands", async () => {
  const versionResult = await capture(() => main(["--version", "--json"], noCommands, {}));
  const version = (JSON.parse(versionResult.stdout) as { version: string }).version;
  const described = await capture(() => main(["describe", "--json"], noCommands, {}));
  assert.equal(described.code, 0);
  assert.equal(described.stderr, "");
  const description = JSON.parse(described.stdout) as ReturnType<typeof describeBridge>;

  const help = await capture(() => main(["--help"], noCommands, {}));
  const helpNames = [
    ...new Set(
      help.stdout.split(/\r?\n/).flatMap((line) => {
        const match = /^(?:Usage: )?\s*bridge\s+(deck init|[a-z][a-z-]*)\b/.exec(line);
        return match ? [match[1]] : [];
      }),
    ),
  ];

  assert.equal(description.version, version);
  assert.deepEqual(Object.keys(description.harness_models).sort(), ["claude", "copilot", "pi"]);
  assert.ok(Array.isArray(description.warnings));
  assert.deepEqual(
    description.commands.map((command) => command.name),
    helpNames,
  );
  assert.deepEqual(
    helpNames,
    BRIDGE_COMMANDS.map((command) => command.name),
  );
});

test("prepare help shows the repository usage without running module commands", async () => {
  const result = await capture(() => main(["prepare", "--help"], noCommands, {}));
  assert.equal(result.code, 0);
  assert.equal(result.stderr, "");
  assert.match(result.stdout, /Usage: bridge prepare <repository>/);
});

test("describe and prepare help name no removed key codes and the Logbook as the key source", async () => {
  const described = await capture(() => main(["describe", "--json"], noCommands, {}));
  const help = await capture(() => main(["prepare", "--help"], noCommands, {}));
  // Built from parts, so a search for the removed codes finds no stale use.
  const removedCodes = new RegExp(["conflict", "drift", "invalid"].map((name) => `key-${name}`).join("|"));
  for (const text of [described.stdout, help.stdout]) assert.doesNotMatch(text, removedCodes);
  const prepare = (JSON.parse(described.stdout) as ReturnType<typeof describeBridge>).commands.find(
    (command) => command.name === "prepare",
  );
  assert.match(JSON.stringify(prepare?.output), /key from its Logbook key record/);
});

test("describe without --json prints each command's usage as prose", async () => {
  const result = await capture(() => main(["describe"], noCommands, {}));
  assert.equal(result.code, 0);
  assert.equal(result.stderr, "");
  assert.match(result.stdout, /^bridge \d+\.\d+\.\d+\n/);
  const lines = result.stdout.split("\n").map((line) => line.trim());
  for (const command of BRIDGE_COMMANDS) {
    for (const form of command.usage) {
      assert.ok(
        lines.some((line) => line.replace(/^Usage: /, "") === `bridge ${command.name}${form ? ` ${form}` : ""}`),
        `${command.name} ${form}`,
      );
    }
    assert.ok(lines.includes(`${command.name}: ${command.summary}`), command.name);
  }
  for (const code of Object.keys(ERROR_CODES))
    assert.ok(
      lines.some((line) => line.startsWith(`${code} (`)),
      code,
    );
});

test("describe rejects unknown options", async () => {
  const unknownOption = await capture(() => main(["describe", "--json", "--bogus"], noCommands, {}));
  assert.equal(unknownOption.code, 1);
  assert.equal(unknownOption.stdout, "");
  assert.equal(unknownOption.stderr, "unknown option: --bogus\n");
});

test("readiness is not a Bridge command; only specify's --readiness names it", async () => {
  const result = await capture(() => main(["readiness"], noCommands, {}));
  assert.equal(result.code, 1);
  assert.equal(result.stdout, "");
  assert.equal(result.stderr, "unknown command: readiness\n");

  const described = await capture(() => main(["describe", "--json"], noCommands, {}));
  const description = JSON.parse(described.stdout) as ReturnType<typeof describeBridge>;
  assert.equal(
    description.commands.some((command) => command.name === "readiness"),
    false,
  );
  const others = { ...description, commands: description.commands.filter((command) => command.name !== "specify") };
  assert.doesNotMatch(JSON.stringify(others), /readiness/i);
});

test("the specify entry lists its argument, options, output fields, and error codes", async () => {
  const description = describeBridge("2.0.0", { XDG_CONFIG_HOME: "/missing-bridge-config" }, "/tmp");
  const specify = description.commands.find((command) => command.name === "specify");
  assert.ok(specify);
  assert.equal((specify.arguments.prefixItems as Array<{ title: string }>)[0].title, "repository-id");
  assert.deepEqual(Object.keys(specify.options.properties as Record<string, unknown>).sort(), [
    "harness-type",
    "json",
    "readiness",
  ]);
  assert.deepEqual(specify.options.required, ["readiness"]);
  assert.deepEqual(Object.keys(specify.output?.fields ?? {}), ["repository", "backend", "harness_type", "space"]);
  assert.deepEqual(specify.errors, [
    "usage",
    "unknown-repository",
    "repository-unavailable",
    "deck-missing",
    "external",
    "not-in-herdr",
    "unsupported-runtime",
  ]);

  const help = await capture(() => main(["--help"], noCommands, {}));
  assert.match(help.stdout, /bridge specify <repository-id> --readiness/);
});

const REJECTED_CHANGE_IDS = ["NB-0001", "NBRIDG-0001"];
const ACCEPTED_CHANGE_IDS = ["NBR-0001", "NBRI-0001", "NBRID-0001"];

const stopAfterParsing: Runner = {
  run() {
    throw new Error("stop after parsing");
  },
};

async function changeIdRejected(args: string[]): Promise<boolean> {
  try {
    const result = await capture(() => main(args, stopAfterParsing, {}));
    return /change ID must be <KEY>-<NNNN>|<change-id> must be /.test(result.stdout + result.stderr);
  } catch {
    return false;
  }
}

test("every command that takes a change ID accepts only a key of 3 to 5 characters", async () => {
  const commands = (changeId: string): string[][] => [
    ["delegate", changeId, "--branch", "feat/x", "--base", "main", "--json"],
    ["review", changeId, "--json"],
    ["queue", changeId, "--branch", "feat/x", "--json"],
    ["unqueue", changeId, "--json"],
  ];
  for (const changeId of REJECTED_CHANGE_IDS) {
    for (const args of commands(changeId)) assert.equal(await changeIdRejected(args), true, args.join(" "));
  }
  for (const changeId of ACCEPTED_CHANGE_IDS) {
    for (const args of commands(changeId)) assert.equal(await changeIdRejected(args), false, args.join(" "));
  }
});

test("describe shows a key of 3 to 5 characters in every change ID pattern", () => {
  const description = describeBridge("2.0.0", { XDG_CONFIG_HOME: "/missing-bridge-config" }, "/tmp");
  const patterns = description.commands.flatMap((command) =>
    ((command.arguments.prefixItems ?? []) as Array<{ title?: string; pattern?: string }>)
      .filter((item) => item.title === "change-id")
      .map((item) => ({ name: command.name, pattern: item.pattern ?? "" })),
  );
  assert.deepEqual(patterns.map((item) => item.name).sort(), ["delegate", "queue", "review", "unqueue"]);
  for (const { name, pattern } of patterns) {
    assert.match(pattern, /\[A-Z\]\[A-Z0-9\]\{2,4\}-\[0-9\]\{4\}/, name);
    assert.doesNotMatch(pattern, /\{1,4\}/, name);
    const recorded = new RegExp(pattern);
    for (const changeId of REJECTED_CHANGE_IDS) assert.equal(recorded.test(changeId), false, `${name} ${changeId}`);
    for (const changeId of ACCEPTED_CHANGE_IDS) assert.equal(recorded.test(changeId), true, `${name} ${changeId}`);
  }
});

test("describe lists the command log's events under the one-shot commands only", () => {
  const description = describeBridge("2.0.0", { XDG_CONFIG_HOME: "/missing-bridge-config" }, "/tmp");
  for (const name of ["delegate", "review", "prepare", "specify", "queue", "unqueue"]) {
    const event = description.commands
      .find((command) => command.name === name)
      ?.events?.find((candidate) => candidate.name === "bridge.command.module_failed");
    assert.deepEqual(
      event,
      {
        name: "bridge.command.module_failed",
        severity: "WARN",
        attributes: [
          "bridge.command",
          "module",
          "module.args",
          "process.exit.code",
          "error.code",
          "reason",
          "process.pid",
        ],
        optional_attributes: ["change.id"],
      },
      name,
    );
  }
  for (const name of ["watch", "view"]) {
    const events = description.commands.find((command) => command.name === name)?.events ?? [];
    assert.equal(
      events.some((event) => event.name.startsWith("bridge.command.")),
      false,
      name,
    );
  }
});

test("describe lists queue --any-machine next to --machine, and the queue usage offers either", () => {
  const description = describeBridge("2.0.0", { XDG_CONFIG_HOME: "/missing-bridge-config" }, "/tmp");
  const queue = description.commands.find((command) => command.name === "queue");
  assert.ok(queue);
  const options = queue.options.properties as Record<string, { type: string; description: string }>;
  assert.equal(options["any-machine"]?.type, "boolean");
  assert.match(options["any-machine"]?.description ?? "", /no target machine/);
  assert.match(options.machine?.description ?? "", /this machine/);
  assert.match(String(queue.usage), /\[--machine <name>\|--any-machine\]/);
  assert.ok("target_machine" in queue.output.fields);
});

test("describe lists settings and trust with their options, output fields, and error codes", () => {
  const description = describeBridge("2.0.0", { XDG_CONFIG_HOME: "/missing-bridge-config" }, "/tmp");
  const settings = description.commands.find((command) => command.name === "settings");
  assert.ok(settings);
  assert.deepEqual(Object.keys(settings.options.properties as Record<string, unknown>), [
    "max-agents",
    "max-reviews",
    "interval",
    "harness-type",
    "model",
    "trust-repository",
    "delegate-untargeted",
    "json",
  ]);
  assert.deepEqual(Object.keys(settings.output.fields), [
    "ok",
    "path",
    "machine",
    "trust_repository",
    "deck",
    "max_agents",
    "max_agents_default",
    "max_reviews",
    "max_reviews_default",
    "interval",
    "interval_default",
    "harness_type",
    "harness_type_default",
    "harness_model",
    "harness_model_default",
    "delegate_untargeted",
    "delegate_untargeted_default",
    "changed",
    "warnings",
  ]);
  assert.deepEqual(settings.errors, ["usage", "external"]);
  const trust = description.commands.find((command) => command.name === "trust");
  assert.ok(trust);
  assert.equal(trust.usage, "<local-path> [--json]");
  assert.deepEqual(Object.keys(trust.output.fields), ["ok", "message", "repository", "result", "copilot_result"]);
  assert.deepEqual(trust.errors, ["usage", "not-a-repository", "external"]);
  assert.equal(ERROR_CODES["not-a-repository"].category, "usage");
});

test("bridge trust outside a Git repository exits with a usage error", async () => {
  const notGit: Runner = { run: () => ({ code: 128, stdout: "", stderr: "fatal: not a git repository" }) };
  const result = await capture(() => main(["trust", "/", "--json"], notGit, {}));
  assert.equal(result.code, 1);
  assert.equal((JSON.parse(result.stdout) as { error: { code: string } }).error.code, "not-a-repository");
});

test("bridge settings --json prints the settings from XDG_CONFIG_HOME", async () => {
  const result = await capture(() =>
    main(["settings", "--json"], noCommands, { XDG_CONFIG_HOME: "/missing-bridge-config", NAUTILUS_MACHINE: "box-1" }),
  );
  assert.equal(result.code, 0);
  assert.deepEqual(JSON.parse(result.stdout), {
    ok: true,
    path: "/missing-bridge-config/nautilus-bridge/settings.json",
    machine: "box-1",
    trust_repository: false,
    deck: null,
    max_agents: 3,
    max_agents_default: true,
    max_reviews: 1,
    max_reviews_default: true,
    interval: 300,
    interval_default: true,
    harness_type: "pi",
    harness_type_default: true,
    harness_model: "default",
    harness_model_default: true,
    delegate_untargeted: false,
    delegate_untargeted_default: true,
    changed: false,
    warnings: [],
  });
});

test("describe lists deck init with --force, its output fields, and both deck error codes", () => {
  const description = describeBridge("2.0.0", { XDG_CONFIG_HOME: "/missing-bridge-config" }, "/tmp");
  const deck = description.commands.find((command) => command.name === "deck init");
  assert.ok(deck);
  assert.equal(deck.usage, "[path] [--force] [--json]");
  assert.deepEqual(Object.keys(deck.options.properties as Record<string, unknown>), ["force", "json"]);
  assert.deepEqual(Object.keys(deck.output.fields), [
    "ok",
    "path",
    "bridge_root",
    "links",
    "files",
    "trust",
    "warnings",
  ]);
  assert.ok(deck.errors.includes("deck-conflict"));
  for (const code of ["deck-missing", "deck-conflict"] as const) {
    assert.ok(
      description.errors.some((error) => error.code === code && error.exit_code === 3),
      code,
    );
  }
});

test("bridge deck init works from the command line and reports a conflict as JSON with exit 3", async () => {
  const home = mkdtempSync(join(tmpdir(), "bridge-deck-cli-"));
  try {
    const environment = { HOME: home, XDG_CONFIG_HOME: join(home, ".config") };
    const created = await capture(() => main(["deck", "init", "--json"], noCommands, environment));
    assert.equal(created.code, 0, created.stdout + created.stderr);
    const report = JSON.parse(created.stdout) as { path: string; trust: string };
    assert.equal(report.path, join(home, "nautilus"));
    assert.equal(report.trust, "written");
    const again = await capture(() => main(["deck", "init"], noCommands, environment));
    assert.match(again.stdout, /already set up; nothing changed/);
    const shown = await capture(() => main(["settings", "--json"], noCommands, environment));
    assert.equal((JSON.parse(shown.stdout) as { deck: string }).deck, report.path);

    const other = join(home, "other");
    mkdirSync(join(other, "guide"), { recursive: true });
    const conflict = await capture(() => main(["deck", "init", other, "--json"], noCommands, environment));
    assert.equal(conflict.code, 3);
    const { error } = JSON.parse(conflict.stdout) as { error: { code: string; details: { entries: string[] } } };
    assert.equal(error.code, "deck-conflict");
    assert.deepEqual(error.details.entries, ["guide"]);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});
