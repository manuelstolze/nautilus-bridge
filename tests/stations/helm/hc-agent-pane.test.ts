import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import type { PrepareOptions, Runtime } from "../../../src/stations/helm/agent-pane.ts";
import { createGitWorktree } from "../../../src/stations/helm/git-worktree.ts";
import {
  createHcAgentPane,
  ensureRepositorySpace,
  hcTerminal,
  HERDR_SPACE_LABEL,
  herdrSpaceId,
  startHcAgent,
} from "../../../src/stations/helm/hc-agent-pane.ts";
import type { Runner } from "../../../src/shared/types.ts";
import { InMemoryHc, type HcTerminal } from "./in-memory-hc.ts";

const BRANCH = "feat/NBR-0006-sample";
const IMPLEMENTATION = { "nautilus.change": "NBR-0006", "nautilus.role": "implementation" };

// Git runs for real; hc is the in-memory one; every other command, such as
// herdr, is recorded and fails, as if it were not installed.
const gitRunner: Runner = {
  run(command, args) {
    if (command !== "git") return { code: 2, stdout: "", stderr: `unexpected command: ${command}` };
    const result = spawnSync(command, args, { encoding: "utf8" });
    return { code: result.status ?? 1, stdout: result.stdout ?? "", stderr: result.stderr ?? "" };
  },
};

type World = {
  // A folder on the Bridge's PATH that holds fake `claude` and `pi`
  // programs; the hc holder's PATH does not matter.
  bin: string;
  hc: InMemoryHc;
  runner: Runner;
  runnerCalls: Array<{ command: string; args: string[] }>;
  runtime: Runtime;
  repository: string;
  home: string;
  worktree: string;
  herdrCalls(): string[][];
  tick(ms: number): void;
};

function withWorld(body: (world: World) => Promise<void>): Promise<void> {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "bridge-hc-pane-")));
  const repository = join(root, "demo");
  spawnSync("git", ["init", "-q", "-b", "main", repository]);
  spawnSync("git", [
    "-C",
    repository,
    "-c",
    "user.name=T",
    "-c",
    "user.email=t@example.com",
    "commit",
    "-q",
    "--allow-empty",
    "-m",
    "init",
  ]);
  let time = 0;
  const runtime: Runtime = {
    now: () => time,
    sleep: async (milliseconds) => {
      time += milliseconds;
    },
  };
  const home = join(root, "home");
  const bin = join(root, "bin");
  mkdirSync(bin);
  for (const name of ["claude", "pi", "copilot"]) {
    writeFileSync(join(bin, name), "#!/bin/sh\nexit 0\n");
    chmodSync(join(bin, name), 0o755);
  }
  const hc = new InMemoryHc(() => time, gitRunner);
  const runnerCalls: Array<{ command: string; args: string[] }> = [];
  const runner: Runner = {
    run(command, args) {
      runnerCalls.push({ command, args });
      if (command === "hc") return hc.run(command, args);
      if (command === "herdr") return { code: 127, stdout: "", stderr: "herdr: command not found" };
      if (command === "sh") {
        const result = spawnSync(command, args, {
          encoding: "utf8",
          env: { ...process.env, PATH: `${bin}:/usr/bin:/bin` },
        });
        return { code: result.status ?? 1, stdout: result.stdout ?? "", stderr: result.stderr ?? "" };
      }
      return gitRunner.run(command, args);
    },
  };
  return body({
    bin,
    hc,
    runner,
    runnerCalls,
    runtime,
    repository,
    home,
    herdrCalls: () => runnerCalls.filter(({ command }) => command === "herdr").map(({ args }) => args),
    worktree: join(home, ".herdr", "worktrees", "demo", "feat-nbr-0006-sample"),
    tick: (milliseconds) => {
      time += milliseconds;
    },
  }).finally(() => rmSync(root, { recursive: true, force: true }));
}

type ModelPrepareOptions = PrepareOptions & { model?: string };

function options(world: World, overrides: Partial<ModelPrepareOptions> = {}): ModelPrepareOptions {
  return {
    repositoryPath: world.repository,
    branch: BRANCH,
    base: "main",
    harnessType: "claude",
    harnessTypeGiven: true,
    resume: false,
    timeoutMs: 10_000,
    herdrName: "nbr-0006",
    changeId: "NBR-0006",
    ...overrides,
  };
}

