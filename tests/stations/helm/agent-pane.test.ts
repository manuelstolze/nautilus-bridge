import assert from "node:assert/strict";
import test from "node:test";
import {
  createAgentPane,
  createReviewTabs,
  type PaneFailure,
  type PrepareOptions,
  type ReadyPane,
  type ReviewTab,
  type ReviewTabOptions,
  type Runtime,
} from "../../../src/stations/helm/agent-pane.ts";
import { InMemoryHerdr, PICKER_OUTPUT, lineLimitRefusal, type HerdrPane, type NewPane } from "./in-memory-herdr.ts";
import type { Runner } from "../../../src/shared/types.ts";

const REPOSITORY = "/repositories/demo";
const BRANCH = "feat/NBR-0006-sample";
const WORKTREE = "/worktrees/feat-NBR-0006-sample";
// A one-line prompt longer than Herdr's line limit, as a rendered prompt is.
const PROMPT = `Implement the approved change. ${"x".repeat(1_100)}`;
const CLAUDE_HINT =
  "The agent may be asking whether to trust the folder; answer it in the pane and resume with --resume. See guide/herdr-setup.md.";
const PI_HINT =
  "Pi may have no model: in the pane, log in to a provider with /login or configure a model, and resume with --resume. See guide/herdr-setup.md.";
// Pi's screen without a model login, with more than 5 non-blank lines.
const PI_SCREEN =
  "pi v1.6.1\n\nmodel: none\n> \nWarning: no model selected\nError: No API key found for the selected model\nUse /login to log in to a provider\n> \n\n";
const PI_SCREEN_TAIL = [
  "    > ",
  "    Warning: no model selected",
  "    Error: No API key found for the selected model",
  "    Use /login to log in to a provider",
  "    > ",
]
  .map((line) => line.trimEnd())
  .join("\n");

type Setup = { herdr: InMemoryHerdr; runtime: Runtime };

function setup(newPane: NewPane = {}): Setup {
  let time = 0;
  const runtime: Runtime = {
    now: () => time,
    sleep: async (milliseconds) => {
      time += milliseconds;
    },
  };
  const herdr = new InMemoryHerdr(runtime.now, () => WORKTREE);
  herdr.newPane = { id: "pane-new", workspaceId: "workspace-new", content: "agent", agent: "pi", ...newPane };
  return { herdr, runtime };
}

function options(overrides: Partial<PrepareOptions> = {}): PrepareOptions {
  return {
    repositoryPath: REPOSITORY,
    branch: BRANCH,
    base: "main",
    harnessType: "pi",
    harnessTypeGiven: false,
    resume: false,
    timeoutMs: 1_000,
    herdrName: "nbr-0006",
    ...overrides,
  };
}

// An existing worktree with a pane, or without one for "missing".
function seedExisting(herdr: InMemoryHerdr, status: string, pane: NewPane = {}): HerdrPane | undefined {
  const worktree = herdr.addWorktree(BRANCH, WORKTREE, "workspace-old");
  if (status === "missing") return undefined;
  return herdr.addPane(worktree, { id: "pane-old", agent: "pi", status, ...pane });
}

async function prepared({ herdr, runtime }: Setup, overrides: Partial<PrepareOptions> = {}): Promise<ReadyPane> {
  const result = await createAgentPane({ runner: herdr, runtime }).prepare(options(overrides));
  assert.equal(result.ok, true, result.ok ? "" : result.message);
  return (result as { ready: ReadyPane }).ready;
}

async function refused({ herdr, runtime }: Setup, overrides: Partial<PrepareOptions> = {}): Promise<PaneFailure> {
  const result = await createAgentPane({ runner: herdr, runtime }).prepare(options(overrides));
  assert.equal(result.ok, false);
  return result as PaneFailure;
}

async function sendRefused(ready: ReadyPane, prompt = PROMPT): Promise<PaneFailure> {
  const result = await ready.send(prompt);
  assert.equal(result.ok, false);
  return result as PaneFailure;
}

function calls(herdr: InMemoryHerdr, group: string, action: string): number {
  return herdr.herdrCalls().filter((args) => args[0] === group && args[1] === action).length;
}

function sentLines(herdr: InMemoryHerdr): string[] {
  return herdr.panes.flatMap((pane) => pane.sent);
}

// Call sequences, recorded from FakeRunner before the move.

test("a new delegation makes the same Herdr calls as before the move", async () => {
  const world = setup();
  const ready = await prepared(world);
  assert.deepEqual(await ready.send(PROMPT), { ok: true, status: "working", workspace: "workspace-new" });
  assert.deepEqual(world.herdr.herdrCalls(), [
    ["worktree", "list", "--cwd", REPOSITORY],
    ["worktree", "create", "--cwd", REPOSITORY, "--branch", BRANCH, "--base", "main", "--no-focus"],
    ["pane", "get", "pane-new"],
    ["pane", "get", "pane-new"],
    ["pane", "process-info", "--pane", "pane-new"],
    ["pane", "run", "pane-new", PROMPT],
    ["pane", "get", "pane-new"],
  ]);
});

test("creates a worktree from a resolved origin base", async () => {
  const world = setup();
  await prepared(world, { base: "origin/main" });
  assert.deepEqual(world.herdr.herdrCalls()[1], [
    "worktree",
    "create",
    "--cwd",
    REPOSITORY,
    "--branch",
    BRANCH,
    "--base",
    "origin/main",
    "--no-focus",
  ]);
});

test("a resume makes the same Herdr calls as before the move", async () => {
  const world = setup();
  seedExisting(world.herdr, "idle");
  const ready = await prepared(world, { resume: true });
  assert.deepEqual(await ready.send(PROMPT), { ok: true, status: "working", workspace: "workspace-old" });
  assert.deepEqual(world.herdr.herdrCalls(), [
    ["worktree", "list", "--cwd", REPOSITORY],
    ["pane", "list"],
    ["pane", "get", "pane-old"],
    ["pane", "process-info", "--pane", "pane-old"],
    ["pane", "run", "pane-old", PROMPT],
    ["pane", "get", "pane-old"],
  ]);
});

