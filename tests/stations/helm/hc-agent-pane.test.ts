import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import type { PrepareOptions, Runtime } from "../../../src/stations/helm/agent-pane.ts";
import { createGitWorktree, herdrStylePath } from "../../../src/stations/helm/git-worktree.ts";
import { createHcAgentPane, ensureRepositorySpace, hcTerminal, HERDR_SPACE_LABEL, herdrSpaceId } from "../../../src/stations/helm/hc-agent-pane.ts";
import type { Runner } from "../../../src/shared/types.ts";
import { InMemoryHc, type HcTerminal } from "./in-memory-hc.ts";
import { InMemoryHerdr } from "./in-memory-herdr.ts";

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

type World = {
  hc: InMemoryHc;
  herdr: InMemoryHerdr;
  runner: Runner;
  runnerCalls: Array<{ command: string; args: string[] }>;
  runtime: Runtime;
  repository: string;
  home: string;
  worktree: string;
  repositoryWorkspaceId: string;
  tick(ms: number): void;
};

function withWorld(body: (world: World) => Promise<void>): Promise<void> {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "bridge-hc-pane-")));
  const repository = join(root, "demo");
  spawnSync("git", ["init", "-q", "-b", "main", repository]);
  spawnSync("git", ["-C", repository, "-c", "user.name=T", "-c", "user.email=t@example.com", "commit", "-q", "--allow-empty", "-m", "init"]);
  let time = 0;
  const runtime: Runtime = { now: () => time, sleep: async (milliseconds) => { time += milliseconds; } };
  const home = join(root, "home");
  const repositoryWorkspaceId = "repo-parent";
  const herdr = new InMemoryHerdr(() => time);
  herdr.addRepositoryWorkspace(repositoryWorkspaceId, repository);
  const hc = new InMemoryHc(() => time, gitRunner);
  const runnerCalls: Array<{ command: string; args: string[] }> = [];
  const runner: Runner = {
    run(command, args) {
      runnerCalls.push({ command, args });
      if (command === "hc") return hc.run(command, args);
      if (command === "herdr") {
        const result = herdr.run(command, args);
        if (result.code === 0 && args[0] === "worktree" && args[1] === "create") {
          const branch = args[args.indexOf("--branch") + 1];
          const base = args[args.indexOf("--base") + 1];
          try {
            createGitWorktree(gitRunner, repository, branch, base, home);
          } catch (error) {
            return { code: 1, stdout: "", stderr: error instanceof Error ? error.message : String(error) };
          }
        }
        return result;
      }
      return gitRunner.run(command, args);
    },
  };
  return body({
    hc, herdr, runner, runnerCalls, runtime, repository, home, repositoryWorkspaceId,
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
    repositoryWorkspaceId: world.repositoryWorkspaceId,
    ...overrides,
  };
}

function pane(world: World) {
  return createHcAgentPane({ runner: world.runner, runtime: world.runtime, homeDirectory: world.home });
}

function existingWorktree(world: World): void {
  createGitWorktree(gitRunner, world.repository, BRANCH, "main", world.home);
  const worktree = world.herdr.addWorktree(BRANCH, world.worktree);
  worktree.linked = true;
  worktree.repoRoot = world.repository;
}

test("existingWorktree returns nothing when the branch is absent", async () => {
  await withWorld(async (world) => {
    const result = await pane(world).existingWorktree(world.repository, BRANCH);
    assert.deepEqual(result, { ok: true });
    assert.deepEqual(world.runnerCalls.map(({ command, args }) => [command, ...args]), [[
      "git", "-C", world.repository, "worktree", "list", "--porcelain",
    ]]);
    assert.equal(world.hc.hcCalls().length, 0);
    assert.equal(world.herdr.herdrCalls().length, 0);
  });
});

test("existingWorktree returns the path for one matching branch", async () => {
  await withWorld(async (world) => {
    existingWorktree(world);
    const result = await pane(world).existingWorktree(world.repository, BRANCH);
    assert.deepEqual(result, { ok: true, path: world.worktree });
    assert.equal(world.hc.hcCalls().length, 0);
    assert.equal(world.herdr.herdrCalls().length, 0);
  });
});