function pane(world: World) {
  return createHcAgentPane({ runner: world.runner, runtime: world.runtime, homeDirectory: world.home });
}

function existingWorktree(world: World): void {
  createGitWorktree(gitRunner, world.repository, BRANCH, "main", world.home);
}

test("existingWorktree returns nothing when the branch is absent", async () => {
  await withWorld(async (world) => {
    const result = await pane(world).existingWorktree(world.repository, BRANCH);
    assert.deepEqual(result, { ok: true });
    assert.deepEqual(
      world.runnerCalls.map(({ command, args }) => [command, ...args]),
      [["git", "-C", world.repository, "worktree", "list", "--porcelain"]],
    );
    assert.equal(world.hc.hcCalls().length, 0);
    assert.equal(world.herdrCalls().length, 0);
  });
});

test("existingWorktree returns the path for one matching branch", async () => {
  await withWorld(async (world) => {
    existingWorktree(world);
    const result = await pane(world).existingWorktree(world.repository, BRANCH);
    assert.deepEqual(result, { ok: true, path: world.worktree });
    assert.equal(world.hc.hcCalls().length, 0);
    assert.equal(world.herdrCalls().length, 0);
  });
});

test("existingWorktree fails when more than one worktree has the branch", async () => {
  await withWorld(async (world) => {
    const runner: Runner = {
      run(command, args) {
        if (command === "git" && args.includes("--porcelain")) {
          return {
            code: 0,
            stdout:
              `worktree ${world.repository}\nbranch refs/heads/main\n\n` +
              `worktree /first\nbranch refs/heads/${BRANCH}\n\n` +
              `worktree /second\nbranch refs/heads/${BRANCH}\n`,
            stderr: "",
          };
        }
        return world.runner.run(command, args);
      },
    };
    const result = await createHcAgentPane({ runner, runtime: world.runtime }).existingWorktree(
      world.repository,
      BRANCH,
    );
    assert.deepEqual(result, {
      ok: false,
      message: `More than one Git worktree uses branch ${BRANCH}.`,
      details: {},
    });
    assert.equal(world.hc.hcCalls().length, 0);
    assert.equal(world.herdrCalls().length, 0);
  });
});

test("existingHarness reads the harness label of the change's implementation terminal", async () => {
  await withWorld(async (world) => {
    assert.equal(await pane(world).existingHarness(world.repository, BRANCH, "NBR-0006"), undefined);
    world.hc.addTerminal({
      argv: ["claude"],
      status: "idle",
      labels: { ...IMPLEMENTATION, "nautilus.harness": "claude" },
    });
    assert.equal(await pane(world).existingHarness(world.repository, BRANCH, "NBR-0006"), "claude");
    assert.equal(await pane(world).existingHarness(world.repository, BRANCH), undefined);
    assert.equal(
      world.hc.hcCalls().some((args) => args[0] === "run" || args[0] === "send"),
      false,
    );
  });
});

test("a new delegation creates a plain Git worktree at the established path, without Herdr", async () => {
  await withWorld(async (world) => {
    world.hc.newTerminal = { status: undefined, changes: [{ at: 2_000, status: "idle" }] };
    const prepared = await pane(world).prepare(options(world));
    assert.equal(prepared.ok, true, prepared.ok ? "" : prepared.message);
    if (!prepared.ok) return;
    assert.equal(prepared.ready.mode, "delegated");
    assert.equal(prepared.ready.worktreePath, world.worktree);
    assert.equal(existsSync(world.worktree), true);
    assert.deepEqual(world.herdrCalls(), []);
    const createIndex = world.runnerCalls.findIndex(
      ({ command, args }) =>
        command === "git" && args.includes("worktree") && args.includes("add") && args.includes(world.worktree),
    );
    const startIndex = world.runnerCalls.findIndex(({ command, args }) => command === "hc" && args[0] === "run");
    assert.ok(createIndex >= 0 && startIndex > createIndex);

    assert.equal(world.hc.terminals.length, 1);
    const [terminal] = world.hc.terminals;
    assert.deepEqual(terminal.argv, [join(world.bin, "claude")]);
    assert.equal(terminal.cwd, world.worktree);
    assert.equal(terminal.name, "nbr-0006");
    assert.equal(terminal.parent, null);
    assert.deepEqual(terminal.labels, {
      ...IMPLEMENTATION,
      "nautilus.harness": "claude",
      [HERDR_SPACE_LABEL]: "nautilus-NBR-0006",
    });
    assert.equal("herdr.tab" in terminal.labels, false);

    const sent = await prepared.ready.send("the prompt");
    assert.deepEqual(sent, { ok: true, status: "working" });
    assert.deepEqual(terminal.sent, ["the prompt"]);
    assert.equal(
      world.hc.calls.some((call) => call.command === "herdr"),
      false,
    );
    assert.equal(
      world.hc.calls.some((call) => call.command === "herdr-app"),
      false,
    );
    const run = world.hc.hcCalls().find((args) => args[0] === "run")!;
    assert.ok(run.includes("--bg") && run.includes("--no-parent"));
  });
});

