import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import type { CommandResult, ModuleDiscovery, Runner } from "../../../src/shared/types.ts";
import { findRepository } from "../../../src/shared/repository.ts";
import {
  baseCommitExists,
  invalidBranchName,
  repositoryHasCommits,
  resolveBase,
} from "../../../src/stations/helm/repository.ts";

type RunOptions = Parameters<Runner["run"]>[2];
type Call = { command: string; args: string[]; options?: RunOptions };

class FakeRunner implements Runner {
  readonly calls: Call[] = [];

  private readonly results: CommandResult[];

  constructor(results: CommandResult[]) {
    this.results = results;
  }

  run(command: string, args: string[], options?: RunOptions): CommandResult {
    this.calls.push({ command, args, ...(options ? { options } : {}) });
    const result = this.results.shift();
    assert.ok(result, `unexpected command: ${command} ${args.join(" ")}`);
    return result;
  }
}

const REPOSITORY = "/tmp/example-repository";
const BASE = "main";
const TIMEOUT = { timeoutMs: 60_000 };
const REPOSITORY_ROOT = { command: "git", args: ["-C", "/tmp", "rev-parse", "--show-toplevel"] };

function modules(chartsAvailable: boolean): ModuleDiscovery {
  return {
    logbook: { command: "logbook", args: [], available: false, overridden: false },
    charts: { command: "charts", args: [], available: chartsAvailable, overridden: false },
    lookout: { command: "lookout", args: [], available: false, overridden: false },
  };
}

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

test("findRepository returns the resolved ticket key from its Charts lookup", () => {
  const runner = new FakeRunner([
    {
      code: 0,
      stdout: JSON.stringify({
        local_path: "/tmp",
        local_path_status: "ok",
        resolved_ticket_key: "ABC",
        default_branch: "develop",
      }),
      stderr: "",
    },
    { code: 0, stdout: "/tmp\n", stderr: "" },
  ]);

  assert.deepEqual(findRepository(runner, modules(true), "sample", undefined), {
    ok: true,
    path: "/tmp",
    ticketKey: "ABC",
    defaultBranch: "develop",
  });
  assert.deepEqual(runner.calls, [{ command: "charts", args: ["show", "sample", "--json"] }, REPOSITORY_ROOT]);
});

test("findRepository keeps a typed Charts error when no path can replace it", () => {
  const runner = new FakeRunner([
    {
      code: 1,
      stdout: JSON.stringify({
        error: { code: "charts-error", message: "Charts is down", details: { repository: "sample" } },
      }),
      stderr: "",
    },
  ]);

  assert.deepEqual(findRepository(runner, modules(true), "sample", undefined), {
    ok: false,
    error: "charts show failed: Charts is down Pass --repo-path <path> to set it.",
    failure: {
      code: "charts-error",
      category: "external",
      message: "Charts is down",
      details: { repository: "sample" },
    },
  });
  assert.deepEqual(runner.calls, [{ command: "charts", args: ["show", "sample", "--json"] }]);
});

test("findRepository returns no ticket key when Charts is unavailable", () => {
  const runner = new FakeRunner([
    { code: 0, stdout: "/tmp\n", stderr: "" },
    { code: 0, stdout: "origin/trunk\n", stderr: "" },
  ]);

  assert.deepEqual(findRepository(runner, modules(false), "sample", "/tmp"), {
    ok: true,
    path: "/tmp",
    ticketKey: null,
    defaultBranch: "trunk",
  });
  assert.deepEqual(runner.calls, [
    REPOSITORY_ROOT,
    {
      command: "git",
      args: ["-C", "/tmp", "symbolic-ref", "--short", "refs/remotes/origin/HEAD"],
    },
  ]);
});

test("findRepository returns no ticket key for an unlisted repository or Charts error", () => {
  for (const chartResult of [
    { code: 1, stdout: "unknown entry ID: sample", stderr: "" },
    { code: 1, stdout: "", stderr: "Charts unavailable" },
  ]) {
    const runner = new FakeRunner([
      chartResult,
      { code: 0, stdout: "/tmp\n", stderr: "" },
      { code: 1, stdout: "", stderr: "no origin/HEAD" },
    ]);

    assert.deepEqual(findRepository(runner, modules(true), "sample", "/tmp"), {
      ok: true,
      path: "/tmp",
      ticketKey: null,
      defaultBranch: "main",
    });
    assert.deepEqual(runner.calls, [
      { command: "charts", args: ["show", "sample", "--json"] },
      REPOSITORY_ROOT,
      { command: "git", args: ["-C", "/tmp", "symbolic-ref", "--short", "refs/remotes/origin/HEAD"] },
    ]);
  }
});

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
  const runner = new FakeRunner([
    {
      code: 128,
      stdout: "",
      stderr: "fatal: Authentication failed for 'https://user:secret@example.test/demo.git'",
    },
  ]);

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
      assert.equal(
        result.error,
        `Could not fetch ${BASE} from origin in ${REPOSITORY}: spawnSync git ETIMEDOUT. Nothing was delegated.`,
      );
    }
    assert.equal(
      runner.calls.every((call) => call.options?.timeoutMs === 60_000),
      true,
    );
  }
});

