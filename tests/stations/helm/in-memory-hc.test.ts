import assert from "node:assert/strict";
import test from "node:test";
import { InMemoryHc } from "./in-memory-hc.ts";

function parsed(stdout: string): Record<string, unknown> {
  return JSON.parse(stdout) as Record<string, unknown>;
}

test("the fake starts a labelled terminal, lists it by label, reads its state, sends text, and kills it", () => {
  let time = 0;
  const hc = new InMemoryHc(() => time);
  hc.newTerminal = { status: "blocked", changes: [{ at: 5, status: "idle" }] };

  const started = hc.run("hc", [
    "run",
    "--bg",
    "--no-parent",
    "--json",
    "--cwd",
    "/worktrees/x",
    "--name",
    "nbr-0006",
    "--label",
    "nautilus.change=NBR-0006",
    "--label",
    "nautilus.role=implementation",
    "claude",
  ]);
  assert.equal(started.code, 0);
  const address = parsed(started.stdout).address as string;
  hc.addTerminal({ labels: { "nautilus.change": "NBR-0007" } });

  const listed = parsed(hc.run("hc", ["ls", "--label", "nautilus.change=NBR-0006", "--json"]).stdout);
  assert.deepEqual(
    (listed.terminals as Array<Record<string, unknown>>).map((item) => [item.address, item.agent, item.status]),
    [[address, "claude-code", "blocked"]],
  );

  const blocked = parsed(hc.run("hc", ["get", address, "--json"]).stdout);
  assert.deepEqual(blocked.status, { app: "claude-code", state: "blocked" });
  assert.deepEqual(blocked.labels, { "nautilus.change": "NBR-0006", "nautilus.role": "implementation" });
  assert.equal(blocked.parent, null);
  assert.equal(hc.run("hc", ["send", address, "hello"]).code, 1);

  time = 5;
  assert.deepEqual(parsed(hc.run("hc", ["get", "nbr-0006", "--json"]).stdout).status, {
    app: "claude-code",
    state: "idle",
  });
  assert.equal(hc.run("hc", ["send", address, "hello", "--json"]).code, 0);
  assert.deepEqual(hc.terminal(address)!.sent, ["hello"]);
  assert.equal(hc.terminal(address)!.status, "working");

  assert.equal(hc.run("hc", ["kill", address, "--json"]).code, 0);
  assert.equal(parsed(hc.run("hc", ["get", address, "--json"]).stdout).state, "finished");
  assert.deepEqual(parsed(hc.run("hc", ["ls", "--label", "nautilus.change=NBR-0006", "--json"]).stdout).terminals, []);
  assert.equal(
    (
      parsed(hc.run("hc", ["ls", "--all", "--label", "nautilus.change=NBR-0006", "--json"]).stdout)
        .terminals as unknown[]
    ).length,
    1,
  );

  const missing = hc.run("hc", ["get", "t99", "--json"]);
  assert.equal(missing.code, 3);
  assert.equal(missing.stdout, "");
  assert.equal((parsed(missing.stderr).error as Record<string, unknown>).kind, "not_found");
  assert.equal(hc.run("hc", ["server", "status", "--json"]).code, 0);
  assert.equal(hc.run("hc", ["--version"]).stdout, "hc 0.1.22\n");
  assert.equal(hc.hcCalls().length, hc.calls.length);
});

test("the fake keeps a background shell, lists it with its folder, and ends it", () => {
  const hc = new InMemoryHc(() => 0);
  const started = hc.run("hc", [
    "run",
    "--bg",
    "--keep",
    "--no-parent",
    "--json",
    "--cwd",
    "/repositories/x",
    "--label",
    "herdr.space=nautilus-repo-x",
    "--label",
    "nautilus.role=repository",
    "sh",
  ]);
  assert.equal(started.code, 0);
  const address = parsed(started.stdout).address as string;
  assert.equal(hc.terminal(address)!.keep, true);
  assert.equal(hc.terminal(address)!.background, true);

  const listed = parsed(hc.run("hc", ["ls", "--json"]).stdout).terminals as Array<Record<string, unknown>>;
  assert.deepEqual(
    listed.map((item) => [item.address, item.cwd, item.state]),
    [[address, "/repositories/x", "live"]],
  );
  const details = parsed(hc.run("hc", ["get", address, "--json"]).stdout);
  assert.equal(details.keep, true);
  assert.deepEqual(details.labels, { "herdr.space": "nautilus-repo-x", "nautilus.role": "repository" });

  assert.equal(hc.run("hc", ["kill", address, "--json"]).code, 0);
  assert.equal(hc.terminal(address)!.state, "finished");
});

test("the fake refuses a command it is told to refuse, and passes other commands to its fallback", () => {
  const hc = new InMemoryHc(() => 0, { run: (command) => ({ code: 0, stdout: `ran ${command}`, stderr: "" }) });
  hc.failures["server status"] = { stderr: "cannot connect", times: 1 };
  assert.equal(hc.run("hc", ["server", "status"]).code, 1);
  assert.equal(hc.run("hc", ["server", "status"]).code, 0);
  assert.equal(hc.run("git", ["status"]).stdout, "ran git");
  assert.deepEqual(
    hc.calls.map((call) => call.command),
    ["hc", "hc", "git"],
  );
});

test("the fake recognizes an agent started by its absolute path", () => {
  const hc = new InMemoryHc(() => 0);
  hc.newTerminal = { status: "idle" };
  const started = hc.run("hc", [
    "run",
    "--bg",
    "--no-parent",
    "--json",
    "--cwd",
    "/worktrees/x",
    "--label",
    "nautilus.change=NBR-0006",
    "--label",
    "nautilus.harness=claude",
    "/home/me/.local/bin/claude",
  ]);
  const address = parsed(started.stdout).address as string;
  const terminal = parsed(hc.run("hc", ["get", address, "--json"]).stdout);
  assert.deepEqual(terminal.argv, ["/home/me/.local/bin/claude"]);
  assert.deepEqual(terminal.status, { app: "claude-code", state: "idle" });
  assert.deepEqual(terminal.labels, { "nautilus.change": "NBR-0006", "nautilus.harness": "claude" });
});