test("starts a non-default model with a model argument and terminal label", async () => {
  await withWorld(async (world) => {
    const prepared = await pane(world).prepare(options(world, { model: "opus" }));
    assert.equal(prepared.ok, true, prepared.ok ? "" : prepared.message);
    if (!prepared.ok) return;

    const [terminal] = world.hc.terminals;
    assert.deepEqual(terminal.argv, [join(world.bin, "claude"), "--model", "opus"]);
    assert.equal(terminal.labels["nautilus.model"], "opus");
    const run = world.hc.hcCalls().find((args) => args[0] === "run")!;
    assert.deepEqual(run.slice(-3), [join(world.bin, "claude"), "--model", "opus"]);
  });
});

test("a delegated Copilot change starts with --allow-all-tools, its model, and the harness labels", async () => {
  await withWorld(async (world) => {
    const prepared = await pane(world).prepare(options(world, { harnessType: "copilot", model: "gpt-x" }));
    assert.equal(prepared.ok, true, prepared.ok ? "" : prepared.message);

    const [terminal] = world.hc.terminals;
    assert.deepEqual(terminal.argv, [join(world.bin, "copilot"), "--allow-all-tools", "--model", "gpt-x"]);
    assert.equal(terminal.labels["nautilus.harness"], "copilot");
    assert.equal(terminal.labels["nautilus.model"], "gpt-x");
    assert.equal(terminal.labels["nautilus.change"], "NBR-0006");
    assert.equal(terminal.labels["nautilus.role"], "implementation");
  });
});

test("a Copilot change with model default adds no --model", async () => {
  await withWorld(async (world) => {
    const prepared = await pane(world).prepare(options(world, { harnessType: "copilot", model: "default" }));
    assert.equal(prepared.ok, true, prepared.ok ? "" : prepared.message);

    const [terminal] = world.hc.terminals;
    assert.deepEqual(terminal.argv, [join(world.bin, "copilot"), "--allow-all-tools"]);
    assert.equal(terminal.labels["nautilus.model"], undefined);
  });
});

test("--allow-all-tools is for Copilot only and only when the start option asks for it", async () => {
  await withWorld(async (world) => {
    const labels = { "nautilus.change": "NBR-0006" };
    const program = join(world.bin, "copilot");
    startHcAgent(world.runner, { cwd: world.repository, agent: "copilot", labels, program });
    startHcAgent(world.runner, { cwd: world.repository, agent: "copilot", labels, program, allowAllTools: true });
    startHcAgent(world.runner, {
      cwd: world.repository,
      agent: "claude",
      labels,
      program: join(world.bin, "claude"),
      allowAllTools: true,
    });
    assert.deepEqual(
      world.hc.terminals.map((terminal) => terminal.argv),
      [[program], [program, "--allow-all-tools"], [join(world.bin, "claude")]],
    );
  });
});

