import assert from "node:assert/strict";
import test from "node:test";
import { blockedDetails, harnessCheck, harnessProgram } from "../../../src/stations/helm/harness-check.ts";
import type { CommandResult, Runner } from "../../../src/shared/types.ts";

const PI_MODELS = [
  "provider        model                        context  max-out  thinking  images",
  "github-copilot  claude-haiku-5.5             1M       128K     yes       yes   ",
  "opencode        big-pickle                   200K     32K      yes       no    ",
  "",
].join("\n");

// A runner that finds each harness in /opt/bin, answers its status command,
// and records every call.
function runnerFor(answer: CommandResult | Error): Runner & { calls: Array<{ command: string; args: string[] }> } {
  const calls: Array<{ command: string; args: string[] }> = [];
  return {
    calls,
    run(command, args) {
      calls.push({ command, args });
      if (command === "sh") return { code: 0, stdout: `/opt/bin/${args[3]}\n`, stderr: "" };
      if (answer instanceof Error) throw answer;
      return answer;
    },
  };
}

// The problem of a failed check, or undefined when it passes.
function harnessCheckProblem(runner: Runner, harness: "claude" | "pi"): string | undefined {
  const checked = harnessCheck(runner, harness);
  return checked.ok ? undefined : checked.problem;
}

const LOOKUP = (name: string) => ({ command: "sh", args: ["-c", 'command -v "$1"', "sh", name] });

function answer(code: number, stdout: string, stderr = ""): CommandResult {
  return { code, stdout, stderr };
}

test("Pi passes when pi --list-models lists a model", () => {
  const runner = runnerFor(answer(0, PI_MODELS));
  assert.equal(harnessCheckProblem(runner, "pi"), undefined);
  assert.deepEqual(runner.calls, [LOOKUP("pi"), { command: "/opt/bin/pi", args: ["--list-models"] }]);
});

test("Pi fails when it prints No models available, even with exit code 0", () => {
  const problem = harnessCheckProblem(runnerFor(answer(0, "No models available\n")), "pi");
  assert.ok(problem);
  assert.match(problem, /^Pi has no model on this machine/);
  assert.match(problem, /No models available/);
  assert.match(problem, /\/login/);
});

test("Pi fails when it lists only the header or nothing", () => {
  for (const stdout of ["provider  model  context\n", ""]) {
    const problem = harnessCheckProblem(runnerFor(answer(0, stdout)), "pi");
    assert.match(problem ?? "", /Pi has no model.*listed no model.*\/login/);
  }
});

test("Claude passes when claude auth status reports loggedIn: true", () => {
  const runner = runnerFor(answer(0, JSON.stringify({ loggedIn: true, authMethod: "claude.ai" })));
  assert.equal(harnessCheckProblem(runner, "claude"), undefined);
  assert.deepEqual(runner.calls, [LOOKUP("claude"), { command: "/opt/bin/claude", args: ["auth", "status"] }]);
});

test("Claude fails when claude auth status reports loggedIn: false", () => {
  const problem = harnessCheckProblem(runnerFor(answer(0, JSON.stringify({ loggedIn: false }))), "claude");
  assert.ok(problem);
  assert.match(problem, /^Claude is not logged in on this machine/);
  assert.match(problem, /loggedIn: false/);
  assert.match(problem, /claude auth login/);
});

test("a nonzero exit code fails the check and quotes the harness's text", () => {
  const claude = harnessCheckProblem(
    runnerFor(answer(1, JSON.stringify({ loggedIn: false }), "Not logged in")),
    "claude",
  );
  assert.match(claude ?? "", /Claude is not logged in.*exit code 1: Not logged in.*claude auth login/);
  const pi = harnessCheckProblem(runnerFor(answer(2, "", "boom")), "pi");
  assert.match(pi ?? "", /Pi has no model.*exit code 2: boom.*\/login/);
});

test("a missing command fails the check", () => {
  const spawned = harnessCheckProblem(runnerFor(answer(1, "", "spawnSync pi ENOENT")), "pi");
  assert.match(spawned ?? "", /Pi .*spawnSync pi ENOENT.*\/login/);
  const thrown = harnessCheckProblem(
    runnerFor(Object.assign(new Error("spawn claude ENOENT"), { code: "ENOENT" })),
    "claude",
  );
  assert.match(thrown ?? "", /Claude .*could not run: spawn claude ENOENT.*claude auth login/);
});

