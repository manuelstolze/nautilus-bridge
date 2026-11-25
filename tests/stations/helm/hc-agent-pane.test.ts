import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import type { PrepareOptions, Runtime } from "../../../src/stations/helm/agent-pane.ts";
import { createGitWorktree } from "../../../src/stations/helm/git-worktree.ts";
import { createHcAgentPane, hcTerminal, HERDR_SPACE_LABEL, herdrSpaceId } from "../../../src/stations/helm/hc-agent-pane.ts";
import type { Runner } from "../../../src/shared/types.ts";
import { InMemoryHc } from "./in-memory-hc.ts";

const BRANCH = "feat/NBR-0006-sample";
const IMPLEMENTATION = { "nautilus.change": "NBR-0006", "nautilus.role": "implementation" };

// Git runs for real; hc is the in-memory one; every other command, such as
// herdr, is recorded and fails.
const gitRunner: Runner = {
  run(command, args) {
    if (command !== "git") return { code: 2, stdout: "", stderr: `unexpected command: ${command}` };
    const result = spawnSync(command, args, { encoding: "utf8" });
    return { code: result.status ?? 1, stdout: result.stdout ?? "", stderr: result.stderr ?? "" };
  },
};

type World = { hc: InMemoryHc; runtime: Runtime; repository: string; home: string; worktree: string; tick(ms: number): void };

function withWorld(body: (world: World) => Promise<void>): Promise<void> {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "bridge-hc-pane-")));
  const repository = join(root, "demo");
  spawnSync("git", ["init", "-q", "-b", "main", repository]);
  spawnSync("git", ["-C", repository, "-c", "user.name=T", "-c", "user.email=t@example.com", "commit", "-q", "--allow-empty", "-m", "init"]);
  let time = 0;
  const runtime: Runtime = { now: () => time, sleep: async (milliseconds) => { time += milliseconds; } };
  const hc = new InMemoryHc(() => time, gitRunner);
  const home = join(root, "home");
  return body({
    hc, runtime, repository, home,
    worktree: join(home, ".herdr", "worktrees", "demo", "feat-nbr-0006-sample"),
    tick: (milliseconds) => { time += milliseconds; },
  }).finally(() => rmSync(root, { recursive: true, force: true }));
}

function options(world: World, overrides: Partial<PrepareOptions> = {}): PrepareOptions {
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
  return createHcAgentPane({ runner: world.hc, runtime: world.runtime, homeDirectory: world.home });
}

test("a new delegation creates the Git worktree, starts one labelled terminal, and sends the prompt once", async () => {
  await withWorld(async (world) => {
    world.hc.newTerminal = { status: undefined, changes: [{ at: 2_000, status: "idle" }] };
    const prepared = await pane(world).prepare(options(world));
    assert.equal(prepared.ok, true, prepared.ok ? "" : prepared.message);
    if (!prepared.ok) return;
    assert.equal(prepared.ready.mode, "delegated");
    assert.equal(prepared.ready.worktreePath, world.worktree);
    assert.equal(existsSync(world.worktree), true);

    assert.equal(world.hc.terminals.length, 1);
    const [terminal] = world.hc.terminals;
    assert.deepEqual(terminal.argv, ["claude"]);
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
    assert.equal(world.hc.calls.some((call) => call.command === "herdr"), false);
    assert.equal(world.hc.calls.some((call) => call.command === "herdr-app"), false);
    const run = world.hc.hcCalls().find((args) => args[0] === "run")!;
    assert.ok(run.includes("--bg") && run.includes("--no-parent"));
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
      status: "missing", labels: {}, notFound: true, error: 'hc get failed: no terminal "t99"',
    });
  });
});