test("a resume finds the Copilot terminal by its labels and starts nothing new", async () => {
  await withWorld(async (world) => {
    existingWorktree(world);
    const terminal = world.hc.addTerminal({
      argv: ["copilot", "--allow-all-tools"],
      status: "done",
      labels: { ...IMPLEMENTATION, "nautilus.harness": "copilot" },
    });
    const resumed = await pane(world).prepare(
      options(world, { resume: true, harnessType: "copilot", harnessTypeGiven: false }),
    );
    assert.equal(resumed.ok, true, resumed.ok ? "" : resumed.message);
    if (!resumed.ok) return;
    assert.equal(resumed.ready.mode, "resumed");
    assert.equal(resumed.ready.harnessType, "copilot");
    await resumed.ready.send("resume prompt");
    assert.deepEqual(terminal.sent, ["resume prompt"]);
    assert.equal(world.hc.terminals.length, 1);
  });
});

test("the harness starts by the path the harness check found, and its label keeps the harness type", async () => {
  await withWorld(async (world) => {
    const prepared = await pane(world).prepare(
      options(world, { harnessProgram: { harness: "claude", path: "/checked/bin/claude" } }),
    );
    assert.equal(prepared.ok, true, prepared.ok ? "" : prepared.message);
    const [terminal] = world.hc.terminals;
    assert.deepEqual(terminal.argv, ["/checked/bin/claude"]);
    assert.equal(terminal.labels["nautilus.harness"], "claude");
    assert.equal(
      world.runnerCalls.some(({ command }) => command === "sh"),
      false,
    );
  });
});

test("a harness that is not on the Bridge's PATH is not started", async () => {
  await withWorld(async (world) => {
    rmSync(join(world.bin, "claude"));
    const prepared = await pane(world).prepare(
      options(world, { harnessProgram: { harness: "pi", path: "/checked/bin/pi" } }),
    );
    assert.equal(prepared.ok, false);
    if (!prepared.ok) {
      assert.equal(
        prepared.message,
        "Could not start 'claude' in an hc terminal: Claude is not on this machine's PATH (command -v claude finds nothing). Install it or add it to PATH, then try again. No prompt was sent.",
      );
    }
    assert.equal(
      world.hc.hcCalls().some((args) => args[0] === "run"),
      false,
    );
  });
});

test("without a change ID, a terminal goes into the given repository space and has no change label", async () => {
  await withWorld(async (world) => {
    const started = startHcAgent(world.runner, {
      cwd: world.repository,
      agent: "claude",
      program: "/checked/bin/claude",
      labels: { "nautilus.role": "specify" },
      space: "nautilus-repo-demo",
    });
    assert.equal(started.ok, true, started.ok ? "" : started.error);
    const [terminal] = world.hc.terminals;
    assert.deepEqual(terminal.labels, {
      "nautilus.role": "specify",
      "nautilus.harness": "claude",
      "herdr.space": "nautilus-repo-demo",
    });
    assert.equal(terminal.cwd, world.repository);
    assert.equal("nautilus.change" in terminal.labels, false);
  });
});

test("with a change ID, the change's space wins over a given space", async () => {
  await withWorld(async (world) => {
    const started = startHcAgent(world.runner, {
      cwd: world.repository,
      agent: "claude",
      program: "/checked/bin/claude",
      labels: IMPLEMENTATION,
      space: "nautilus-repo-demo",
    });
    assert.equal(started.ok, true);
    assert.equal(world.hc.terminals[0].labels["herdr.space"], "nautilus-NBR-0006");
  });
});

test("without a change ID or a space, no terminal starts", async () => {
  await withWorld(async (world) => {
    const started = startHcAgent(world.runner, {
      cwd: world.repository,
      agent: "claude",
      program: "/checked/bin/claude",
      labels: {},
    });
    assert.deepEqual(started, {
      ok: false,
      error: "The hc agent pane needs the change ID or a repository space to label its terminal.",
    });
    assert.equal(world.hc.terminals.length, 0);
  });
});

test("herdr space IDs are stable and distinct for recorded and unrecorded changes", () => {
  assert.equal(herdrSpaceId("NBR-0083"), "nautilus-NBR-0083");
  assert.equal(herdrSpaceId("NBR-0083"), herdrSpaceId("NBR-0083"));
  assert.equal(herdrSpaceId("nautilus-bridge/herdr-app-spaces"), "nautilus-nautilus-bridge/herdr-app-spaces");
  assert.notEqual(herdrSpaceId("NBR-0083"), herdrSpaceId("nautilus-bridge/herdr-app-spaces"));
});