// Worktrees

test("existingWorktree returns nothing when the branch is absent", async () => {
  const world = setup();
  const result = await createAgentPane({ runner: world.herdr, runtime: world.runtime }).existingWorktree(
    REPOSITORY,
    BRANCH,
  );
  assert.deepEqual(result, { ok: true });
  assert.deepEqual(world.herdr.herdrCalls(), [["worktree", "list", "--cwd", REPOSITORY]]);
  assert.equal(calls(world.herdr, "worktree", "create"), 0);
  assert.equal(sentLines(world.herdr).length, 0);
});

test("existingWorktree returns the path for one matching branch", async () => {
  const world = setup();
  seedExisting(world.herdr, "missing");
  const result = await createAgentPane({ runner: world.herdr, runtime: world.runtime }).existingWorktree(
    REPOSITORY,
    BRANCH,
  );
  assert.deepEqual(result, { ok: true, path: WORKTREE });
  assert.equal(calls(world.herdr, "worktree", "create"), 0);
  assert.equal(sentLines(world.herdr).length, 0);
});

test("existingWorktree fails when more than one worktree has the branch", async () => {
  const world = setup();
  world.herdr.addWorktree(BRANCH, WORKTREE);
  world.herdr.addWorktree(BRANCH, "/worktrees/other");
  const result = await createAgentPane({ runner: world.herdr, runtime: world.runtime }).existingWorktree(
    REPOSITORY,
    BRANCH,
  );
  assert.deepEqual(result, {
    ok: false,
    message: `More than one Herdr worktree uses branch ${BRANCH}.`,
    details: {},
  });
  assert.equal(calls(world.herdr, "worktree", "create"), 0);
  assert.equal(sentLines(world.herdr).length, 0);
});

test("existingHarness reads the existing pane's agent, and nothing without one", async () => {
  const world = setup();
  const pane = createAgentPane({ runner: world.herdr, runtime: world.runtime });
  assert.equal(await pane.existingHarness(REPOSITORY, BRANCH), undefined);
  seedExisting(world.herdr, "idle", { agent: "claude" });
  assert.equal(await pane.existingHarness(REPOSITORY, BRANCH), "claude");
  world.herdr.failures["pane list"] = { stderr: "boom" };
  assert.equal(await pane.existingHarness(REPOSITORY, BRANCH), undefined);
  assert.equal(sentLines(world.herdr).length, 0);
});

test("creates a worktree and reports a ready pane for a new delegation", async () => {
  const world = setup();
  const ready = await prepared(world);
  assert.equal(ready.mode, "delegated");
  assert.equal(ready.harnessType, "pi");
  assert.equal(ready.worktreePath, WORKTREE);
  assert.equal(ready.workspace, "workspace-new");
  assert.equal(ready.status, "idle");
  assert.equal(sentLines(world.herdr).length, 0);
  await ready.send(PROMPT);
  assert.deepEqual(sentLines(world.herdr), [PROMPT]);
});

test("stops when worktree listing fails", async () => {
  const world = setup();
  world.herdr.failures["worktree list"] = { stdout: "list failed" };
  assert.deepEqual(await refused(world), {
    ok: false,
    message: "herdr worktree list failed: list failed",
    details: {},
  });
});

test("stops when multiple worktrees use the requested branch", async () => {
  const world = setup();
  world.herdr.addWorktree(BRANCH, WORKTREE);
  world.herdr.addWorktree(BRANCH, "/worktrees/other");
  const failure = await refused(world);
  assert.equal(failure.message, `More than one Herdr worktree uses branch ${BRANCH}.`);
  assert.deepEqual(failure.details, {});
});

test("stops when Herdr cannot create the worktree", async () => {
  const world = setup();
  world.herdr.failures["worktree create"] = { stderr: "cannot create the worktree" };
  assert.deepEqual(await refused(world), {
    ok: false,
    message: "Could not create the Herdr worktree: cannot create the worktree",
    details: {},
  });
});

test("uses a new worktree when --resume is set but no worktree exists", async () => {
  const ready = await prepared(setup(), { resume: true });
  assert.equal(ready.mode, "delegated");
});

test("reopens a worktree with no pane only when --resume is set", async () => {
  const world = setup({ id: "pane-open", workspaceId: "workspace-open" });
  seedExisting(world.herdr, "missing");
  const ready = await prepared(world, { resume: true });
  assert.equal(ready.mode, "resumed");
  assert.equal(ready.workspace, "workspace-open");
  assert.equal(ready.worktreePath, WORKTREE);
  assert.equal(calls(world.herdr, "worktree", "open"), 1);
  assert.deepEqual(await ready.send(PROMPT), { ok: true, status: "working", workspace: "workspace-open" });
});

test("stops when Herdr cannot open the existing worktree", async () => {
  const world = setup();
  seedExisting(world.herdr, "missing");
  world.herdr.failures["worktree open"] = { stdout: "open failed" };
  assert.deepEqual(await refused(world, { resume: true }), {
    ok: false,
    message: "Could not open the existing worktree: open failed",
    details: { workspace: "workspace-old", worktree: WORKTREE, agent_status: "missing" },
  });
});

// Herdr's answer to the next call of one command, rewritten by `edit`.
function rewriteNext(herdr: InMemoryHerdr, action: string, edit: (result: Record<string, any>) => void): void {
  let done = false;
  herdr.run = (command, args) => {
    const output = InMemoryHerdr.prototype.run.call(herdr, command, args);
    if (done || args[1] !== action) return output;
    done = true;
    const parsed = JSON.parse(output.stdout);
    edit(parsed.result);
    return { ...output, stdout: JSON.stringify(parsed) };
  };
}