test("a Claude blocked on its trust question stops with the resume hint and no prompt", async () => {
  await withWorld(async (world) => {
    world.hc.newTerminal = { status: "blocked" };
    const prepared = await pane(world).prepare(options(world));
    assert.equal(prepared.ok, false);
    if (prepared.ok) return;
    assert.match(prepared.message, /became 'blocked' before the prompt was sent\. No prompt was sent\./);
    assert.match(prepared.message, /trust the folder; answer it with hc attach t1 and resume with --resume/);
    assert.equal(prepared.details.agent_status, "blocked");
    assert.deepEqual(world.hc.terminals[0].sent, []);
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
    createGitWorktree(gitRunner, world.repository, BRANCH, "main", world.home);
    const terminal = world.hc.addTerminal({ argv: ["pi"], status: "done", labels: { ...IMPLEMENTATION, "nautilus.harness": "pi" } });

    const refused = await pane(world).prepare(options(world, { harnessTypeGiven: false }));
    assert.equal(refused.ok, false);
    if (!refused.ok) assert.equal(refused.message, "The existing worktree has status 'done'. Ask the owner before using --resume.");

    const mismatch = await pane(world).prepare(options(world, { resume: true }));
    assert.equal(mismatch.ok, false);
    if (!mismatch.ok) assert.match(mismatch.message, /The worktree's agent is 'pi'\. Resume it without --harness-type or with --harness-type pi/);

    const resumed = await pane(world).prepare(options(world, { resume: true, harnessType: "pi", harnessTypeGiven: false }));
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
    assert.deepEqual(world.hc.hcCalls().filter((args) => args[0] === "label"), [
      ["label", terminal.address, "herdr.space=nautilus-NBR-0006"],
    ]);
    assert.equal(world.hc.terminals.length, 1);
  });
});

test("a resume keeps any existing herdr space label without relabelling", async () => {
  await withWorld(async (world) => {
    createGitWorktree(gitRunner, world.repository, BRANCH, "main", world.home);
    const terminal = world.hc.addTerminal({
      argv: ["claude"], status: "done",
      labels: { ...IMPLEMENTATION, "nautilus.harness": "claude", [HERDR_SPACE_LABEL]: "existing-space" },
    });

    const resumed = await pane(world).prepare(options(world, { resume: true }));
    assert.equal(resumed.ok, true);
    if (!resumed.ok) return;
    assert.equal(terminal.labels[HERDR_SPACE_LABEL], "existing-space");
    assert.deepEqual(world.hc.hcCalls().filter((args) => args[0] === "label"), []);
  });
});

test("a label failure warns but still sends the resume prompt", async () => {
  await withWorld(async (world) => {
    createGitWorktree(gitRunner, world.repository, BRANCH, "main", world.home);
    const terminal = world.hc.addTerminal({
      argv: ["claude"], status: "done",
      labels: { ...IMPLEMENTATION, "nautilus.harness": "claude" },
    });
    world.hc.failures.label = { stderr: "permission denied" };

    const resumed = await pane(world).prepare(options(world, { resume: true }));
    assert.equal(resumed.ok, true);
    if (!resumed.ok) return;
    assert.deepEqual(resumed.ready.warnings, [
      "could not show hc terminal t1 in herdr-app: permission denied",
    ]);
    assert.deepEqual(await resumed.ready.send("resume prompt"), { ok: true, status: "working" });
    assert.deepEqual(terminal.sent, ["resume prompt"]);
  });
});

test("a resume of a worktree whose terminal is gone starts a new terminal in it", async () => {
  await withWorld(async (world) => {
    createGitWorktree(gitRunner, world.repository, BRANCH, "main", world.home);
    world.hc.addTerminal({ argv: ["claude"], status: "idle", state: "finished", labels: IMPLEMENTATION });
    const resumed = await pane(world).prepare(options(world, { resume: true }));
    assert.equal(resumed.ok, true);
    if (!resumed.ok) return;
    assert.equal(resumed.ready.mode, "resumed");
    assert.equal(world.hc.terminals.length, 2);
    assert.equal(world.hc.terminals[1].cwd, world.worktree);
  });
});

test("a working agent in the worktree's terminal is left alone", async () => {
  await withWorld(async (world) => {
    createGitWorktree(gitRunner, world.repository, BRANCH, "main", world.home);
    world.hc.addTerminal({ argv: ["claude"], status: "working", labels: IMPLEMENTATION });
    const prepared = await pane(world).prepare(options(world, { resume: true }));
    assert.equal(prepared.ok, false);
    if (!prepared.ok) assert.equal(prepared.message, "The existing worktree has an agent with status 'working'. No prompt was sent.");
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
    assert.deepEqual(terminal.argv, ["pi"]);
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
    assert.match(hcVersionProblem(hc)!, new RegExp(`^hc ${version.replaceAll(".", "\\.")} is not supported; the Bridge needs hc \\^0\\.1\\.22\\.`));
  }
  hc.failures["--version"] = { stderr: "hc: command not found", code: 127 };
  assert.equal(hcVersionProblem(hc), "hc does not answer: hc: command not found");
});