test("hc statuses map to agent statuses, and an exited program is missing", async () => {
  await withWorld(async (world) => {
    for (const status of ["idle", "working", "blocked", "done"]) {
      const terminal = world.hc.addTerminal({ argv: ["claude"], status });
      assert.equal(hcTerminal(world.hc, terminal.address).status, status);
    }
    const plain = world.hc.addTerminal({ argv: ["sh"] });
    assert.equal(hcTerminal(world.hc, plain.address).status, "unknown");
    const exited = world.hc.addTerminal({ argv: ["claude"], status: "idle", state: "finished" });
    assert.equal(hcTerminal(world.hc, exited.address).status, "missing");
    assert.deepEqual(hcTerminal(world.hc, "t99"), {
      status: "missing",
      labels: {},
      notFound: true,
      error: 'hc get failed: no terminal "t99"',
    });
  });
});

test("unparsable hc output shows a one-line excerpt in the terminal error", async () => {
  await withWorld(async (world) => {
    const terminal = world.hc.addTerminal({ argv: ["claude"], status: "idle" });
    const cases: Array<[string, string]> = [
      [`not json ${"word ".repeat(100)}`, "…"],
      ["not json\nsecond line", "not json second line"],
      ["", "(empty output)"],
    ];
    for (const [stdout, expected] of cases) {
      world.hc.failures.get = { code: 0, stdout };
      const error = hcTerminal(world.hc, terminal.address).error ?? "";
      assert.match(error, /returned invalid JSON: /);
      assert.ok(error.includes(expected), error);
      assert.ok(!error.includes("\n"));
      assert.ok(error.length < 320, error);
    }
  });
});

test("a Claude blocked on its trust question stops with the resume hint and no prompt", async () => {
  await withWorld(async (world) => {
    world.hc.newTerminal = { status: "blocked", screen: "Do you trust the files in this folder?\n\n" };
    const prepared = await pane(world).prepare(options(world));
    assert.equal(prepared.ok, false);
    if (prepared.ok) return;
    assert.equal(
      prepared.message,
      [
        "The agent in hc terminal t1 became 'blocked' before the prompt was sent. No prompt was sent. The agent's screen ends with:",
        "    Do you trust the files in this folder?",
        "The agent may be asking whether to trust the folder; answer it with hc attach t1 and resume with --resume. See guide/herdr-setup.md.",
      ].join("\n"),
    );
    assert.equal(prepared.details.agent_status, "blocked");
    assert.deepEqual(world.hc.terminals[0].sent, []);
    assert.deepEqual(
      world.hc.hcCalls().filter((args) => args[0] === "read"),
      [["read", "t1"]],
    );
  });
});

test("a Pi blocked without a model quotes its last 5 screen lines and gives no trust hint", async () => {
  await withWorld(async (world) => {
    world.hc.newTerminal = {
      status: "blocked",
      screen:
        "pi v1.6.1\nmodel: none\n\n> \nWarning: no model selected\nError: No API key found for the selected model\nUse /login\n> \n",
    };
    const prepared = await pane(world).prepare(options(world, { harnessType: "pi" }));
    assert.equal(prepared.ok, false);
    if (prepared.ok) return;
    assert.equal(
      prepared.message,
      [
        "The agent in hc terminal t1 became 'blocked' before the prompt was sent. No prompt was sent. The agent's screen ends with:",
        "    >",
        "    Warning: no model selected",
        "    Error: No API key found for the selected model",
        "    Use /login",
        "    >",
        "Pi may have no model: attach with hc attach t1, then log in to a provider with /login or configure a model, and resume with --resume. See guide/herdr-setup.md.",
      ].join("\n"),
    );
    assert.doesNotMatch(prepared.message, /trust/);
  });
});

