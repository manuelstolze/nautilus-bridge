import assert from "node:assert/strict";
import test from "node:test";
import { InMemoryHerdr, PICKER_OUTPUT } from "./in-memory-herdr.ts";

function clock(): { now: () => number; advance: (milliseconds: number) => void } {
  let time = 0;
  return {
    now: () => time,
    advance: (milliseconds) => {
      time += milliseconds;
    },
  };
}

function output(herdr: InMemoryHerdr, args: string[]): Record<string, any> {
  const result = herdr.run("herdr", args);
  assert.equal(result.code, 0, result.stderr);
  return JSON.parse(result.stdout).result;
}

test("the in-memory Herdr answers worktree commands in the shapes the helm parses", () => {
  const herdr = new InMemoryHerdr(clock().now);
  const created = output(herdr, [
    "worktree",
    "create",
    "--cwd",
    "/repo",
    "--branch",
    "feat/x",
    "--base",
    "main",
    "--no-focus",
  ]);
  assert.equal(created.worktree.path, "/worktrees/feat-x");
  assert.equal(typeof created.root_pane.pane_id, "string");
  assert.equal(typeof created.root_pane.workspace_id, "string");

  const listed = output(herdr, ["worktree", "list", "--cwd", "/repo"]);
  assert.deepEqual(listed.worktrees, [
    { branch: "feat/x", path: "/worktrees/feat-x", open_workspace_id: created.root_pane.workspace_id },
  ]);

  const opened = output(herdr, ["worktree", "open", "--path", "/worktrees/feat-x", "--no-focus"]);
  assert.equal(opened.worktree.path, "/worktrees/feat-x");
  assert.equal(opened.workspace.id, opened.root_pane.workspace_id);
  assert.notEqual(opened.root_pane.pane_id, created.root_pane.pane_id);
  assert.deepEqual(
    herdr.panes.map((pane) => pane.id),
    [opened.root_pane.pane_id],
  );
});

test("the in-memory Herdr answers pane commands in the shapes the helm parses", () => {
  const time = clock();
  const herdr = new InMemoryHerdr(time.now);
  const worktree = herdr.addWorktree("feat/x", "/worktrees/feat-x");
  const pane = herdr.addPane(worktree, { agent: "pi", changes: [{ at: 1_000, status: "blocked" }] });

  const panes = output(herdr, ["pane", "list"]).panes;
  assert.deepEqual(panes, [
    {
      pane_id: pane.id,
      workspace_id: worktree.workspaceId,
      cwd: worktree.path,
      foreground_cwd: worktree.path,
      agent: "pi",
    },
  ]);
  assert.deepEqual(output(herdr, ["pane", "get", pane.id]).pane, {
    pane_id: pane.id,
    agent_status: "idle",
    workspace_id: worktree.workspaceId,
    agent: "pi",
  });
  time.advance(1_000);
  assert.equal(output(herdr, ["pane", "get", pane.id]).pane.agent_status, "blocked");

  assert.deepEqual(output(herdr, ["pane", "process-info", "--pane", pane.id]).process_info, {
    shell_pid: 100,
    foreground_process_group_id: 200,
    foreground_processes: [{ argv0: "pi", name: "node" }],
  });
  assert.equal(herdr.run("herdr", ["pane", "get", "pane-none"]).code, 1);
});

test("the in-memory Herdr shows the harness picker until a key answers it", () => {
  const herdr = new InMemoryHerdr(clock().now);
  const pane = herdr.addPane(herdr.addWorktree("feat/x", "/worktrees/feat-x"), { content: "picker" });
  const read = ["pane", "read", pane.id, "--source", "recent-unwrapped", "--format", "text"];
  assert.equal(herdr.run("herdr", read).stdout, PICKER_OUTPUT);
  assert.equal(herdr.run("herdr", ["pane", "send-text", pane.id, "c"]).code, 0);
  assert.equal(pane.agent, "claude");
  assert.equal(pane.status, "idle");
  assert.ok(herdr.run("herdr", read).stdout.startsWith(PICKER_OUTPUT));
  assert.doesNotMatch(herdr.run("herdr", read).stdout.trim().split("\n").at(-1)!, /Nautilus harness type\?/);
});

test("the in-memory Herdr starts an agent in a plain shell and refuses an invalid agent name", () => {
  const herdr = new InMemoryHerdr(clock().now);
  const pane = herdr.addPane(herdr.addWorktree("feat/x", "/worktrees/feat-x"), { content: "shell" });
  assert.equal(
    output(herdr, ["pane", "process-info", "--pane", pane.id]).process_info.foreground_process_group_id,
    100,
  );
  assert.equal(herdr.run("herdr", ["agent", "start", "Bad_Name", "--kind", "pi", "--pane", pane.id]).code, 1);
  assert.equal(herdr.run("herdr", ["agent", "start", "nbr-0006", "--kind", "pi", "--pane", pane.id]).code, 0);
  assert.equal(pane.agent, "pi");
  assert.equal(output(herdr, ["pane", "get", pane.id]).pane.agent_status, "idle");
});

test("the in-memory Herdr refuses an over-long line like Herdr until the line limit ends", () => {
  const time = clock();
  const herdr = new InMemoryHerdr(time.now);
  const pane = herdr.addPane(herdr.addWorktree("feat/x", "/worktrees/feat-x"), { canonicalUntil: 1_000 });
  const line = "x".repeat(1_101);
  assert.equal(herdr.run("herdr", ["pane", "run", pane.id, "short"]).code, 0);
  const refused = herdr.run("herdr", ["pane", "run", pane.id, line]);
  assert.equal(refused.code, 1);
  assert.deepEqual(JSON.parse(refused.stderr), {
    error: {
      code: "pane_send_failed",
      message:
        "input contains a 1101-byte line but the terminal is in canonical mode with a 1024-byte limit; wait for the shell prompt and retry",
    },
    id: "cli:request",
  });
  time.advance(1_000);
  assert.equal(herdr.run("herdr", ["pane", "run", pane.id, line]).code, 0);
  assert.deepEqual(pane.sent, ["short", line]);
  assert.equal(pane.status, "working");
});

test("the in-memory Herdr records every call in order and refuses other commands", () => {
  const herdr = new InMemoryHerdr(clock().now);
  herdr.failures["pane list"] = { stderr: "pane list failed", times: 1 };
  assert.equal(herdr.run("herdr", ["pane", "list"]).stderr, "pane list failed");
  assert.equal(herdr.run("herdr", ["pane", "list"]).code, 0);
  assert.equal(herdr.run("herdr", ["tab", "list"]).code, 2);
  assert.equal(herdr.run("git", ["status"]).code, 2);
  assert.deepEqual(herdr.calls, [
    { command: "herdr", args: ["pane", "list"] },
    { command: "herdr", args: ["pane", "list"] },
    { command: "herdr", args: ["tab", "list"] },
    { command: "git", args: ["status"] },
  ]);
  assert.deepEqual(herdr.herdrCalls(), [
    ["pane", "list"],
    ["pane", "list"],
    ["tab", "list"],
  ]);
});
