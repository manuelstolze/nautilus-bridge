import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import type { Change } from "../../../src/shared/logbook.ts";
import type { CommandResult, Runner } from "../../../src/shared/types.ts";
import { runQueue, runUnqueue } from "../../../src/stations/helm/queue.ts";
import { createInMemoryLogbook, type InMemoryLogbook } from "../../shared/in-memory-logbook.ts";

const ORIGIN = "git@github.com:owner/demo.git";
// This machine's name: NAUTILUS_MACHINE in every run.
const THIS_MACHINE = "this-box";
const BRANCH = "feat/NBR-0006-sample";

class FakeRunner implements Runner {
  readonly calls: Array<{ command: string; args: string[] }> = [];
  origin?: string | undefined = ORIGIN;
  ticketKey: string | null = null;
  // The output of `git rev-list -n 1 --all`, or undefined when the check fails.
  firstCommit?: string | undefined;
  logbookVersion = "0.1.0";
  chartsVersion = "0.1.0";
  private readonly repository: string;
  constructor(repository: string) {
    this.repository = repository;
  }

  run(command: string, args: string[]): CommandResult {
    this.calls.push({ command, args });
    if (command === "git" && args[0] === "check-ref-format") {
      const name = args[1].replace(/^refs\/heads\//, "");
      return /\.\.|\s|^\/|\/$|~|\^|:/.test(name)
        ? { code: 128, stdout: "", stderr: `fatal: '${name}' is not a valid branch name` }
        : { code: 0, stdout: `${name}\n`, stderr: "" };
    }
    if (command === "git" && args.includes("rev-list")) {
      return this.firstCommit === undefined
        ? { code: 128, stdout: "", stderr: "fatal: rev-list failed" }
        : { code: 0, stdout: this.firstCommit, stderr: "" };
    }
    if (command === "git" && args.includes("rev-parse")) return { code: 0, stdout: `${this.repository}\n`, stderr: "" };
    if (command === "git" && args.includes("remote")) {
      return this.origin === undefined
        ? { code: 2, stdout: "", stderr: "error: No such remote 'origin'" }
        : { code: 0, stdout: `${this.origin}\n`, stderr: "" };
    }
    const moduleName =
      command === process.execPath && args[0]?.endsWith("/logbook.js")
        ? "logbook"
        : command === process.execPath && args[0]?.endsWith("/charts.js")
          ? "charts"
          : undefined;
    const moduleArgs = moduleName ? args.slice(1) : args;
    if (moduleName && moduleArgs[0] === "--version") {
      const version = moduleName === "logbook" ? this.logbookVersion : this.chartsVersion;
      return { code: 0, stdout: JSON.stringify({ module: moduleName, version }), stderr: "" };
    }
    const chartArgs = command === process.execPath && args[0]?.endsWith("/charts.js") ? args.slice(1) : args;
    if (
      (command === "charts" || (command === process.execPath && args[0]?.endsWith("/charts.js"))) &&
      chartArgs[0] === "show"
    ) {
      return {
        code: 0,
        stdout: JSON.stringify({
          local_path: this.repository,
          local_path_status: "ok",
          resolved_ticket_key: this.ticketKey,
        }),
        stderr: "",
      };
    }
    return { code: 2, stdout: "", stderr: `unexpected command: ${command} ${args.join(" ")}` };
  }
}

function change(overrides: Partial<Change> = {}): Change {
  return {
    id: "NBR-0006",
    volume: null,
    repository: "demo",
    slug: "sample",
    ticket: null,
    remote: null,
    branch: null,
    documents: { spec: "approved", plan: "approved", tasks: "approved" },
    mergeRequest: null,
    mergeRequestStatus: null,
    prerequisites: [],
    queued: false,
    claimedBy: null,
    harnessType: null,
    harnessModel: null,
    reviewRequest: false,
    targetMachine: null,
    ...overrides,
  };
}

type Run = { code: number; stdout: string; stderr: string; logbook: InMemoryLogbook; runner: FakeRunner };

async function run(
  command: "queue" | "unqueue",
  args: string[],
  changes: Change[],
  configure: (runner: FakeRunner) => void = () => {},
  useInMemoryLogbook = true,
  settings?: Record<string, unknown>,
  environment: Record<string, string | undefined> = { NAUTILUS_MACHINE: THIS_MACHINE },
): Promise<Run> {
  const root = await mkdtemp(join(tmpdir(), "bridge-queue-"));
  try {
    const repository = join(root, "repository");
    const logbookDirectory = join(root, "logbook");
    const charts = join(root, "charts");
    const configHome = join(root, "config");
    for (const path of [
      repository,
      join(logbookDirectory, "bin"),
      join(charts, "bin"),
      join(configHome, "nautilus-bridge"),
    ])
      await mkdir(path, { recursive: true });
    await writeFile(join(logbookDirectory, "bin", "logbook.js"), "process.exit(0);\n");
    await writeFile(join(charts, "bin", "charts.js"), "process.exit(0);\n");
    if (settings) await writeFile(join(configHome, "nautilus-bridge", "settings.json"), JSON.stringify(settings));
    const runner = new FakeRunner(repository);
    configure(runner);
    const logbook = createInMemoryLogbook({ changes });
    let stdout = "";
    let stderr = "";
    const dependencies = {
      runner,
      environment: {
        NAUTILUS_HOME: root,
        NAUTILUS_LOGBOOK: logbookDirectory,
        NAUTILUS_CHARTS: charts,
        XDG_CONFIG_HOME: configHome,
        ...environment,
      },
      hostname: () => "Host_Name",
      homeDirectory: root,
      ...(useInMemoryLogbook ? { logbook } : {}),
      stdout: (text: string) => {
        stdout += text;
      },
      stderr: (text: string) => {
        stderr += text;
      },
    };
    const code = command === "queue" ? await runQueue(args, dependencies) : await runUnqueue(args, dependencies);
    return { code, stdout, stderr, logbook, runner };
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

const queueArgs = (overrides: string[] = []) => ["NBR-0006", "--branch", BRANCH, "--harness-type", "pi", ...overrides];
const writes = (logbook: InMemoryLogbook) =>
  logbook.calls.filter((call) => ["record", "queue", "unqueue", "claim", "done"].includes(call.operation));

test("queue records the branch, harness type, and remote of an approved change, then queues it", async () => {
  const result = await run("queue", queueArgs(), [change()]);
  assert.equal(result.code, 0, result.stderr);
  assert.deepEqual(writes(result.logbook), [
    { operation: "record", changeId: "NBR-0006", fields: { branch: BRANCH, harnessType: "pi", remote: ORIGIN } },
    { operation: "queue", changeId: "NBR-0006", queue: { machine: THIS_MACHINE } },
  ]);
  assert.match(
    result.stdout,
    /Queued NBR-0006 on branch feat\/NBR-0006-sample with harness type pi, model default, review no\./,
  );
});

test("queue uses saved harness and model defaults when the change has none", async () => {
  const result = await run("queue", ["NBR-0006", "--branch", BRANCH, "--json"], [change()], () => {}, true, {
    version: 1,
    harnessType: "claude",
    harnessModel: "sonnet",
  });
  assert.equal(result.code, 0, result.stderr);
  assert.deepEqual(writes(result.logbook), [
    {
      operation: "record",
      changeId: "NBR-0006",
      fields: { branch: BRANCH, harnessType: "claude", harnessModel: "sonnet", remote: ORIGIN },
    },
    { operation: "queue", changeId: "NBR-0006", queue: { machine: THIS_MACHINE } },
  ]);
  const output = JSON.parse(result.stdout) as Record<string, unknown>;
  assert.equal(output.harness_type, "claude");
  assert.equal(output.harness_model, "sonnet");
});

test("recorded or given harness values beat saved defaults", async () => {
  const settings = { version: 1, harnessType: "claude", harnessModel: "sonnet" };
  const recorded = await run(
    "queue",
    ["NBR-0006", "--branch", BRANCH, "--json"],
    [change({ queued: true, branch: BRANCH, harnessType: "pi", remote: ORIGIN })],
    () => {},
    true,
    settings,
  );
  assert.equal(recorded.code, 0, recorded.stderr);
  assert.equal((JSON.parse(recorded.stdout) as Record<string, unknown>).harness_type, "pi");
  assert.equal((JSON.parse(recorded.stdout) as Record<string, unknown>).harness_model, "default");

  const given = await run(
    "queue",
    ["NBR-0006", "--branch", BRANCH, "--harness-type", "pi", "--json"],
    [change()],
    () => {},
    true,
    settings,
  );
  assert.equal(given.code, 0, given.stderr);
  assert.equal((JSON.parse(given.stdout) as Record<string, unknown>).harness_type, "pi");
  assert.equal((JSON.parse(given.stdout) as Record<string, unknown>).harness_model, "default");
});

test("queue records an allowed model and review request", async () => {
  const result = await run(
    "queue",
    ["NBR-0006", "--branch", BRANCH, "--harness-type", "claude", "--model", "opus", "--review", "--json"],
    [change()],
  );

  assert.equal(result.code, 0, result.stderr);
  assert.deepEqual(writes(result.logbook), [
    {
      operation: "record",
      changeId: "NBR-0006",
      fields: { branch: BRANCH, harnessType: "claude", harnessModel: "opus", reviewRequest: "yes", remote: ORIGIN },
    },
    { operation: "queue", changeId: "NBR-0006", queue: { machine: THIS_MACHINE } },
  ]);
  const output = JSON.parse(result.stdout) as Record<string, unknown>;
  assert.equal(output.harness_model, "opus");
  assert.equal(output.review_request, true);
  assert.match(String(output.message), /model opus, review yes/);
});

test("queue accepts copilot as a harness type with the default model", async () => {
  const result = await run(
    "queue",
    ["NBR-0006", "--branch", BRANCH, "--harness-type", "copilot", "--json"],
    [change()],
  );

  assert.equal(result.code, 0, result.stderr);
  assert.deepEqual(writes(result.logbook), [
    {
      operation: "record",
      changeId: "NBR-0006",
      fields: { branch: BRANCH, harnessType: "copilot", remote: ORIGIN },
    },
    { operation: "queue", changeId: "NBR-0006", queue: { machine: THIS_MACHINE } },
  ]);
  assert.equal((JSON.parse(result.stdout) as Record<string, unknown>).harness_type, "copilot");
});

test("queue clears the model and review request when default and no-review are selected", async () => {
  const queued = change({
    queued: true,
    branch: BRANCH,
    harnessType: "claude",
    harnessModel: "opus",
    reviewRequest: true,
    remote: ORIGIN,
    targetMachine: THIS_MACHINE,
  });
  const result = await run(
    "queue",
    ["NBR-0006", "--branch", BRANCH, "--model", "default", "--no-review", "--json"],
    [queued],
  );

  assert.equal(result.code, 0, result.stderr);
  assert.deepEqual(writes(result.logbook), [
    {
      operation: "record",
      changeId: "NBR-0006",
      fields: { harnessModel: "none", reviewRequest: "no" },
    },
  ]);
  assert.equal(result.logbook.changes[0].harnessModel, null);
  assert.equal(result.logbook.changes[0].reviewRequest, false);
  const output = JSON.parse(result.stdout) as Record<string, unknown>;
  assert.equal(output.harness_model, "default");
  assert.equal(output.review_request, false);
});

test("queue keeps the recorded model and review request when options are omitted", async () => {
  const queued = change({
    queued: true,
    branch: BRANCH,
    harnessType: "claude",
    harnessModel: "opus",
    reviewRequest: true,
    remote: ORIGIN,
    targetMachine: THIS_MACHINE,
  });
  const result = await run("queue", ["NBR-0006", "--branch", BRANCH, "--json"], [queued]);

  assert.equal(result.code, 0, result.stderr);
  assert.deepEqual(writes(result.logbook), []);
  const output = JSON.parse(result.stdout) as Record<string, unknown>;
  assert.equal(output.harness_model, "opus");
  assert.equal(output.review_request, true);
});

test("queue does not resend model and review values that already match", async () => {
  const queued = change({
    queued: true,
    branch: BRANCH,
    harnessType: "claude",
    harnessModel: "opus",
    reviewRequest: true,
    remote: ORIGIN,
    targetMachine: THIS_MACHINE,
  });
  const result = await run(
    "queue",
    ["NBR-0006", "--branch", BRANCH, "--model", "opus", "--review", "--json"],
    [queued],
  );

  assert.equal(result.code, 0, result.stderr);
  assert.deepEqual(writes(result.logbook), []);
});

test("queue rejects an unknown model before recording anything", async () => {
  const result = await run(
    "queue",
    ["NBR-0006", "--branch", BRANCH, "--harness-type", "claude", "--model", "gpt", "--json"],
    [change()],
  );

  assert.equal(result.code, 1);
  assert.match(result.stdout, /unknown harness model gpt for claude/);
  assert.match(result.stdout, /default, opus, sonnet, haiku/);
  assert.match(result.stdout, /Nothing was queued/);
  assert.deepEqual(writes(result.logbook), []);
});

test("queue rejects a model when no harness type is given or recorded", async () => {
  const result = await run("queue", ["NBR-0006", "--branch", BRANCH, "--model", "opus"], [change()]);

  assert.equal(result.code, 1);
  assert.match(result.stderr, /requires --harness-type.*or a recorded harness type/);
  assert.deepEqual(writes(result.logbook), []);
});

test("queue rejects --review with --no-review as a usage error", async () => {
  const result = await run("queue", queueArgs(["--review", "--no-review"]), [change()]);

  assert.equal(result.code, 1);
  assert.match(result.stderr, /--review and --no-review cannot be used together/);
  assert.deepEqual(result.logbook.calls, []);
});

test("queue records a target machine and returns it in JSON", async () => {
  const result = await run("queue", queueArgs(["--machine", "laptop-1", "--json"]), [change()]);

  assert.equal(result.code, 0, result.stderr);
  assert.deepEqual(writes(result.logbook), [
    { operation: "record", changeId: "NBR-0006", fields: { branch: BRANCH, harnessType: "pi", remote: ORIGIN } },
    { operation: "queue", changeId: "NBR-0006", queue: { machine: "laptop-1" } },
  ]);
  assert.equal(result.logbook.changes[0].targetMachine, "laptop-1");
  const output = JSON.parse(result.stdout) as Record<string, unknown>;
  assert.equal(output.target_machine, "laptop-1");
});

test("queue rejects an invalid target machine before writing", async () => {
  const result = await run("queue", queueArgs(["--machine", "Laptop_1", "--json"]), [change()]);

  assert.equal(result.code, 1);
  assert.deepEqual(writes(result.logbook), []);
  assert.equal(result.logbook.changes[0].targetMachine, null);
  const output = JSON.parse(result.stdout) as { error: { code: string } };
  assert.equal(output.error.code, "usage");
});

test("queue without --machine or --any-machine targets this machine and reports it", async () => {
  const result = await run("queue", queueArgs(["--json"]), [change()]);

  assert.equal(result.code, 0, result.stderr);
  assert.deepEqual(writes(result.logbook).at(-1), {
    operation: "queue",
    changeId: "NBR-0006",
    queue: { machine: THIS_MACHINE },
  });
  assert.equal(result.logbook.changes[0].targetMachine, THIS_MACHINE);
  const output = JSON.parse(result.stdout) as Record<string, unknown>;
  assert.equal(output.target_machine, THIS_MACHINE);
});

test("queue without --machine takes the lowercased host name when NAUTILUS_MACHINE is not set", async () => {
  const result = await run("queue", queueArgs(["--json"]), [change()], () => {}, true, undefined, {
    NAUTILUS_MACHINE: undefined,
  });
  assert.equal(result.code, 1);
  assert.deepEqual(writes(result.logbook), []);
  const output = JSON.parse(result.stdout) as { error: { code: string; message: string } };
  assert.equal(output.error.code, "usage");
  assert.match(output.error.message, /the machine name 'host_name' from the host name is not valid/);
  assert.match(output.error.message, /Nothing was queued\.$/);
});

test("queue refuses an invalid NAUTILUS_MACHINE without --machine and writes nothing", async () => {
  const result = await run("queue", queueArgs(["--json"]), [change()], () => {}, true, undefined, {
    NAUTILUS_MACHINE: "Bad_Box",
  });
  assert.equal(result.code, 1);
  assert.deepEqual(writes(result.logbook), []);
  assert.equal(result.logbook.changes[0].queued, false);
  const output = JSON.parse(result.stdout) as { error: { code: string; message: string } };
  assert.equal(output.error.code, "usage");
  assert.match(output.error.message, /'Bad_Box' from NAUTILUS_MACHINE is not valid/);
});

test("queue --any-machine records no target machine and reports null", async () => {
  const result = await run("queue", queueArgs(["--any-machine", "--json"]), [change()]);

  assert.equal(result.code, 0, result.stderr);
  assert.deepEqual(writes(result.logbook).at(-1), { operation: "queue", changeId: "NBR-0006" });
  assert.equal(result.logbook.changes[0].targetMachine, null);
  const output = JSON.parse(result.stdout) as Record<string, unknown>;
  assert.equal(output.target_machine, null);
});

test("queue --any-machine clears a target machine on re-queue", async () => {
  const queued = change({ queued: true, branch: BRANCH, harnessType: "pi", remote: ORIGIN, targetMachine: "laptop-1" });
  const result = await run("queue", queueArgs(["--any-machine", "--json"]), [queued]);

  assert.equal(result.code, 0, result.stderr);
  assert.deepEqual(writes(result.logbook), [{ operation: "queue", changeId: "NBR-0006" }]);
  assert.equal(result.logbook.changes[0].targetMachine, null);
  const output = JSON.parse(result.stdout) as Record<string, unknown>;
  assert.equal(output.target_machine, null);
});

test("queue without --machine re-targets a change queued for another machine to this machine", async () => {
  const queued = change({ queued: true, branch: BRANCH, harnessType: "pi", remote: ORIGIN, targetMachine: "laptop-1" });
  const result = await run("queue", queueArgs(["--json"]), [queued]);

  assert.equal(result.code, 0, result.stderr);
  assert.deepEqual(writes(result.logbook), [
    { operation: "queue", changeId: "NBR-0006", queue: { machine: THIS_MACHINE } },
  ]);
  assert.equal(result.logbook.changes[0].targetMachine, THIS_MACHINE);
});

test("queue rejects --machine with --any-machine as a usage error and queues nothing", async () => {
  const result = await run("queue", queueArgs(["--machine", "x", "--any-machine", "--json"]), [change()]);

  assert.equal(result.code, 1);
  assert.deepEqual(writes(result.logbook), []);
  assert.equal(result.logbook.changes[0].queued, false);
  const output = JSON.parse(result.stdout) as { error: { code: string; message: string } };
  assert.equal(output.error.code, "usage");
  assert.match(output.error.message, /--machine and --any-machine cannot be used together/);
});

test("queue help lists --any-machine and the default target", async () => {
  const result = await run("queue", ["--help"], [change()]);
  assert.equal(result.code, 0);
  assert.match(result.stdout, /\[--machine <name>\|--any-machine\]/);
  assert.match(result.stdout, /--any-machine +Record no target machine/);
  assert.match(result.stdout, /Without it and --any-machine, this machine is the target\./);
});

test("queue changes only the target machine on re-queue", async () => {
  const queued = change({ queued: true, branch: BRANCH, harnessType: "pi", remote: ORIGIN, targetMachine: "laptop-1" });
  const result = await run("queue", queueArgs(["--machine", "laptop-2", "--json"]), [queued]);

  assert.equal(result.code, 0, result.stderr);
  assert.deepEqual(writes(result.logbook), [
    { operation: "queue", changeId: "NBR-0006", queue: { machine: "laptop-2" } },
  ]);
  assert.equal(result.logbook.changes[0].targetMachine, "laptop-2");
  const output = JSON.parse(result.stdout) as Record<string, unknown>;
  assert.equal(output.target_machine, "laptop-2");
});

test("queue does not write when the target machine and values are unchanged", async () => {
  const queued = change({ queued: true, branch: BRANCH, harnessType: "pi", remote: ORIGIN, targetMachine: "laptop-1" });
  const result = await run("queue", queueArgs(["--machine", "laptop-1", "--json"]), [queued]);

  assert.equal(result.code, 0, result.stderr);
  assert.deepEqual(writes(result.logbook), []);
  assert.match(result.stdout, /Nothing changed\./);
  const output = JSON.parse(result.stdout) as Record<string, unknown>;
  assert.equal(output.target_machine, "laptop-1");
});

test("queue checks the Logbook version before its first Logbook call", async () => {
  const result = await run(
    "queue",
    queueArgs(),
    [change()],
    (runner) => {
      runner.logbookVersion = "1.3.0";
      runner.chartsVersion = "0.1.0";
    },
    false,
  );

  assert.equal(result.code, 4);
  assert.match(result.stderr, /1\.3\.0/);
  assert.match(result.stderr, /\^0\.1/);
  assert.match(result.stderr, /git pull && npm ci/);
  const calls = result.runner.calls.filter((call) => call.command === process.execPath);
  assert.equal(calls.length, 1);
  assert.ok(calls[0].args[0].endsWith("/logbook.js"));
  assert.deepEqual(calls[0].args.slice(1), ["--version", "--json"]);
  assert.deepEqual(result.logbook.calls, []);
});

test("queue refuses Logbook 1.1.x", async () => {
  const result = await run(
    "queue",
    queueArgs(),
    [change()],
    (runner) => {
      runner.logbookVersion = "1.1.9";
    },
    false,
  );

  assert.equal(result.code, 4);
  assert.match(result.stderr, /version 1\.1\.9 is not supported/);
  assert.match(result.stderr, /Supported range is \^0\.1/);
  assert.deepEqual(result.logbook.calls, []);
});

test("unqueue checks the Logbook version before its first Logbook call", async () => {
  const result = await run(
    "unqueue",
    ["NBR-0006"],
    [change()],
    (runner) => {
      runner.logbookVersion = "1.3.0";
    },
    false,
  );

  assert.equal(result.code, 4);
  assert.match(result.stderr, /1\.3\.0/);
  assert.match(result.stderr, /\^0\.1/);
  assert.match(result.stderr, /git pull && npm ci/);
  const calls = result.runner.calls.filter((call) => call.command === process.execPath);
  assert.equal(calls.length, 1);
  assert.ok(calls[0].args[0].endsWith("/logbook.js"));
  assert.deepEqual(calls[0].args.slice(1), ["--version", "--json"]);
  assert.deepEqual(result.logbook.calls, []);
});

test("queue refuses tickets that do not match the repository ticket key before writing", async () => {
  const changeId = "ABC-0049";
  const branch = "feat/ABC-0049-sample";
  for (const ticket of ["XYZ-77", "ABCD-1"]) {
    const args = [changeId, "--branch", branch, "--harness-type", "pi"];
    const result = await run("queue", args, [change({ id: changeId, ticket })], (runner) => {
      runner.ticketKey = "ABC";
    });

    assert.equal(result.code, 3);
    assert.match(result.stderr, new RegExp(`ticket ${ticket} does not match ticket key ABC; expected ABC-<number>`));
    assert.match(result.stderr, /Nothing was queued\./);
    assert.deepEqual(writes(result.logbook), []);
    assert.equal(
      result.runner.calls.some((call) => call.command === "git" && call.args.includes("remote")),
      false,
    );
  }
});

test("queue accepts tickets that match the repository ticket key", async () => {
  const changeId = "ABC-0049";
  const branch = "feat/ABC-0049-sample";
  for (const ticket of ["ABC-0", "ABC-1234"]) {
    const args = [changeId, "--branch", branch, "--harness-type", "pi"];
    const result = await run("queue", args, [change({ id: changeId, ticket })], (runner) => {
      runner.ticketKey = "ABC";
    });

    assert.equal(result.code, 0, result.stderr);
    assert.deepEqual(
      writes(result.logbook).map((call) => call.operation),
      ["record", "queue"],
    );
  }
});

test("queue without an origin remote records the branch and harness type only", async () => {
  const result = await run("queue", queueArgs(), [change()], (runner) => {
    runner.origin = undefined;
  });
  assert.equal(result.code, 0, result.stderr);
  assert.deepEqual(writes(result.logbook)[0], {
    operation: "record",
    changeId: "NBR-0006",
    fields: { branch: BRANCH, harnessType: "pi" },
  });
});

test("queue refusals use category exit codes and write nothing", async () => {
  const cases: Array<{ name: string; changes: Change[]; args?: string[]; message: RegExp; code: number }> = [
    {
      name: "unapproved tasks",
      changes: [change({ documents: { spec: "approved", plan: "approved", tasks: "draft" } })],
      message: /tasks\.md must be approved/,
      code: 3,
    },
    {
      name: "a done change",
      changes: [change({ documents: { spec: "done", plan: "approved", tasks: "approved" } })],
      message: /NBR-0006 is done/,
      code: 3,
    },
    {
      name: "an abandoned change",
      changes: [change({ documents: { spec: "abandoned", plan: "approved", tasks: "approved" } })],
      message: /NBR-0006 is abandoned/,
      code: 3,
    },
    { name: "a claimed change", changes: [change({ claimedBy: "laptop-2" })], message: /claimed by laptop-2/, code: 3 },
    {
      name: "an invalid branch",
      changes: [change()],
      args: ["NBR-0006", "--branch", "bad..name", "--harness-type", "pi"],
      message: /not a valid Git branch name/,
      code: 1,
    },
    {
      name: "a reflog form",
      changes: [change()],
      args: ["NBR-0006", "--branch", "@{-1}", "--harness-type", "pi"],
      message: /not a valid Git branch name/,
      code: 1,
    },
    {
      name: "a different recorded branch",
      changes: [change({ branch: "feat/other" })],
      message: /already records branch feat\/other/,
      code: 3,
    },
    { name: "an unrecorded change", changes: [], message: /Change not found: NBR-0006/, code: 2 },
  ];
  for (const item of cases) {
    const result = await run("queue", item.args ?? queueArgs(), item.changes);
    assert.equal(result.code, item.code, item.name);
    assert.match(result.stderr, item.message, item.name);
    assert.match(result.stderr, /Nothing was queued\./, item.name);
    assert.deepEqual(writes(result.logbook), [], item.name);
  }
});

test("queue refuses --option=value and a value with a leading dash as usage errors and writes nothing", async () => {
  for (const args of [
    ["NBR-0001", "--branch=feat/x", "--json"],
    ["NBR-0006", "--branch", "-x", "--harness-type", "pi", "--json"],
  ]) {
    const result = await run("queue", args, [change()]);
    assert.equal(result.code, 1, args.join(" "));
    const output = JSON.parse(result.stdout) as { error: { code: string } };
    assert.equal(output.error.code, "usage", args.join(" "));
    assert.deepEqual(writes(result.logbook), [], args.join(" "));
  }
});

test("queue refuses a repository without commits and writes nothing", async () => {
  const result = await run("queue", queueArgs(["--json"]), [change()], (runner) => {
    runner.firstCommit = "";
    runner.origin = undefined;
  });
  assert.equal(result.code, 3);
  const output = JSON.parse(result.stdout) as { error: { code: string; message: string } };
  assert.equal(output.error.code, "refused");
  assert.match(
    output.error.message,
    /\/repository has no commits yet, so base main names no commit\. Make a first commit on main and queue again\. Nothing was queued\.$/,
  );
  assert.doesNotMatch(output.error.message, /push it to origin/);
  assert.equal(output.error.message.match(/Nothing was queued\./g)?.length, 1);
  assert.deepEqual(writes(result.logbook), []);
  assert.deepEqual(
    result.logbook.changes.find((item) => item.id === "NBR-0006"),
    change(),
  );
});

test("queue on a repository without commits asks to push when it has an origin", async () => {
  const result = await run("queue", queueArgs(), [change()], (runner) => {
    runner.firstCommit = "";
  });
  assert.equal(result.code, 3);
  assert.match(
    result.stderr,
    /has no commits yet, so base main names no commit\. Make a first commit on main, push it to origin, and queue again\. Nothing was queued\./,
  );
  assert.deepEqual(writes(result.logbook), []);
});

test("queue queues as before when the check for commits fails", async () => {
  const failed = await run("queue", queueArgs(), [change()], (runner) => {
    runner.firstCommit = undefined;
  });
  const withCommits = await run("queue", queueArgs(), [change()], (runner) => {
    runner.firstCommit = "abc123\n";
  });
  assert.equal(failed.code, 0, failed.stderr);
  assert.equal(failed.stdout, withCommits.stdout);
  assert.deepEqual(writes(failed.logbook), writes(withCommits.logbook));
  assert.ok(failed.runner.calls.some((call) => call.args.includes("rev-list")));
});

test("queue JSON failures include typed codes and details", async () => {
  const cases: Array<{
    name: string;
    changes: Change[];
    args?: string[];
    configure?: (runner: FakeRunner) => void;
    code: number;
    category: string;
    details: Record<string, unknown>;
  }> = [
    {
      name: "not-approved",
      changes: [change({ documents: { spec: "draft", plan: "approved", tasks: "approved" } })],
      code: 3,
      category: "refused",
      details: { documents: ["spec"] },
    },
    {
      name: "branch-mismatch",
      changes: [change({ branch: "feat/other" })],
      code: 3,
      category: "refused",
      details: {},
    },
    {
      name: "ticket-mismatch",
      changes: [change({ ticket: "XYZ-77" })],
      configure: (runner) => {
        runner.ticketKey = "ABC";
      },
      code: 3,
      category: "refused",
      details: {},
    },
    {
      name: "change-not-found",
      changes: [],
      code: 2,
      category: "not-found",
      details: {},
    },
    {
      name: "usage",
      changes: [change()],
      args: ["NBR-0006", "--branch", "bad..name", "--harness-type", "pi", "--json"],
      code: 1,
      category: "usage",
      details: {},
    },
    {
      name: "module-version-unsupported",
      changes: [change()],
      configure: (runner) => {
        runner.logbookVersion = "1.3.0";
      },
      code: 4,
      category: "external",
      details: { module: "logbook", version: "1.3.0", supported_range: "^0.1" },
    },
  ];
  for (const item of cases) {
    const result = await run("queue", item.args ?? queueArgs(["--json"]), item.changes, item.configure);
    assert.equal(result.code, item.code, item.name);
    const output = JSON.parse(result.stdout) as {
      error: { code: string; message: string; details: Record<string, unknown> };
    };
    assert.equal(output.error.code, item.name);
    for (const [key, value] of Object.entries(item.details)) {
      assert.deepEqual(output.error.details[key], value, `${item.name}: ${key}`);
    }
    assert.equal(output.error.details.change, "NBR-0006", item.name);
  }
});

test("queue with an unknown harness type is a usage error", async () => {
  const result = await run("queue", ["NBR-0006", "--branch", BRANCH, "--harness-type", "codex"], [change()]);
  assert.equal(result.code, 1);
  assert.match(result.stderr, /--harness-type must be one of pi, claude, copilot/);
  assert.deepEqual(result.logbook.calls, []);
});

test("queuing again with the same values writes nothing", async () => {
  const queued = change({
    queued: true,
    branch: BRANCH,
    harnessType: "pi",
    remote: ORIGIN,
    targetMachine: THIS_MACHINE,
  });
  const result = await run("queue", queueArgs(["--json"]), [queued]);
  assert.equal(result.code, 0, result.stderr);
  assert.deepEqual(writes(result.logbook), []);
  assert.match(result.stdout, /already queued.*Nothing changed\./);
  const output = JSON.parse(result.stdout) as Record<string, unknown>;
  assert.equal(output.target_machine, THIS_MACHINE);
});

test("queuing a queued change with a new harness type records only the harness type", async () => {
  const queued = change({
    queued: true,
    branch: BRANCH,
    harnessType: "pi",
    remote: ORIGIN,
    targetMachine: THIS_MACHINE,
  });
  const result = await run("queue", ["NBR-0006", "--branch", BRANCH, "--harness-type", "claude", "--json"], [queued]);
  assert.equal(result.code, 0, result.stderr);
  assert.deepEqual(writes(result.logbook), [
    { operation: "record", changeId: "NBR-0006", fields: { harnessType: "claude" } },
  ]);
  const report = JSON.parse(result.stdout) as Record<string, unknown>;
  assert.equal(report.ok, true);
  assert.equal(report.harness_type, "claude");
});

test("unqueue uses usage and not-found category exit codes", async () => {
  const usage = await run("unqueue", ["--bogus"], [change()]);
  assert.equal(usage.code, 1);
  assert.match(usage.stderr, /unknown option: --bogus/);

  const missing = await run("unqueue", ["NBR-0007", "--json"], [change()]);
  assert.equal(missing.code, 2);
  const output = JSON.parse(missing.stdout) as {
    error: { code: string; message: string; details: Record<string, unknown> };
  };
  assert.equal(output.error.code, "change-not-found");
  assert.equal(output.error.message, "Change not found: NBR-0007");
  assert.deepEqual(output.error.details, { change: "NBR-0007" });
});

test("unqueue removes the queue flag and target machine", async () => {
  const pinned = change({ queued: true, targetMachine: "laptop-1" });
  const result = await run("unqueue", ["NBR-0006"], [pinned]);
  assert.equal(result.code, 0, result.stderr);
  assert.equal(result.logbook.changes[0].queued, false);
  assert.equal(result.logbook.changes[0].targetMachine, null);
});

test("unqueue on a claimed change keeps the typed Logbook error", async () => {
  const result = await run("unqueue", ["NBR-0006", "--json"], [change({ queued: true, claimedBy: "laptop-2" })]);
  assert.equal(result.code, 3);
  const output = JSON.parse(result.stdout) as {
    error: { code: string; message: string; details: Record<string, unknown> };
  };
  assert.equal(output.error.code, "claim-held");
  assert.equal(output.error.message, "cannot unqueue NBR-0006: it is claimed by laptop-2");
  assert.deepEqual(output.error.details, { change: "NBR-0006", claimed_by: "laptop-2" });
  assert.equal(result.logbook.changes[0].queued, true);
});

test("queue warns and still queues when the branch lacks the ticket scope", async () => {
  const branch = "feat/XYZ-0002_catalog-file";
  const args = ["NBR-0006", "--branch", branch, "--harness-type", "pi", "--json"];
  const result = await run("queue", args, [change({ ticket: "ABC-0" })]);

  assert.equal(result.code, 0, result.stderr);
  assert.equal(writes(result.logbook).at(-1)?.operation, "queue");
  const output = JSON.parse(result.stdout) as { message: string; warnings?: string[] };
  assert.equal(output.warnings?.length, 1);
  assert.match(output.warnings![0], /branch feat\/XYZ-0002_catalog-file does not contain the scope ABC-0/);
  assert.match(output.warnings![0], /branch rules/);
  assert.ok(output.message.includes(`\nwarning: ${output.warnings![0]}`), output.message);
});

test("queue gives no branch-scope warning for a branch with the scope or without a warning", async () => {
  const withScope = await run(
    "queue",
    ["NBR-0006", "--branch", "feat/ABC-0_catalog-file", "--harness-type", "pi", "--json"],
    [change({ ticket: "ABC-0" })],
  );
  assert.equal(withScope.code, 0, withScope.stderr);
  assert.equal("warnings" in JSON.parse(withScope.stdout), false);
  assert.doesNotMatch(withScope.stdout, /does not contain the scope/);

  const plain = await run("queue", queueArgs(["--json"]), [change()]);
  assert.equal(plain.code, 0, plain.stderr);
  assert.equal("warnings" in JSON.parse(plain.stdout), false);
});