test("an unreadable hc screen is reported in a blocked failure, with the hint", async () => {
  await withWorld(async (world) => {
    world.hc.newTerminal = { status: "blocked" };
    world.hc.failures.read = { stderr: JSON.stringify({ error: { kind: "io", message: "screen gone" } }) };
    const prepared = await pane(world).prepare(options(world, { harnessType: "pi" }));
    assert.equal(prepared.ok, false);
    if (prepared.ok) return;
    assert.match(
      prepared.message,
      /No prompt was sent\. The agent's screen could not be read: hc read failed: screen gone\. Pi may have no model: attach with hc attach t1/,
    );
  });
});

test("no ready agent within the timeout stops and names the terminal", async () => {
  await withWorld(async (world) => {
    world.hc.newTerminal = { status: undefined };
    const prepared = await pane(world).prepare(options(world, { timeoutMs: 3_000 }));
    assert.equal(prepared.ok, false);
    if (prepared.ok) return;
    assert.equal(prepared.message, "No ready agent appeared within 3 seconds. Check hc terminal t1 before continuing.");
  });
});

test("an existing worktree needs --resume, and a resume reuses its idle terminal without a new one", async () => {
  await withWorld(async (world) => {
    existingWorktree(world);
    const terminal = world.hc.addTerminal({
      argv: ["pi"],
      status: "done",
      labels: { ...IMPLEMENTATION, "nautilus.harness": "pi" },
    });

    const refused = await pane(world).prepare(options(world, { harnessTypeGiven: false }));
    assert.equal(refused.ok, false);
    if (!refused.ok)
      assert.equal(refused.message, "The existing worktree has status 'done'. Ask the owner before using --resume.");

    const mismatch = await pane(world).prepare(options(world, { resume: true }));
    assert.equal(mismatch.ok, false);
    if (!mismatch.ok)
      assert.match(
        mismatch.message,
        /The worktree's agent is 'pi'\. Resume it without --harness-type or with --harness-type pi/,
      );

    const resumed = await pane(world).prepare(
      options(world, { resume: true, harnessType: "pi", harnessTypeGiven: false }),
    );
    assert.equal(resumed.ok, true);
    if (!resumed.ok) return;
    assert.equal(resumed.ready.mode, "resumed");
    assert.equal(resumed.ready.harnessType, "pi");
    await resumed.ready.send("resume prompt");
    assert.deepEqual(terminal.sent, ["resume prompt"]);
    assert.deepEqual(terminal.labels, {
      ...IMPLEMENTATION,
      "nautilus.harness": "pi",
      [HERDR_SPACE_LABEL]: "nautilus-NBR-0006",
    });
    assert.deepEqual(
      world.hc.hcCalls().filter((args) => args[0] === "label"),
      [["label", terminal.address, "herdr.space=nautilus-NBR-0006"]],
    );
    assert.equal(world.hc.terminals.length, 1);
  });
});

test("a resume keeps any existing herdr space label without relabelling", async () => {
  await withWorld(async (world) => {
    existingWorktree(world);
    const terminal = world.hc.addTerminal({
      argv: ["claude"],
      status: "done",
      labels: { ...IMPLEMENTATION, "nautilus.harness": "claude", [HERDR_SPACE_LABEL]: "existing-space" },
    });

    const resumed = await pane(world).prepare(options(world, { resume: true }));
    assert.equal(resumed.ok, true);
    if (!resumed.ok) return;
    assert.equal(terminal.labels[HERDR_SPACE_LABEL], "existing-space");
    assert.deepEqual(
      world.hc.hcCalls().filter((args) => args[0] === "label"),
      [],
    );
  });
});

test("a label failure warns but still sends the resume prompt", async () => {
  await withWorld(async (world) => {
    existingWorktree(world);
    const terminal = world.hc.addTerminal({
      argv: ["claude"],
      status: "done",
      labels: { ...IMPLEMENTATION, "nautilus.harness": "claude" },
    });
    world.hc.failures.label = { stderr: "permission denied" };

    const resumed = await pane(world).prepare(options(world, { resume: true }));
    assert.equal(resumed.ok, true);
    if (!resumed.ok) return;
    assert.deepEqual(resumed.ready.warnings, ["could not show hc terminal t1 in herdr-app: permission denied"]);
    assert.deepEqual(await resumed.ready.send("resume prompt"), { ok: true, status: "working" });
    assert.deepEqual(terminal.sent, ["resume prompt"]);
  });
});