test("an answer the Bridge cannot read fails the check", () => {
  const claude = harnessCheckProblem(runnerFor(answer(0, "not json")), "claude");
  assert.match(claude ?? "", /Claude .*cannot read: not json.*claude auth login/);
  const noField = harnessCheckProblem(runnerFor(answer(0, JSON.stringify({ authMethod: "none" }))), "claude");
  assert.match(noField ?? "", /cannot read/);
});

test("a passing check holds the harness's absolute path", () => {
  const checked = harnessCheck(runnerFor(answer(0, JSON.stringify({ loggedIn: true }))), "claude");
  assert.deepEqual(checked, { ok: true, program: "/opt/bin/claude" });
});

test("a harness that is not on PATH fails the check without its status command", () => {
  const answers = [answer(1, ""), answer(0, ""), answer(0, "claude\n")];
  for (const lookup of answers) {
    const calls: Array<{ command: string; args: string[] }> = [];
    const runner: Runner = {
      run(command, args) {
        calls.push({ command, args });
        return lookup;
      },
    };
    assert.deepEqual(harnessCheck(runner, "claude"), {
      ok: false,
      problem:
        "Claude is not on this machine's PATH (command -v claude finds nothing). Install it or add it to PATH, then try again.",
    });
    assert.deepEqual(calls, [LOOKUP("claude")]);
  }
  const thrown: Runner = {
    run() {
      throw new Error("spawn sh ENOENT");
    },
  };
  assert.match(
    harnessCheckProblem(thrown, "pi") ?? "",
    /^Pi is not on this machine's PATH \(command -v pi finds nothing\)/,
  );
});

test("the lookup takes the first line of command -v as the absolute path", () => {
  const runner: Runner = { run: () => answer(0, "/home/me/.local/bin/claude\n") };
  assert.equal(harnessProgram(runner, "claude"), "/home/me/.local/bin/claude");
});

const SCREEN = {
  ok: true as const,
  text: "one\n\ntwo\nthree   \n\nfour\nfive\nNo API key found for the selected model\n\n",
};

test("a blocked failure quotes the last 5 non-blank screen lines, then the hint", () => {
  const details = blockedDetails("pi", "blocked", { kind: "herdr" }, () => SCREEN);
  assert.equal(
    details,
    [
      " The agent's screen ends with:",
      "    two",
      "    three",
      "    four",
      "    five",
      "    No API key found for the selected model",
      "Pi may have no model: in the pane, log in to a provider with /login or configure a model, and resume with --resume. See guide/herdr-setup.md.",
    ].join("\n"),
  );
});

test("the blocked hint names the folder trust only for Claude", () => {
  assert.match(
    blockedDetails("claude", "blocked", { kind: "herdr" }, () => SCREEN),
    /trust the folder; answer it in the pane/,
  );
  assert.match(
    blockedDetails("claude", "blocked", { kind: "hc", address: "t1" }, () => SCREEN),
    /trust the folder; answer it with hc attach t1/,
  );
  for (const place of [{ kind: "herdr" as const }, { kind: "hc" as const, address: "t1" }]) {
    const pi = blockedDetails("pi", "blocked", place, () => SCREEN);
    assert.match(pi, /\/login/);
    assert.doesNotMatch(pi, /trust/);
  }
});

test("an unreadable screen is reported and the hint is still given", () => {
  const failed = blockedDetails("pi", "blocked", { kind: "hc", address: "t1" }, () => ({
    ok: false,
    error: "hc read failed: gone",
  }));
  assert.match(
    failed,
    /^ The agent's screen could not be read: hc read failed: gone\. Pi may have no model: attach with hc attach t1, then log in/,
  );
  const thrown = blockedDetails("claude", "blocked", { kind: "herdr" }, () => {
    throw new Error("spawn herdr ENOENT");
  });
  assert.match(thrown, /could not be read: spawn herdr ENOENT\. The agent may be asking whether to trust the folder/);
  assert.match(
    blockedDetails("pi", "blocked", { kind: "herdr" }, () => ({ ok: true, text: "\n \n" })),
    /^ The agent's screen is empty\. Pi may have no model/,
  );
});

test("other statuses get no details and no screen read", () => {
  let reads = 0;
  assert.equal(
    blockedDetails("claude", "working", { kind: "herdr" }, () => {
      reads += 1;
      return SCREEN;
    }),
    "",
  );
  assert.equal(reads, 0);
});