const REMOTE_COMMIT = "5d6e7f8a9b0c1d2e3f405162738495a6b7c8d9e0";
const OTHER_COMMIT = "1a2b3c4d5e6f708192a3b4c5d6e7f8091a2b3c4d";
const LS_REMOTE: CommandResult = { code: 0, stdout: `${REMOTE_COMMIT}\trefs/heads/main\n`, stderr: "" };
const LOCK_FAILURE: CommandResult = {
  code: 1,
  stdout: "",
  stderr: `error: cannot lock ref 'refs/remotes/origin/main': is at ${REMOTE_COMMIT} but expected ${OTHER_COMMIT}`,
};

function refCheckCall(): Call {
  return {
    command: "git",
    args: ["-C", REPOSITORY, "rev-parse", "--verify", "--quiet", "refs/remotes/origin/main"],
  };
}

function ref(commit: string): CommandResult {
  return { code: 0, stdout: `${commit}\n`, stderr: "" };
}

function sleeper(): { sleep: (milliseconds: number) => void; pauses: number[] } {
  const pauses: number[] = [];
  return { sleep: (milliseconds) => pauses.push(milliseconds), pauses };
}

test("resolveBase accepts a lock failure without a second fetch when the ref names the ls-remote commit", () => {
  const runner = new FakeRunner([LS_REMOTE, LOCK_FAILURE, ref(REMOTE_COMMIT)]);
  const { sleep, pauses } = sleeper();

  assert.deepEqual(resolveBase(runner, REPOSITORY, BASE, true, sleep), { ok: true, ref: "origin/main" });
  assert.deepEqual(runner.calls, [lsRemoteCall(), fetchCall(), refCheckCall()]);
  assert.deepEqual(pauses, []);
});

test("resolveBase sleeps once and fetches again after a lock failure when the ref does not match", () => {
  const runner = new FakeRunner([LS_REMOTE, LOCK_FAILURE, ref(OTHER_COMMIT), { code: 0, stdout: "", stderr: "" }]);
  const { sleep, pauses } = sleeper();

  assert.deepEqual(resolveBase(runner, REPOSITORY, BASE, true, sleep), { ok: true, ref: "origin/main" });
  assert.deepEqual(runner.calls, [lsRemoteCall(), fetchCall(), refCheckCall(), fetchCall()]);
  assert.deepEqual(pauses, [1_000]);
});

test("resolveBase reports the retry's Git error unchanged after two failed fetches", () => {
  const retryFailure = { code: 1, stdout: "", stderr: "error: cannot lock ref 'refs/remotes/origin/main': retry" };
  const runner = new FakeRunner([LS_REMOTE, LOCK_FAILURE, ref(OTHER_COMMIT), retryFailure, ref(OTHER_COMMIT)]);
  const { sleep, pauses } = sleeper();

  assert.deepEqual(resolveBase(runner, REPOSITORY, BASE, true, sleep), {
    ok: false,
    error: `Could not fetch ${BASE} from origin in ${REPOSITORY}: error: cannot lock ref 'refs/remotes/origin/main': retry. Nothing was delegated.`,
  });
  assert.equal(runner.calls.filter((call) => call.args.includes("fetch")).length, 2);
  assert.deepEqual(pauses, [1_000]);
});

test("resolveBase does not retry or sleep after another fetch failure or a timeout", () => {
  for (const failure of [
    { code: 128, stdout: "", stderr: "fatal: Could not read from remote repository." },
    { code: 1, stdout: "", stderr: "spawnSync git ETIMEDOUT" },
  ]) {
    const runner = new FakeRunner([LS_REMOTE, failure, ref(OTHER_COMMIT)]);
    const { sleep, pauses } = sleeper();

    assert.deepEqual(resolveBase(runner, REPOSITORY, BASE, true, sleep), {
      ok: false,
      error: `Could not fetch ${BASE} from origin in ${REPOSITORY}: ${failure.stderr}. Nothing was delegated.`,
    });
    assert.deepEqual(runner.calls, [lsRemoteCall(), fetchCall(), refCheckCall()]);
    assert.deepEqual(pauses, []);
  }
});