test("a resume starts hc in the existing checkout without Herdr", async () => {
  await withWorld(async (world) => {
    existingWorktree(world);
    world.hc.addTerminal({ argv: ["claude"], status: "idle", state: "finished", labels: IMPLEMENTATION });
    const resumed = await pane(world).prepare(options(world, { resume: true }));
    assert.equal(resumed.ok, true, resumed.ok ? "" : resumed.message);
    if (!resumed.ok) return;
    assert.equal(resumed.ready.mode, "resumed");
    assert.equal(resumed.ready.worktreePath, world.worktree);
    assert.deepEqual(world.herdrCalls(), []);
    assert.equal(world.hc.terminals.length, 2);
    assert.equal(world.hc.terminals[1].cwd, world.worktree);
  });
});

test("a resume reuses the idle terminal and does not call Herdr", async () => {
  await withWorld(async (world) => {
    existingWorktree(world);
    const terminal = world.hc.addTerminal({
      argv: ["claude"],
      status: "idle",
      labels: { ...IMPLEMENTATION, "nautilus.harness": "claude", [HERDR_SPACE_LABEL]: "nautilus-NBR-0006" },
    });
    const resumed = await pane(world).prepare(options(world, { resume: true }));
    assert.equal(resumed.ok, true, resumed.ok ? "" : resumed.message);
    if (!resumed.ok) return;
    assert.equal(resumed.ready.mode, "resumed");
    assert.deepEqual(world.herdrCalls(), []);
    assert.deepEqual(await resumed.ready.send("resume prompt"), { ok: true, status: "working" });
    assert.deepEqual(terminal.sent, ["resume prompt"]);
  });
});

test("a working agent in the worktree's terminal is left alone", async () => {
  await withWorld(async (world) => {
    existingWorktree(world);
    world.hc.addTerminal({ argv: ["claude"], status: "working", labels: IMPLEMENTATION });
    const prepared = await pane(world).prepare(options(world, { resume: true }));
    assert.equal(prepared.ok, false);
    if (!prepared.ok)
      assert.equal(prepared.message, "The existing worktree has an agent with status 'working'. No prompt was sent.");
  });
});

// The T01 spike on 2026-11-25 saw Pi 1.6.1 report `status.state: idle` to hc;
// the change owner decided to wire Pi like Claude.
test("Pi is started in an hc terminal like Claude, and its reported status leads to the prompt", async () => {
  await withWorld(async (world) => {
    world.hc.newTerminal = { status: undefined, changes: [{ at: 1_000, status: "idle" }] };
    const prepared = await pane(world).prepare(options(world, { harnessType: "pi" }));
    assert.equal(prepared.ok, true, prepared.ok ? "" : prepared.message);
    if (!prepared.ok) return;
    assert.equal(prepared.ready.harnessType, "pi");
    const [terminal] = world.hc.terminals;
    assert.deepEqual(terminal.argv, [join(world.bin, "pi")]);
    assert.equal(terminal.labels["nautilus.harness"], "pi");
    assert.deepEqual(await prepared.ready.send("the prompt"), { ok: true, status: "working" });
    assert.deepEqual(terminal.sent, ["the prompt"]);
  });
});

test("hcVersionProblem accepts hc 0.1.22 and later 0.1 releases, and names an unsupported or silent hc", async () => {
  const { hcVersionProblem } = await import("../../../src/stations/helm/hc-agent-pane.ts");
  const hc = new InMemoryHc(() => 0);
  for (const version of ["0.1.22", "0.1.30"]) {
    hc.version = version;
    assert.equal(hcVersionProblem(hc), undefined);
  }
  for (const version of ["0.1.21", "0.2.0", "1.0.0"]) {
    hc.version = version;
    assert.match(
      hcVersionProblem(hc)!,
      new RegExp(`^hc ${version.replaceAll(".", "\\.")} is not supported; the Bridge needs hc \\^0\\.1\\.22\\.`),
    );
  }
  hc.failures["--version"] = { stderr: "hc: command not found", code: 127 };
  assert.equal(hcVersionProblem(hc), "hc does not answer: hc: command not found");
});

