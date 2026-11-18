import assert from "node:assert/strict";
import test from "node:test";
import type { CommandResult, Runner } from "../../../src/shared/types.ts";
import { resolveBase } from "../../../src/stations/helm/repository.ts";

type RunOptions = Parameters<Runner["run"]>[2];
type Call = { command: string; args: string[]; options: RunOptions };

class FakeRunner implements Runner {
  readonly calls: Call[] = [];

  constructor(private readonly results: CommandResult[]) {}

  run(command: string, args: string[], options?: RunOptions): CommandResult {
    this.calls.push({ command, args, options });
    const result = this.results.shift();
    assert.ok(result, `unexpected command: ${command} ${args.join(" ")}`);
    return result;
  }
}

const REPOSITORY = "/tmp/example-repository";
const BASE = "main";
const TIMEOUT = { timeoutMs: 60_000 };

function lsRemoteCall(): Call {
  return {
    command: "git",
    args: ["-C", REPOSITORY, "ls-remote", "--exit-code", "--heads", "origin", `refs/heads/${BASE}`],
    options: TIMEOUT,
  };
}

function fetchCall(): Call {
  return {
    command: "git",
    args: ["-C", REPOSITORY, "fetch", "origin", "refs/heads/main:refs/remotes/origin/main"],
    options: TIMEOUT,
  };
}

test("resolveBase keeps the given base without origin and runs no Git command", () => {
  const runner = new FakeRunner([]);

  assert.deepEqual(resolveBase(runner, REPOSITORY, BASE, false), { ok: true, ref: BASE });
  assert.deepEqual(runner.calls, []);
});

test("resolveBase keeps the given base when the remote has no matching branch", () => {
  const runner = new FakeRunner([{ code: 2, stdout: "", stderr: "" }]);

  assert.deepEqual(resolveBase(runner, REPOSITORY, BASE, true), { ok: true, ref: BASE });
  assert.deepEqual(runner.calls, [lsRemoteCall()]);
});

test("resolveBase fetches the matching remote branch and returns its tracking ref", () => {
  const runner = new FakeRunner([
    { code: 0, stdout: "abc123\trefs/heads/main\n", stderr: "" },
    { code: 0, stdout: "", stderr: "" },
  ]);

  assert.deepEqual(resolveBase(runner, REPOSITORY, BASE, true), { ok: true, ref: "origin/main" });
  assert.deepEqual(runner.calls, [lsRemoteCall(), fetchCall()]);
});

test("resolveBase reports an ls-remote failure with the repository, base, and Git error", () => {
  const runner = new FakeRunner([{ code: 128, stdout: "", stderr: "fatal: remote unavailable" }]);

  assert.deepEqual(resolveBase(runner, REPOSITORY, BASE, true), {
    ok: false,
    error: `Could not fetch ${BASE} from origin in ${REPOSITORY}: fatal: remote unavailable. Nothing was delegated.`,
  });
  assert.deepEqual(runner.calls, [lsRemoteCall()]);
});

test("resolveBase reports a fetch failure with the repository, base, and Git error", () => {
  const runner = new FakeRunner([
    { code: 0, stdout: "abc123\trefs/heads/main\n", stderr: "" },
    { code: 1, stdout: "", stderr: "fatal: fetch refused" },
  ]);

  assert.deepEqual(resolveBase(runner, REPOSITORY, BASE, true), {
    ok: false,
    error: `Could not fetch ${BASE} from origin in ${REPOSITORY}: fatal: fetch refused. Nothing was delegated.`,
  });
  assert.deepEqual(runner.calls, [lsRemoteCall(), fetchCall()]);
});

test("resolveBase removes credentials from Git errors", () => {
  const runner = new FakeRunner([{
    code: 128,
    stdout: "",
    stderr: "fatal: Authentication failed for 'https://user:secret@example.test/demo.git'",
  }]);

  const result = resolveBase(runner, REPOSITORY, BASE, true);

  assert.deepEqual(result, {
    ok: false,
    error: `Could not fetch ${BASE} from origin in ${REPOSITORY}: fatal: Authentication failed for 'https://example.test/demo.git'. Nothing was delegated.`,
  });
});

test("resolveBase reports a timeout from either Git call as a failure", () => {
  for (const results of [
    [{ code: 1, stdout: "", stderr: "spawnSync git ETIMEDOUT" }],
    [
      { code: 0, stdout: "abc123\trefs/heads/main\n", stderr: "" },
      { code: 1, stdout: "", stderr: "spawnSync git ETIMEDOUT" },
    ],
  ]) {
    const runner = new FakeRunner(results);
    const result = resolveBase(runner, REPOSITORY, BASE, true);

    assert.equal(result.ok, false);
    if (!result.ok) {
      assert.equal(result.error, `Could not fetch ${BASE} from origin in ${REPOSITORY}: spawnSync git ETIMEDOUT. Nothing was delegated.`);
    }
    assert.equal(runner.calls.every((call) => call.options?.timeoutMs === 60_000), true);
  }
});