test("prefers the created workspace's ID over the root pane's", async () => {
  const world = setup();
  rewriteNext(world.herdr, "create", (result) => {
    result.workspace = { id: "workspace-created" };
  });
  // Without a pane status, the workspace comes only from the create answer.
  world.herdr.failures["pane get"] = { stderr: "pane get failed" };
  assert.equal((await refused(world)).details.workspace, "workspace-created");
});

test("falls back to the root pane's workspace, then the earlier one, when an open names none", async () => {
  for (const [rootWorkspace, expected] of [
    ["workspace-root", "workspace-root"],
    [undefined, "workspace-old"],
  ] as const) {
    const world = setup({ id: "pane-open", workspaceId: "workspace-open" });
    seedExisting(world.herdr, "missing");
    rewriteNext(world.herdr, "open", (result) => {
      delete result.workspace;
      delete result.worktree;
      result.root_pane.workspace_id = rootWorkspace;
    });
    world.herdr.failures["pane get"] = { stderr: "pane get failed" };
    const failure = await refused(world, { resume: true });
    assert.equal(failure.details.workspace, expected);
    assert.equal(failure.details.worktree, WORKTREE);
  }
});

test("stops when a created worktree has no path", async () => {
  const world = setup();
  rewriteNext(world.herdr, "create", (result) => {
    delete result.worktree;
  });
  assert.deepEqual(await refused(world), {
    ok: false,
    message: "Herdr created a worktree but returned no root pane or worktree path.",
    details: {},
  });
});

test("finds a worktree's pane by the folder of its foreground program", async () => {
  const world = setup();
  seedExisting(world.herdr, "idle", { cwd: "/home/owner", foregroundCwd: WORKTREE });
  const ready = await prepared(world, { resume: true });
  assert.equal(ready.mode, "resumed");
  assert.equal(calls(world.herdr, "worktree", "open"), 0);
});

// Resume rules, in the order they apply

test("stops without sending to a working or blocked agent, even with --resume", async () => {
  for (const status of ["working", "blocked"]) {
    for (const resume of [false, true]) {
      const world = setup();
      seedExisting(world.herdr, status);
      assert.deepEqual(await refused(world, { resume }), {
        ok: false,
        message: `The existing worktree has an agent with status '${status}'. No prompt was sent.`,
        details: { agent: "pi", workspace: "workspace-old", worktree: WORKTREE, agent_status: status },
      });
      assert.equal(sentLines(world.herdr).length, 0);
    }
  }
});

test("requires --resume for idle, done, missing, and unknown worktrees", async () => {
  for (const status of ["idle", "done", "missing", "unknown"]) {
    const world = setup();
    seedExisting(world.herdr, status);
    const failure = await refused(world);
    assert.equal(failure.message, `The existing worktree has status '${status}'. Ask the owner before using --resume.`);
    assert.deepEqual(failure.details, {
      ...(status === "missing" ? {} : { agent: "pi" }),
      workspace: "workspace-old",
      worktree: WORKTREE,
      agent_status: status,
    });
    assert.equal(calls(world.herdr, "worktree", "open"), 0);
  }
});

test("stops a resume when --harness-type names a different agent than the pane's", async () => {
  const world = setup();
  seedExisting(world.herdr, "idle");
  assert.deepEqual(await refused(world, { resume: true, harnessType: "claude", harnessTypeGiven: true }), {
    ok: false,
    message:
      "The worktree's agent is 'pi'. Resume it without --harness-type or with --harness-type pi. No prompt was sent.",
    details: { agent: "pi", workspace: "workspace-old", worktree: WORKTREE, agent_status: "idle" },
  });
  assert.equal(calls(world.herdr, "pane", "send-text"), 0);
});