// The repository space (ADR 0032): a live terminal with a herdr space in the
// main checkout, or one kept Bridge shell started there.
function withCheckout(body: (checkout: string, root: string) => void): void {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "bridge-hc-space-")));
  const checkout = join(root, "demo");
  mkdirSync(checkout);
  try {
    body(checkout, root);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

function repositoryShells(hc: InMemoryHc): HcTerminal[] {
  return hc.terminals.filter(
    (terminal) => terminal.labels["nautilus.role"] === "repository" && terminal.state === "live",
  );
}

test("ensureRepositorySpace starts one kept background shell with both labels in an empty hc", () => {
  withCheckout((checkout) => {
    const hc = new InMemoryHc(() => 0);
    assert.deepEqual(ensureRepositorySpace(hc, "nautilus-bridge", checkout, "bash"), {
      ok: true,
      space: "nautilus-repo-nautilus-bridge",
      started: true,
    });
    const shells = repositoryShells(hc);
    assert.equal(shells.length, 1);
    assert.deepEqual(shells[0].labels, {
      "herdr.space": "nautilus-repo-nautilus-bridge",
      "nautilus.role": "repository",
    });
    assert.equal(shells[0].cwd, checkout);
    assert.deepEqual(shells[0].argv, ["bash"]);
    assert.equal(shells[0].keep, true);
    assert.equal(shells[0].background, true);
    assert.equal(shells[0].parent, null);
  });
});

test("ensureRepositorySpace reuses a live labelled terminal at the main checkout, also through a trailing slash or a symlink", () => {
  withCheckout((checkout, root) => {
    const link = join(root, "link");
    symlinkSync(checkout, link);
    for (const [listed, asked] of [
      [checkout, checkout],
      [`${checkout}/`, checkout],
      [checkout, `${checkout}/`],
      [link, checkout],
      [checkout, link],
    ]) {
      const hc = new InMemoryHc(() => 0);
      hc.addTerminal({ cwd: listed, labels: { "herdr.space": "sp-owner" } });
      assert.deepEqual(
        ensureRepositorySpace(hc, "demo", asked),
        { ok: true, space: "sp-owner", started: false },
        `${listed} ~ ${asked}`,
      );
      assert.equal(
        hc.hcCalls().some((args) => args[0] === "run"),
        false,
      );
    }
  });
});

test("ensureRepositorySpace ignores finished, unlabelled, and other-folder terminals", () => {
  withCheckout((checkout, root) => {
    const hc = new InMemoryHc(() => 0);
    hc.addTerminal({ cwd: checkout, labels: { "herdr.space": "sp-old" }, state: "finished" });
    hc.addTerminal({ cwd: checkout, labels: {} });
    hc.addTerminal({ cwd: join(root, "other"), labels: { "herdr.space": "sp-other" } });
    const result = ensureRepositorySpace(hc, "demo", checkout);
    assert.deepEqual(result, { ok: true, space: "nautilus-repo-demo", started: true });
    assert.equal(repositoryShells(hc).length, 1);
  });
});

test("two calls in a row leave one repository shell", () => {
  withCheckout((checkout) => {
    const hc = new InMemoryHc(() => 0);
    assert.equal((ensureRepositorySpace(hc, "demo", checkout) as { started: boolean }).started, true);
    assert.deepEqual(ensureRepositorySpace(hc, "demo", checkout), {
      ok: true,
      space: "nautilus-repo-demo",
      started: false,
    });
    assert.equal(repositoryShells(hc).length, 1);
  });
});

test("a failing hc ls or hc run returns the error instead of throwing", () => {
  withCheckout((checkout) => {
    const listing = new InMemoryHc(() => 0);
    listing.failures.ls = { stderr: JSON.stringify({ error: { kind: "server", message: "no server" } }) };
    assert.deepEqual(ensureRepositorySpace(listing, "demo", checkout), { ok: false, error: "hc ls failed: no server" });

    const running = new InMemoryHc(() => 0);
    running.failures.run = { stderr: "cannot start" };
    const result = ensureRepositorySpace(running, "demo", checkout);
    assert.equal(result.ok, false);
    assert.match((result as { error: string }).error, /cannot start/);
    assert.equal(repositoryShells(running).length, 0);
  });
});