test("existingWorktree fails when more than one worktree has the branch", async () => {
  await withWorld(async (world) => {
    const runner: Runner = {
      run(command, args) {
        if (command === "git" && args.includes("--porcelain")) {
          return {
            code: 0,
            stdout: `worktree ${world.repository}\nbranch refs/heads/main\n\n` +
              `worktree /first\nbranch refs/heads/${BRANCH}\n\n` +
              `worktree /second\nbranch refs/heads/${BRANCH}\n`,
            stderr: "",
          };
        }
        return world.runner.run(command, args);
      },
    };
    const result = await createHcAgentPane({ runner, runtime: world.runtime }).existingWorktree(world.repository, BRANCH);
    assert.deepEqual(result, {
      ok: false,
      message: `More than one Git worktree uses branch ${BRANCH}.`,
      details: {},
    });
    assert.equal(world.hc.hcCalls().length, 0);
    assert.equal(world.herdr.herdrCalls().length, 0);
  });
});

test("a new delegation creates its Herdr worktree under the repository workspace", async () => {
  await withWorld(async (world) => {
    world.hc.newTerminal = { status: undefined, changes: [{ at: 2_000, status: "idle" }] };
    const prepared = await pane(world).prepare(options(world));
    assert.equal(prepared.ok, true, prepared.ok ? "" : prepared.message);
    if (!prepared.ok) return;
    assert.equal(prepared.ready.mode, "delegated");
    assert.equal(prepared.ready.worktreePath, world.worktree);
    assert.equal(existsSync(world.worktree), true);
    assert.deepEqual(world.herdr.herdrCalls(), [[
      "worktree", "create", "--workspace", world.repositoryWorkspaceId,
      "--branch", BRANCH, "--base", "main", "--path", world.worktree, "--no-focus",
    ]]);
    const [createdWorktree] = world.herdr.worktrees;
    assert.equal(createdWorktree.parentWorkspaceId, world.repositoryWorkspaceId);
    const createIndex = world.runnerCalls.findIndex(({ command, args }) => command === "herdr" && args[0] === "worktree" && args[1] === "create");
    const startIndex = world.runnerCalls.findIndex(({ command, args }) => command === "hc" && args[0] === "run");
    assert.ok(createIndex >= 0 && startIndex > createIndex);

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

test("a new delegation without a repository workspace uses the matching Git worktree path", async () => {
  await withWorld(async (world) => {
    world.hc.newTerminal = { status: undefined, changes: [{ at: 2_000, status: "idle" }] };
    const prepared = await pane(world).prepare(options(world, { repositoryWorkspaceId: undefined }));
    assert.equal(prepared.ok, true, prepared.ok ? "" : prepared.message);
    if (!prepared.ok) return;
    assert.equal(prepared.ready.worktreePath, world.worktree);
    assert.equal(existsSync(world.worktree), true);
    assert.deepEqual(world.herdr.herdrCalls(), []);
    assert.deepEqual(world.hc.terminals[0].argv, ["claude"]);
    assert.equal(world.hc.terminals[0].cwd, world.worktree);
    assert.deepEqual(await prepared.ready.send("the prompt"), { ok: true, status: "working" });
    assert.deepEqual(world.hc.terminals[0].sent, ["the prompt"]);
  });
});

test("worktrees for different branches share the repository workspace", async () => {
  await withWorld(async (world) => {
    const first = await pane(world).prepare(options(world));
    assert.equal(first.ok, true, first.ok ? "" : first.message);
    const second = await pane(world).prepare(options(world, {
      branch: "feat/NBR-0007-sample",
      changeId: "NBR-0007",
      herdrName: "nbr-0007",
    }));
    assert.equal(second.ok, true, second.ok ? "" : second.message);
    assert.deepEqual(world.herdr.worktrees.map(({ branch, parentWorkspaceId }) => ({ branch, parentWorkspaceId })), [
      { branch: BRANCH, parentWorkspaceId: world.repositoryWorkspaceId },
      { branch: "feat/NBR-0007-sample", parentWorkspaceId: world.repositoryWorkspaceId },
    ]);
    assert.equal(world.herdr.repositoryWorkspaces.length, 1);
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
    existingWorktree(world);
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
    existingWorktree(world);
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
    existingWorktree(world);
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

test("a resume groups an ungrouped checkout under the repository workspace before starting hc", async () => {
  await withWorld(async (world) => {
    createGitWorktree(gitRunner, world.repository, BRANCH, "main", world.home);
    world.herdr.addWorktree(BRANCH, world.worktree);
    world.hc.addTerminal({ argv: ["claude"], status: "idle", state: "finished", labels: IMPLEMENTATION });
    const resumed = await pane(world).prepare(options(world, { resume: true }));
    assert.equal(resumed.ok, true);
    if (!resumed.ok) return;
    assert.equal(resumed.ready.mode, "resumed");
    assert.deepEqual(world.herdr.herdrCalls(), [[
      "worktree", "open", "--workspace", world.repositoryWorkspaceId,
      "--path", world.worktree, "--no-focus",
    ]]);
    const openIndex = world.runnerCalls.findIndex(({ command, args }) => command === "herdr" && args[0] === "worktree" && args[1] === "open");
    const startIndex = world.runnerCalls.findIndex(({ command, args }) => command === "hc" && args[0] === "run");
    assert.ok(openIndex >= 0 && startIndex > openIndex);
    assert.equal(world.hc.terminals.length, 2);
    assert.equal(world.hc.terminals[1].cwd, world.worktree);
  });
});

test("a resume without a repository workspace does not call Herdr", async () => {
  await withWorld(async (world) => {
    existingWorktree(world);
    const terminal = world.hc.addTerminal({ argv: ["claude"], status: "idle", labels: { ...IMPLEMENTATION, "nautilus.harness": "claude", [HERDR_SPACE_LABEL]: "nautilus-NBR-0006" } });
    const resumed = await pane(world).prepare(options(world, { resume: true, repositoryWorkspaceId: undefined }));
    assert.equal(resumed.ok, true, resumed.ok ? "" : resumed.message);
    if (!resumed.ok) return;
    assert.equal(resumed.ready.mode, "resumed");
    assert.deepEqual(world.herdr.herdrCalls(), []);
    assert.deepEqual(await resumed.ready.send("resume prompt"), { ok: true, status: "working" });
    assert.deepEqual(terminal.sent, ["resume prompt"]);
  });
});

test("a failed Herdr open prevents an hc start or prompt", async () => {
  await withWorld(async (world) => {
    existingWorktree(world);
    world.herdr.failures["worktree open"] = { stderr: "cannot open checkout" };
    const resumed = await pane(world).prepare(options(world, { resume: true }));
    assert.equal(resumed.ok, false);
    if (resumed.ok) return;
    assert.match(resumed.message, /Could not open the existing worktree under the repository workspace/);
    assert.equal(world.hc.hcCalls().some((args) => args[0] === "run" || args[0] === "send"), false);
    assert.equal(world.hc.terminals.length, 0);
  });
});

test("a working agent in the worktree's terminal is left alone", async () => {
  await withWorld(async (world) => {
    existingWorktree(world);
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
  return hc.terminals.filter((terminal) => terminal.labels["nautilus.role"] === "repository" && terminal.state === "live");
}

test("ensureRepositorySpace starts one kept background shell with both labels in an empty hc", () => {
  withCheckout((checkout) => {
    const hc = new InMemoryHc(() => 0);
    assert.deepEqual(ensureRepositorySpace(hc, "nautilus-bridge", checkout, "bash"), {
      ok: true, space: "nautilus-repo-nautilus-bridge", started: true,
    });
    const shells = repositoryShells(hc);
    assert.equal(shells.length, 1);
    assert.deepEqual(shells[0].labels, { "herdr.space": "nautilus-repo-nautilus-bridge", "nautilus.role": "repository" });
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
    for (const [listed, asked] of [[checkout, checkout], [`${checkout}/`, checkout], [checkout, `${checkout}/`], [link, checkout], [checkout, link]]) {
      const hc = new InMemoryHc(() => 0);
      hc.addTerminal({ cwd: listed, labels: { "herdr.space": "sp-owner" } });
      assert.deepEqual(ensureRepositorySpace(hc, "demo", asked), { ok: true, space: "sp-owner", started: false }, `${listed} ~ ${asked}`);
      assert.equal(hc.hcCalls().some((args) => args[0] === "run"), false);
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
    assert.deepEqual(ensureRepositorySpace(hc, "demo", checkout), { ok: true, space: "nautilus-repo-demo", started: false });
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