test("a different --harness-type stops before a working agent or a missing --resume", async () => {
  const world = setup();
  seedExisting(world.herdr, "working");
  const failure = await refused(world, { harnessType: "claude", harnessTypeGiven: true });
  assert.match(failure.message, /^The worktree's agent is 'pi'\./);
});

test("a working agent stops before a missing --resume", async () => {
  const world = setup();
  seedExisting(world.herdr, "blocked", { agent: "claude" });
  const failure = await refused(world);
  assert.match(failure.message, /status 'blocked'\. No prompt was sent\./);
  assert.equal(failure.details.agent, "claude");
});

test("stops a resume when the worktree's agent is unknown and --harness-type is not given", async () => {
  for (const pane of [{ agent: undefined, agentSession: {} }, { agent: "other" }]) {
    const world = setup();
    seedExisting(world.herdr, "idle", pane);
    const failure = await refused(world, { resume: true });
    assert.equal(
      failure.message,
      "The worktree's agent is unknown. Resume it with --harness-type <pi|claude|copilot>. No prompt was sent.",
    );
    assert.deepEqual(failure.details, {
      ...(pane.agent ? { agent: pane.agent } : {}),
      workspace: "workspace-old",
      worktree: WORKTREE,
      agent_status: "idle",
    });
    assert.equal(calls(world.herdr, "pane", "run"), 0);
  }
});

test("a missing --resume stops before an unknown agent", async () => {
  const world = setup();
  seedExisting(world.herdr, "idle", { agent: "other" });
  assert.match((await refused(world)).message, /Ask the owner before using --resume\./);
});

test("stops if Herdr cannot list panes for an existing worktree", async () => {
  const world = setup();
  seedExisting(world.herdr, "idle");
  world.herdr.failures["pane list"] = { stderr: "pane list failed" };
  assert.deepEqual(await refused(world, { resume: true }), {
    ok: false,
    message: "could not list Herdr panes; refusing to assume the agent is missing",
    details: { workspace: "workspace-old", worktree: WORKTREE, agent_status: "unknown" },
  });
  assert.equal(calls(world.herdr, "worktree", "open"), 0);
});

test("stops if Herdr cannot read an existing pane status", async () => {
  const world = setup();
  seedExisting(world.herdr, "unknown");
  world.herdr.failures["pane get"] = { stderr: "pane get failed" };
  const failure = await refused(world, { resume: true });
  assert.equal(failure.message, "could not read the Herdr pane status");
  assert.deepEqual(failure.details, { workspace: "workspace-old", worktree: WORKTREE, agent_status: "unknown" });
  assert.equal(calls(world.herdr, "worktree", "open"), 0);
});

// Resuming

test("resumes an idle worktree after --resume and sends one prompt", async () => {
  const world = setup();
  seedExisting(world.herdr, "idle");
  const ready = await prepared(world, { resume: true });
  assert.equal(ready.mode, "resumed");
  assert.equal(ready.worktreePath, WORKTREE);
  assert.deepEqual(await ready.send(PROMPT), { ok: true, status: "working", workspace: "workspace-old" });
  assert.deepEqual(sentLines(world.herdr), [PROMPT]);
});

test("resumes the pane's agent without --harness-type or with the same --harness-type", async () => {
  for (const overrides of [{}, { harnessType: "pi" as const, harnessTypeGiven: true }]) {
    const world = setup();
    seedExisting(world.herdr, "idle");
    const ready = await prepared(world, { resume: true, ...overrides });
    assert.equal(ready.mode, "resumed");
    assert.equal(ready.harnessType, "pi");
  }
});

test("uses the pane's agent when resuming without --harness-type", async () => {
  const world = setup();
  seedExisting(world.herdr, "idle", { agent: "claude" });
  const ready = await prepared(world, { resume: true });
  assert.equal(ready.harnessType, "claude");
  assert.equal((await ready.send(PROMPT)).ok, true);
});

test("prepares the worktree's own agent when resuming a missing pane", async () => {
  const world = setup({ content: "picker", agent: undefined });
  seedExisting(world.herdr, "idle", { agent: "claude" })!.status = "missing";
  const ready = await prepared(world, { resume: true });
  assert.equal(ready.harnessType, "claude");
  assert.equal(calls(world.herdr, "worktree", "open"), 1);
  assert.deepEqual(world.herdr.panes[0].keys, ["c"]);
});

test("resumes an agent that Herdr names only in its session", async () => {
  const world = setup();
  seedExisting(world.herdr, "idle", { agent: undefined, agentSession: { agent: "pi" } });
  const ready = await prepared(world, { resume: true });
  assert.equal(ready.harnessType, "pi");
  assert.equal((await ready.send(PROMPT)).ok, true);
  assert.equal(calls(world.herdr, "pane", "read"), 0);
});

test("resumes a worktree with an unnamed agent as the --harness-type given", async () => {
  const world = setup();
  seedExisting(world.herdr, "idle", {
    agent: undefined,
    agentSession: {},
    foregroundProcesses: [{ argv0: "claude", name: "claude" }],
  });
  const ready = await prepared(world, { resume: true, harnessType: "claude", harnessTypeGiven: true });
  assert.equal(ready.harnessType, "claude");
  assert.equal((await ready.send(PROMPT)).ok, true);
});

test("answers the harness picker in a reopened worktree", async () => {
  const world = setup({ content: "picker", agent: undefined });
  seedExisting(world.herdr, "missing");
  const ready = await prepared(world, { resume: true, harnessType: "claude", harnessTypeGiven: true });
  assert.equal(ready.mode, "resumed");
  assert.equal(ready.harnessType, "claude");
  assert.equal(calls(world.herdr, "worktree", "open"), 1);
  assert.deepEqual(world.herdr.panes[0].keys, ["c"]);
  assert.equal((await ready.send(PROMPT)).ok, true);
});

test("allows resume for unknown agent status only after --resume", async () => {
  const world = setup();
  seedExisting(world.herdr, "unknown");
  const ready = await prepared(world, { resume: true });
  assert.equal(ready.status, "unknown");
  assert.equal((await ready.send(PROMPT)).ok, true);
});

test("starts the agent of a reopened worktree with the given Herdr name", async () => {
  const world = setup({ content: "shell", agent: undefined });
  seedExisting(world.herdr, "missing");
  const ready = await prepared(world, { resume: true, timeoutMs: 120_000 });
  assert.equal(ready.mode, "resumed");
  assert.deepEqual(
    world.herdr.herdrCalls().find((args) => args[0] === "agent"),
    ["agent", "start", "nbr-0006", "--kind", "pi", "--pane", "pane-new"],
  );
});

// Getting a new agent ready

test("answers the harness picker with the requested agent's key", async () => {
  for (const [harnessType, key] of [
    ["claude", "c"],
    ["pi", "p"],
    ["copilot", "g"],
  ] as const) {
    const world = setup({ content: "picker", agent: undefined });
    const ready = await prepared(world, { harnessType, harnessTypeGiven: harnessType !== "pi" });
    assert.equal(ready.harnessType, harnessType);
    assert.deepEqual(world.herdr.panes[0].keys, [key]);
    assert.equal(calls(world.herdr, "agent", "start"), 0);
    assert.equal((await ready.send(PROMPT)).ok, true);
  }
});

test("accepts an agent the layout started when it is the requested agent", async () => {
  for (const overrides of [{}, { harnessType: "pi" as const, harnessTypeGiven: true }]) {
    const world = setup();
    const ready = await prepared(world, overrides);
    assert.equal(ready.harnessType, "pi");
    assert.deepEqual(world.herdr.panes[0].keys, []);
  }
});

test("stops when the layout started a different agent", async () => {
  const world = setup();
  assert.deepEqual(await refused(world, { harnessType: "claude", harnessTypeGiven: true }), {
    ok: false,
    message:
      "The worktree started 'pi' instead of 'claude'. No prompt was sent. Install the harness picker: guide/herdr-setup.md",
    details: { workspace: "workspace-new", worktree: WORKTREE, agent_status: "idle" },
  });
  assert.equal(calls(world.herdr, "pane", "send-text"), 0);
  assert.equal(calls(world.herdr, "pane", "run"), 0);
});

test("starts the requested agent in a plain shell after the grace period", async () => {
  for (const harnessType of ["pi", "claude"] as const) {
    const world = setup({ content: "shell", agent: undefined });
    const ready = await prepared(world, { harnessType, harnessTypeGiven: harnessType !== "pi", timeoutMs: 120_000 });
    assert.equal(ready.harnessType, harnessType);
    assert.equal(world.runtime.now(), 10_000);
    assert.deepEqual(
      world.herdr.herdrCalls().filter((args) => args[0] === "agent"),
      [["agent", "start", "nbr-0006", "--kind", harnessType, "--pane", "pane-new"]],
    );
    assert.equal((await ready.send(PROMPT)).ok, true);
  }
});

test("starts Copilot in a plain shell with --allow-all-tools after the grace period", async () => {
  const world = setup({ content: "shell", agent: undefined });
  const ready = await prepared(world, { harnessType: "copilot", harnessTypeGiven: true, timeoutMs: 120_000 });
  assert.equal(ready.harnessType, "copilot");
  assert.deepEqual(
    world.herdr.herdrCalls().filter((args) => args[0] === "agent"),
    [["agent", "start", "nbr-0006", "--kind", "copilot", "--pane", "pane-new", "--", "--allow-all-tools"]],
  );
  assert.equal((await ready.send(PROMPT)).ok, true);
});

test("starts the agent in a plain shell when the timeout is shorter than the grace period", async () => {
  const world = setup({ content: "shell", agent: undefined });
  await prepared(world, { timeoutMs: 4_000 });
  assert.equal(world.runtime.now(), 2_000);
  assert.equal(world.herdr.panes[0].agent, "pi");
});

test("passes the Herdr name it is given to the agent start", async () => {
  const world = setup({ content: "shell", agent: undefined });
  await prepared(world, { timeoutMs: 120_000, herdrName: "demo_sample" });
  assert.equal(world.herdr.herdrCalls().find((args) => args[0] === "agent")?.[2], "demo_sample");
});

test("stops when the agent cannot be started, naming the setup guide when blocked", async () => {
  const world = setup({
    content: "shell",
    agent: undefined,
    screen: "$ claude\nDo you trust the files in this folder?\n",
  });
  world.herdr.failures["agent start"] = {
    stderr: "agent implementation is blocked during startup and is not ready for prompts",
  };
  const failure = await refused(world, { harnessType: "claude", harnessTypeGiven: true, timeoutMs: 120_000 });
  assert.equal(
    failure.message,
    "Could not start 'claude' in the pane. No prompt was sent: agent implementation is blocked during startup and is not ready for prompts" +
      ` The agent's screen ends with:\n    $ claude\n    Do you trust the files in this folder?\n${CLAUDE_HINT}`,
  );
  assert.deepEqual(failure.details, { workspace: "workspace-new", worktree: WORKTREE, agent_status: "blocked" });
});

test("does not start an agent when another program holds the pane", async () => {
  const world = setup({ content: "busy", agent: undefined });
  const failure = await refused(world, { timeoutMs: 30_000 });
  assert.equal(
    failure.message,
    "No ready agent appeared within 30 seconds. Check the Herdr workspace before continuing.",
  );
  assert.equal(world.runtime.now(), 30_000);
  assert.equal(calls(world.herdr, "agent", "start"), 0);
});

test("ignores an answered harness picker left in the pane's scrollback", async () => {
  const world = setup({ content: "shell", agent: undefined, screen: `${PICKER_OUTPUT}\nran pi\n$ \n\n` });
  await prepared(world, { timeoutMs: 120_000 });
  assert.deepEqual(world.herdr.panes[0].keys, []);
  assert.equal(calls(world.herdr, "agent", "start"), 1);
});

test("stops when Herdr cannot answer the harness picker", async () => {
  const world = setup({ content: "picker", agent: undefined });
  world.herdr.failures["pane send-text"] = { stderr: "send-text failed" };
  const failure = await refused(world);
  assert.equal(failure.message, "Could not answer the harness picker: send-text failed");
  assert.deepEqual(failure.details, { workspace: "workspace-new", worktree: WORKTREE, agent_status: "unknown" });
});

test("continues after answering the picker when one status read fails", async () => {
  const world = setup({ content: "picker", agent: undefined });
  world.herdr.failures["pane get"] = { stderr: "pane get failed", times: 1 };
  const ready = await prepared(world);
  assert.deepEqual(world.herdr.panes[0].keys, ["p"]);
  assert.equal((await ready.send(PROMPT)).ok, true);
});

test("stops if a new agent is working or blocked before the prompt is sent", async () => {
  for (const status of ["working", "blocked"]) {
    const world = setup({ status, screen: PI_SCREEN });
    const failure = await refused(world);
    assert.equal(
      failure.message,
      `The Herdr agent became '${status}' before the prompt was sent. No prompt was sent.` +
        (status === "blocked" ? ` The agent's screen ends with:\n${PI_SCREEN_TAIL}\n${PI_HINT}` : ""),
    );
    assert.doesNotMatch(failure.message, /trust/);
    assert.deepEqual(failure.details, { workspace: "workspace-new", worktree: WORKTREE, agent_status: status });
    assert.equal(calls(world.herdr, "pane", "run"), 0);
    assert.equal(calls(world.herdr, "pane", "read"), status === "blocked" ? 1 : 0);
  }
});

test("a blocked Claude gets the folder-trust hint, and an unreadable screen is reported", async () => {
  const claude = setup({ agent: "claude", status: "blocked", screen: "Do you trust the files in this folder?\n" });
  const trust = await refused(claude, { harnessType: "claude", harnessTypeGiven: true });
  assert.equal(
    trust.message,
    `The Herdr agent became 'blocked' before the prompt was sent. No prompt was sent. The agent's screen ends with:\n    Do you trust the files in this folder?\n${CLAUDE_HINT}`,
  );

  const unreadable = setup({ status: "blocked" });
  unreadable.herdr.failures["pane read"] = { stderr: "pane read failed" };
  const failure = await refused(unreadable);
  assert.equal(
    failure.message,
    `The Herdr agent became 'blocked' before the prompt was sent. No prompt was sent. The agent's screen could not be read: pane read failed. ${PI_HINT}`,
  );
});

test("stops after the configured wait timeout and does not send a prompt", async () => {
  const world = setup({ status: "unknown" });
  const failure = await refused(world, { timeoutMs: 2_000 });
  assert.equal(
    failure.message,
    "No ready agent appeared within 2 seconds. Check the Herdr workspace before continuing.",
  );
  assert.deepEqual(failure.details, { workspace: "workspace-new", worktree: WORKTREE, agent_status: "unknown" });
  assert.equal(world.runtime.now(), 2_000);
  assert.equal(calls(world.herdr, "pane", "run"), 0);
});

test("waits for a new agent to become idle", async () => {
  const world = setup({ status: "unknown", changes: [{ at: 3_000, status: "idle" }] });
  const ready = await prepared(world, { timeoutMs: 5_000 });
  assert.equal(ready.status, "idle");
  assert.equal(world.runtime.now(), 3_000);
});

// Sending

test("sends nothing when the foreground check fails, for a new delegation and a resume", async () => {
  for (const resume of [false, true]) {
    for (const problem of ["agent absent", "process-info fails"] as const) {
      const world = setup();
      const pane = resume ? seedExisting(world.herdr, "idle") : undefined;
      const ready = await prepared(world, { resume });
      if (problem === "process-info fails")
        world.herdr.failures["pane process-info"] = { stderr: "process info failed" };
      else (pane ?? world.herdr.panes[0]).foregroundProcesses = [{ argv0: "/bin/zsh", name: "zsh" }];
      const failure = await sendRefused(ready);
      assert.equal(
        failure.message,
        problem === "agent absent"
          ? "No prompt was sent: the expected agent 'pi' is not listed in the pane's foreground processes."
          : "No prompt was sent: process info failed.",
      );
      assert.equal(calls(world.herdr, "pane", "run"), 0);
    }
  }
});

test("sends nothing when Herdr returns no foreground_processes list", async () => {
  const world = setup();
  const ready = await prepared(world);
  world.herdr.run = (command, args) =>
    command === "herdr" && args[1] === "process-info"
      ? { code: 0, stdout: JSON.stringify({ result: { process_info: {} } }), stderr: "" }
      : InMemoryHerdr.prototype.run.call(world.herdr, command, args);
  assert.equal((await sendRefused(ready)).message, "No prompt was sent: Herdr returned no foreground_processes list.");
});

test("finds Pi by argv0 and Claude by argv0 or name in the foreground", async () => {
  for (const [harnessType, processes] of [
    ["pi", [{ argv0: "/usr/local/bin/pi", name: "node" }]],
    ["claude", [{ argv0: "claude", name: "claude" }]],
    ["claude", [{ name: "claude" }]],
  ] as const) {
    const world = setup({ agent: harnessType, foregroundProcesses: [...processes] });
    const ready = await prepared(world, { harnessType, harnessTypeGiven: harnessType !== "pi" });
    assert.equal((await ready.send(PROMPT)).ok, true, `${harnessType} ${JSON.stringify(processes)}`);
  }
});

test("sends to exec-started Pi when its process group matches the shell ID", async () => {
  const world = setup({ foregroundIsShell: true });
  const ready = await prepared(world);
  assert.equal((await ready.send(PROMPT)).ok, true);
  assert.equal(calls(world.herdr, "pane", "run"), 1);
});

test("retries line-limit refusals twice and sends once when Herdr accepts on the third attempt", async () => {
  for (const resume of [false, true]) {
    const world = setup({ canonicalUntil: 2_000 });
    if (resume) seedExisting(world.herdr, "idle", { canonicalUntil: 2_000 });
    const ready = await prepared(world, { resume, timeoutMs: 5_000 });
    assert.equal((await ready.send(PROMPT)).ok, true);
    assert.equal(calls(world.herdr, "pane", "run"), 3);
    assert.deepEqual(sentLines(world.herdr), [PROMPT]);
    assert.equal(world.runtime.now(), 2_000);
  }
});

test("sends a line within the limit during canonical mode without a retry", async () => {
  const world = setup({ canonicalUntil: 5_000 });
  const ready = await prepared(world);
  assert.equal((await ready.send("short prompt")).ok, true);
  assert.equal(calls(world.herdr, "pane", "run"), 1);
});

for (const [label, stderr] of [
  [
    "pane_send_failed with another message",
    JSON.stringify({ error: { code: "pane_send_failed", message: "pane is not ready" }, id: "cli:request" }),
  ],
  ["another Herdr error code", lineLimitRefusal(1_101).replace("pane_send_failed", "pane_not_found")],
  ["unparsable Herdr error output", "not JSON"],
] as const) {
  test(`does not retry ${label}`, async () => {
    const world = setup();
    const ready = await prepared(world);
    world.herdr.failures["pane run"] = { stderr };
    const failure = await sendRefused(ready);
    assert.equal(failure.message, `Could not send the prompt. The failed send was not retried: ${stderr}`);
    assert.deepEqual(failure.details, { workspace: "workspace-new", worktree: WORKTREE, agent_status: "idle" });
    assert.equal(calls(world.herdr, "pane", "run"), 1);
  });
}

test("does not retry a failed prompt send", async () => {
  const world = setup();
  const ready = await prepared(world);
  world.herdr.failures["pane run"] = { stdout: "send failed" };
  const failure = await sendRefused(ready);
  assert.equal(failure.message, "Could not send the prompt. The failed send was not retried: send failed");
  assert.equal(calls(world.herdr, "pane", "run"), 1);
});

test("stops after a line-limit refusal when the pane becomes blocked", async () => {
  const world = setup({ canonicalUntil: 5_000, changes: [{ at: 1_000, status: "blocked" }] });
  const ready = await prepared(world, { timeoutMs: 5_000 });
  const failure = await sendRefused(ready);
  assert.equal(
    failure.message,
    `No prompt was sent: after Herdr refused the line-limit prompt, the pane did not show the same 'pi' agent with status 'idle' (agent 'pi', status 'blocked'). The agent's screen is empty. ${PI_HINT}`,
  );
  assert.deepEqual(failure.details, { workspace: "workspace-new", worktree: WORKTREE, agent_status: "blocked" });
  assert.equal(calls(world.herdr, "pane", "run"), 1);
  assert.equal(world.runtime.now(), 1_000);
});

test("stops after a line-limit refusal when another agent takes the pane", async () => {
  const world = setup({ canonicalUntil: 5_000, changes: [{ at: 1_000, agent: "claude" }] });
  const ready = await prepared(world, { timeoutMs: 5_000 });
  const failure = await sendRefused(ready);
  assert.equal(
    failure.message,
    "No prompt was sent: after Herdr refused the line-limit prompt, the pane did not show the same 'pi' agent with status 'idle' (agent 'claude', status 'idle').",
  );
  assert.equal(calls(world.herdr, "pane", "run"), 1);
});

test("stops when line-limit refusals continue until the timeout", async () => {
  const world = setup({ canonicalUntil: Infinity });
  const ready = await prepared(world, { timeoutMs: 2_000 });
  const failure = await sendRefused(ready);
  assert.equal(
    failure.message,
    "No prompt was sent because the terminal still had the 1024-byte line limit when the timeout ended. Check workspace 'workspace-new'.",
  );
  assert.deepEqual(failure.details, { workspace: "workspace-new", worktree: WORKTREE, agent_status: "idle" });
  assert.equal(calls(world.herdr, "pane", "run"), 2);
  assert.equal(world.runtime.now(), 2_000);
});

// Timing

test("the ready wait and the send share one deadline that starts before the agent is prepared", async () => {
  const world = setup({ content: "shell", agent: undefined, canonicalUntil: Infinity });
  const ready = await prepared(world, { timeoutMs: 30_000 });
  assert.equal(world.runtime.now(), 10_000);
  const failure = await sendRefused(ready);
  assert.match(failure.message, /line limit when the timeout ended/);
  assert.equal(calls(world.herdr, "pane", "run"), 20);
  assert.equal(world.runtime.now(), 30_000);
});

test("without a ready wait, the send deadline starts at the send", async () => {
  const world = setup();
  seedExisting(world.herdr, "idle", { canonicalUntil: Infinity });
  const ready = await prepared(world, { resume: true, timeoutMs: 2_000 });
  await world.runtime.sleep(5_000);
  const failure = await sendRefused(ready);
  assert.match(failure.message, /line limit when the timeout ended/);
  assert.equal(calls(world.herdr, "pane", "run"), 2);
  assert.equal(world.runtime.now(), 7_000);
});

// The final status

test("reports the pane's final status, and keeps the last one when Herdr reports it missing", async () => {
  for (const after of ["done", "missing"]) {
    const world = setup();
    const ready = await prepared(world);
    world.herdr.run = (command, args) => {
      const result = InMemoryHerdr.prototype.run.call(world.herdr, command, args);
      if (args[1] === "run") world.herdr.panes[0].status = after;
      return result;
    };
    assert.deepEqual(await ready.send(PROMPT), {
      ok: true,
      status: after === "missing" ? "idle" : after,
      workspace: "workspace-new",
    });
  }
});

// Review tabs

const PICKER = "/bridge/scripts/start-agent.sh";

function reviewOptions(overrides: Partial<ReviewTabOptions> = {}): ReviewTabOptions {
  return {
    workspace: "workspace-old",
    worktreePath: WORKTREE,
    label: "review spec",
    harnessType: "claude",
    timeoutMs: 1_000,
    herdrName: "nbr-0006-review-spec",
    pickerPath: PICKER,
    ...overrides,
  };
}

function reviewWorld(): Setup {
  const world = setup();
  const worktree = world.herdr.addWorktree(BRANCH, WORKTREE, "workspace-old");
  world.herdr.addPane(worktree, { id: "pane-old", agent: "pi", status: "done" });
  return world;
}

test("a review tab opens in the worktree's workspace, answers the picker, and sends the prompt", async () => {
  const world = reviewWorld();
  const opened = await createReviewTabs({ runner: world.herdr, runtime: world.runtime }).open(reviewOptions());
  assert.equal(opened.ok, true, opened.ok ? "" : opened.message);
  const { tab } = opened as { tab: ReviewTab };
  assert.equal(tab.workspace, "workspace-old");
  assert.deepEqual(
    world.herdr.tabs.map(({ workspaceId, label }) => ({ workspaceId, label })),
    [{ workspaceId: "workspace-old", label: "review spec" }],
  );
  const pane = world.herdr.pane(tab.pane)!;
  assert.equal(pane.cwd, WORKTREE);
  assert.deepEqual(pane.keys, ["c"]);
  const sent = await tab.send(PROMPT);
  assert.deepEqual(sent, { ok: true, harnessType: "claude", status: "working" });
  assert.deepEqual(pane.sent, [`'${PICKER}'`, PROMPT]);
  assert.equal(world.herdr.pane("pane-old")!.sent.length, 0);
  assert.deepEqual(world.herdr.herdrCalls()[0], [
    "tab",
    "create",
    "--workspace",
    "workspace-old",
    "--cwd",
    WORKTREE,
    "--label",
    "review spec",
    "--no-focus",
  ]);
});

test("a review tab starts the picker without NAUTILUS_HARNESS_ALLOW_ALL and starts Copilot without flags", async () => {
  const world = reviewWorld();
  const opened = await createReviewTabs({ runner: world.herdr, runtime: world.runtime }).open(
    reviewOptions({ harnessType: "copilot" }),
  );
  assert.equal(opened.ok, true, opened.ok ? "" : opened.message);
  const { tab } = opened as { tab: ReviewTab };
  const pane = world.herdr.pane(tab.pane)!;
  assert.deepEqual(pane.keys, ["g"]);
  assert.deepEqual(pane.sent, [`'${PICKER}'`]);
  assert.equal(
    world.herdr.herdrCalls().some((args) => args.join(" ").includes("NAUTILUS_HARNESS_ALLOW_ALL")),
    false,
  );
});

test("a specify tab sets NAUTILUS_HARNESS_ALLOW_ALL=1 for the picker", async () => {
  const world = reviewWorld();
  const opened = await createReviewTabs({ runner: world.herdr, runtime: world.runtime }).open(
    reviewOptions({ harnessType: "copilot", allowAllTools: true }),
  );
  assert.equal(opened.ok, true, opened.ok ? "" : opened.message);
  const { tab } = opened as { tab: ReviewTab };
  const pane = world.herdr.pane(tab.pane)!;
  assert.deepEqual(pane.keys, ["g"]);
  assert.deepEqual(pane.sent, [`NAUTILUS_HARNESS_ALLOW_ALL=1 '${PICKER}'`]);
});

test("without a harness type the review tab's picker stays open for the change owner", async () => {
  const world = reviewWorld();
  const opened = await createReviewTabs({ runner: world.herdr, runtime: world.runtime }).open(
    reviewOptions({ harnessType: undefined }),
  );
  assert.equal(opened.ok, true);
  const { tab } = opened as { tab: ReviewTab };
  const pane = world.herdr.pane(tab.pane)!;
  assert.equal(pane.content, "picker");
  assert.deepEqual(pane.keys, []);
  assert.deepEqual(pane.sent, [`'${PICKER}'`]);
});

test("without a harness type the prompt goes to the agent the change owner picked", async () => {
  const world = reviewWorld();
  const opened = await createReviewTabs({ runner: world.herdr, runtime: world.runtime }).open(
    reviewOptions({ harnessType: undefined }),
  );
  const { tab } = opened as { tab: ReviewTab };
  const pane = world.herdr.pane(tab.pane)!;
  pane.changes.push({ at: 500, agent: "pi", status: "idle" });
  const sent = await tab.send(PROMPT);
  assert.deepEqual(sent, { ok: true, harnessType: "pi", status: "working" });
  assert.equal(pane.sent.at(-1), PROMPT);
});

test("without a pick before the timeout no review prompt is sent", async () => {
  const world = reviewWorld();
  const opened = await createReviewTabs({ runner: world.herdr, runtime: world.runtime }).open(
    reviewOptions({ harnessType: undefined }),
  );
  const { tab } = opened as { tab: ReviewTab };
  const sent = await tab.send(PROMPT);
  assert.equal(sent.ok, false);
  assert.match((sent as PaneFailure).message, /No harness type was picked/);
  assert.deepEqual(world.herdr.pane(tab.pane)!.sent, [`'${PICKER}'`]);
});

test("a failed review tab returns a pane failure", async () => {
  const world = reviewWorld();
  world.herdr.failures["tab create"] = { stderr: "workspace closed" };
  const opened = await createReviewTabs({ runner: world.herdr, runtime: world.runtime }).open(reviewOptions());
  assert.deepEqual(opened, {
    ok: false,
    message: "Could not open a Herdr tab: workspace closed",
    details: { workspace: "workspace-old", worktree: WORKTREE },
  });
});

test("a Claude review agent that asks about trust is reported as blocked", async () => {
  const world = reviewWorld();
  const opened = await createReviewTabs({ runner: world.herdr, runtime: world.runtime }).open(reviewOptions());
  const { tab } = opened as { tab: ReviewTab };
  world.herdr.pane(tab.pane)!.status = "blocked";
  const sent = await tab.send(PROMPT);
  assert.equal(sent.ok, false);
  assert.match(
    (sent as PaneFailure).message,
    /became 'blocked' before the prompt was sent\. No prompt was sent\. The agent's screen ends with:\n {4}.*starting claude\n/s,
  );
  assert.ok((sent as PaneFailure).message.endsWith(`\n${CLAUDE_HINT}`));
});

// Herdr answers a command with output that is not JSON.
function answering(herdr: InMemoryHerdr, group: string, action: string, stdout: string): Runner {
  return {
    run: (command, args) =>
      command === "herdr" && args[0] === group && args[1] === action
        ? { code: 0, stdout, stderr: "" }
        : herdr.run(command, args),
  };
}

test("unparsable Herdr output shows a one-line excerpt in the failure message", async () => {
  const cases: Array<[string, string]> = [
    [`not json ${"word ".repeat(100)}`, "…"],
    ["not json\nsecond line", "not json second line"],
    ["", "(empty output)"],
  ];
  for (const [output, expected] of cases) {
    const { herdr, runtime } = setup();
    const result = await createAgentPane({ runner: answering(herdr, "worktree", "create", output), runtime }).prepare(
      options(),
    );
    assert.equal(result.ok, false);
    const message = (result as PaneFailure).message;
    assert.match(message, /returned invalid JSON: /);
    assert.ok(message.includes(expected), message);
    assert.ok(!message.includes("\n"));
    assert.ok(message.length < 300, message);
  }
});