class GitRunner implements Runner {
  readonly calls: Call[] = [];

  run(command: string, args: string[], options?: RunOptions): CommandResult {
    this.calls.push({ command, args, ...(options ? { options } : {}) });
    const result = spawnSync(command, args, { encoding: "utf8", timeout: options?.timeoutMs });
    return {
      code: result.status ?? 1,
      stdout: result.stdout ?? "",
      stderr: result.stderr || result.error?.message || "",
    };
  }
}

function git(cwd: string, ...args: string[]): string {
  const result = spawnSync("git", ["-C", cwd, ...args], { encoding: "utf8" });
  assert.equal(result.status, 0, `git ${args.join(" ")} failed: ${result.stderr}`);
  return result.stdout.trim();
}

test("invalidBranchName refuses names Git refuses and accepts a valid branch", () => {
  const runner = new GitRunner();

  for (const branch of ["bad..name", "@{-1}", "-x"]) {
    assert.equal(invalidBranchName(runner, branch), true, branch);
  }
  assert.equal(invalidBranchName(runner, "feat/ABC-0001-slug"), false);
});

test("invalidBranchName checks the literal name as refs/heads/<branch>", () => {
  const runner = new GitRunner();

  invalidBranchName(runner, "feat/ABC-0001-slug");

  assert.deepEqual(runner.calls, [{ command: "git", args: ["check-ref-format", "refs/heads/feat/ABC-0001-slug"] }]);
});

test("invalidBranchName refuses a leading dash or @{ without running Git", () => {
  const runner = new FakeRunner([]);

  assert.equal(invalidBranchName(runner, "-x"), true);
  assert.equal(invalidBranchName(runner, "@{-1}"), true);
  assert.deepEqual(runner.calls, []);
});

test("baseCommitExists accepts each form of an existing base and refuses an unknown name", async () => {
  const root = await mkdtemp(join(tmpdir(), "bridge-base-commit-"));
  try {
    const upstream = join(root, "upstream");
    const repository = join(root, "repository");
    const init = spawnSync("git", ["init", "--initial-branch=main", upstream], { encoding: "utf8" });
    assert.equal(init.status, 0, init.stderr);
    git(
      upstream,
      "-c",
      "user.name=Bridge test",
      "-c",
      "user.email=bridge-test@example.invalid",
      "commit",
      "--allow-empty",
      "-m",
      "initial",
    );
    const clone = spawnSync("git", ["clone", upstream, repository], { encoding: "utf8" });
    assert.equal(clone.status, 0, clone.stderr);
    git(repository, "branch", "local-only");
    git(repository, "tag", "v1");
    const hash = git(repository, "rev-parse", "HEAD");
    const runner = new GitRunner();

    for (const ref of ["origin/main", "local-only", "v1", hash]) {
      assert.equal(baseCommitExists(runner, repository, ref), true, ref);
    }
    assert.equal(baseCommitExists(runner, repository, "mian"), false);
    assert.deepEqual(runner.calls.at(-1), {
      command: "git",
      args: ["-C", repository, "rev-parse", "--verify", "--quiet", "mian^{commit}"],
    });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("repositoryHasCommits is false for a new repository and true after its first commit", async () => {
  const root = await mkdtemp(join(tmpdir(), "bridge-has-commits-"));
  try {
    const init = spawnSync("git", ["init", "--initial-branch=main", root], { encoding: "utf8" });
    assert.equal(init.status, 0, init.stderr);
    const runner = new GitRunner();

    assert.equal(repositoryHasCommits(runner, root), false);
    assert.deepEqual(runner.calls.at(-1), {
      command: "git",
      args: ["-C", root, "rev-list", "-n", "1", "--all"],
    });

    git(
      root,
      "-c",
      "user.name=Bridge test",
      "-c",
      "user.email=bridge-test@example.invalid",
      "commit",
      "--allow-empty",
      "-m",
      "initial",
    );
    assert.equal(repositoryHasCommits(runner, root), true);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("repositoryHasCommits counts a failed rev-list as having commits", () => {
  const runner = new FakeRunner([{ code: 128, stdout: "", stderr: "fatal: not a git repository" }]);

  assert.equal(repositoryHasCommits(runner, REPOSITORY), true);
});
