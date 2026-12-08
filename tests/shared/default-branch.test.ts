import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, readFile, readdir, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import type { CommandResult, Runner } from "../../src/shared/types.ts";
import { defaultBranchOf, fastForwardDefaultBranch } from "../../src/shared/default-branch.ts";

type RunOptions = Parameters<Runner["run"]>[2];
type Call = { command: string; args: string[]; options?: RunOptions };

class FakeRunner implements Runner {
  readonly calls: Call[] = [];
  private readonly result: CommandResult;

  constructor(result: CommandResult) {
    this.result = result;
  }

  run(command: string, args: string[], options?: RunOptions): CommandResult {
    this.calls.push({ command, args, ...(options ? { options } : {}) });
    return this.result;
  }
}

const REPOSITORY = "/tmp/example-repository";
const HEAD_CALL = {
  command: "git",
  args: ["-C", REPOSITORY, "symbolic-ref", "--short", "refs/remotes/origin/HEAD"],
};

test("defaultBranchOf uses either Charts default-branch spelling", () => {
  for (const chartEntry of [{ default_branch: "develop" }, { "default-branch": "trunk" }]) {
    const runner = new FakeRunner({ code: 1, stdout: "", stderr: "" });
    assert.equal(
      defaultBranchOf(runner, REPOSITORY, chartEntry),
      chartEntry.default_branch ?? chartEntry["default-branch"],
    );
    assert.deepEqual(runner.calls, []);
  }
});

test("defaultBranchOf ignores empty Charts values and uses origin/HEAD", () => {
  const runner = new FakeRunner({ code: 0, stdout: "origin/trunk\n", stderr: "" });

  assert.equal(defaultBranchOf(runner, REPOSITORY, { default_branch: "  ", "default-branch": "" }), "trunk");
  assert.deepEqual(runner.calls, [HEAD_CALL]);
});

test("defaultBranchOf falls back to main when origin/HEAD is unavailable", () => {
  for (const result of [
    { code: 1, stdout: "", stderr: "fatal: ref is not a symbolic ref" },
    { code: 0, stdout: "  \n", stderr: "" },
  ]) {
    const runner = new FakeRunner(result);
    assert.equal(defaultBranchOf(runner, REPOSITORY), "main");
    assert.deepEqual(runner.calls, [HEAD_CALL]);
  }
});

type Fixture = { root: string; repository: string; origin: string; updater: string };
type Intercept = (command: string, args: string[], options?: RunOptions) => CommandResult | undefined;

class GitRunner implements Runner {
  readonly calls: Call[] = [];
  private readonly intercept?: Intercept | undefined;

  constructor(intercept?: Intercept) {
    this.intercept = intercept;
  }

  run(command: string, args: string[], options?: RunOptions): CommandResult {
    this.calls.push({ command, args, ...(options ? { options } : {}) });
    const intercepted = this.intercept?.(command, args, options);
    if (intercepted) return intercepted;
    const result = spawnSync(command, args, { encoding: "utf8", timeout: options?.timeoutMs });
    return {
      code: result.status ?? 1,
      stdout: result.stdout ?? "",
      stderr: result.stderr || result.error?.message || "",
    };
  }
}

function command(cwd: string, ...args: string[]): CommandResult {
  const result = spawnSync("git", ["-C", cwd, ...args], { encoding: "utf8" });
  const output = {
    code: result.status ?? 1,
    stdout: result.stdout ?? "",
    stderr: result.stderr || result.error?.message || "",
  };
  assert.equal(output.code, 0, `git ${args.join(" ")} failed: ${output.stderr}`);
  return output;
}

async function fixture(): Promise<Fixture> {
  const root = await mkdtemp(join(tmpdir(), "bridge-default-branch-"));
  const repository = join(root, "main-checkout");
  const origin = join(root, "origin.git");
  const updater = join(root, "updater");
  const bare = spawnSync("git", ["init", "--bare", "--initial-branch=main", origin], { encoding: "utf8" });
  assert.equal(bare.status, 0, bare.stderr);
  const init = spawnSync("git", ["init", "--initial-branch=main", repository], { encoding: "utf8" });
  assert.equal(init.status, 0, init.stderr);
  command(repository, "config", "user.name", "Bridge test");
  command(repository, "config", "user.email", "bridge-test@example.invalid");
  await writeFile(join(repository, "tracked.txt"), "base\n");
  command(repository, "add", "tracked.txt");
  command(repository, "commit", "-m", "initial");
  command(repository, "remote", "add", "origin", origin);
  command(repository, "push", "-u", "origin", "main");
  command(repository, "fetch", "origin");
  const clone = spawnSync("git", ["clone", origin, updater], { encoding: "utf8" });
  assert.equal(clone.status, 0, clone.stderr);
  command(updater, "config", "user.name", "Bridge test");
  command(updater, "config", "user.email", "bridge-test@example.invalid");
  return { root, repository, origin, updater };
}

async function removeFixture(value: Fixture): Promise<void> {
  await rm(value.root, { recursive: true, force: true });
}

async function advanceRemote(value: Fixture, updates: Record<string, string>): Promise<void> {
  for (const [path, content] of Object.entries(updates)) {
    await writeFile(join(value.updater, path), content);
  }
  command(value.updater, "add", "-A");
  command(value.updater, "commit", "-m", "advance remote");
  command(value.updater, "push", "origin", "main");
}

async function snapshot(value: Fixture): Promise<unknown> {
  const files: Record<string, string> = {};
  for (const entry of (await readdir(value.repository, { withFileTypes: true })).sort((a, b) =>
    a.name.localeCompare(b.name),
  )) {
    if (entry.isFile()) files[entry.name] = await readFile(join(value.repository, entry.name), "utf8");
  }
  const localMain = spawnSync("git", ["-C", value.repository, "rev-parse", "--verify", "--quiet", "refs/heads/main"], {
    encoding: "utf8",
  });
  return {
    head: command(value.repository, "rev-parse", "HEAD").stdout.trim(),
    currentBranch: command(value.repository, "branch", "--show-current").stdout.trim(),
    localMain: localMain.status === 0 ? localMain.stdout.trim() : null,
    status: command(value.repository, "status", "--porcelain", "--untracked-files=all").stdout,
    files,
  };
}

function fastForwardRunner(intercept?: Intercept): GitRunner {
  return new GitRunner(intercept);
}

async function withFixture(run: (value: Fixture) => Promise<void>): Promise<void> {
  const value = await fixture();
  try {
    await run(value);
  } finally {
    await removeFixture(value);
  }
}

test("fastForwardDefaultBranch updates a behind branch that is not checked out", async () => {
  await withFixture(async (value) => {
    command(value.repository, "switch", "-c", "work");
    await advanceRemote(value, { "tracked.txt": "base\nremote\n" });
    const runner = fastForwardRunner();

    assert.equal(fastForwardDefaultBranch(runner, value.repository, "main", false), undefined);
    assert.equal(
      command(value.repository, "rev-parse", "refs/heads/main").stdout.trim(),
      command(value.repository, "rev-parse", "refs/remotes/origin/main").stdout.trim(),
    );
    assert.equal(command(value.repository, "branch", "--show-current").stdout.trim(), "work");
    assert.equal(
      runner.calls.some((call) => call.args.includes("update-ref")),
      true,
    );
  });
});

test("fastForwardDefaultBranch fast-forwards a clean checked-out branch and its files", async () => {
  await withFixture(async (value) => {
    await advanceRemote(value, { "tracked.txt": "base\nremote\n" });
    const runner = fastForwardRunner();

    assert.equal(fastForwardDefaultBranch(runner, value.repository, "main", false), undefined);
    assert.equal(
      command(value.repository, "rev-parse", "HEAD").stdout.trim(),
      command(value.repository, "rev-parse", "refs/remotes/origin/main").stdout.trim(),
    );
    assert.equal(await readFile(join(value.repository, "tracked.txt"), "utf8"), "base\nremote\n");
    assert.equal(
      runner.calls.some((call) => call.args.includes("merge") && call.args.includes("--ff-only")),
      true,
    );
  });
});

test("fastForwardDefaultBranch uses an existing fetch without fetching again", async () => {
  await withFixture(async (value) => {
    await advanceRemote(value, { "tracked.txt": "base\nremote\n" });
    command(value.repository, "fetch", "origin", "refs/heads/main:refs/remotes/origin/main");
    const runner = fastForwardRunner();

    assert.equal(fastForwardDefaultBranch(runner, value.repository, "main", true), undefined);
    assert.equal(
      runner.calls.some((call) => call.args.includes("ls-remote") || call.args.includes("fetch")),
      false,
    );
  });
});

test("fastForwardDefaultBranch keeps the branch when there is no origin", async () => {
  await withFixture(async (value) => {
    command(value.repository, "remote", "remove", "origin");
    const before = await snapshot(value);

    assert.equal(
      fastForwardDefaultBranch(fastForwardRunner(), value.repository, "main", false),
      "kept local main: the repository has no origin remote",
    );
    assert.deepEqual(await snapshot(value), before);
  });
});

test("fastForwardDefaultBranch keeps the branch when origin has no matching branch", async () => {
  await withFixture(async (value) => {
    command(value.origin, "update-ref", "-d", "refs/heads/main");
    const before = await snapshot(value);

    assert.equal(
      fastForwardDefaultBranch(fastForwardRunner(), value.repository, "main", false),
      "kept local main: origin has no branch main",
    );
    assert.deepEqual(await snapshot(value), before);
  });
});

test("fastForwardDefaultBranch keeps the branch after a fetch failure and strips credentials", async () => {
  await withFixture(async (value) => {
    await advanceRemote(value, { "tracked.txt": "base\nremote\n" });
    const before = await snapshot(value);
    const runner = fastForwardRunner((commandName, args) =>
      commandName === "git" && args.includes("fetch")
        ? { code: 128, stdout: "", stderr: "fatal: https://user:secret@example.invalid/repo.git unavailable" }
        : undefined,
    );

    assert.equal(
      fastForwardDefaultBranch(runner, value.repository, "main", false),
      "kept local main: could not fetch main from origin: fatal: https://example.invalid/repo.git unavailable",
    );
    assert.deepEqual(await snapshot(value), before);
    assert.equal(runner.calls.find((call) => call.args.includes("fetch"))?.options?.timeoutMs, 60_000);
  });
});

test("fastForwardDefaultBranch turns a fetch timeout into a warning", async () => {
  await withFixture(async (value) => {
    await advanceRemote(value, { "tracked.txt": "base\nremote\n" });
    const before = await snapshot(value);
    const runner = fastForwardRunner((commandName, args) =>
      commandName === "git" && args.includes("ls-remote")
        ? { code: 1, stdout: "", stderr: "spawnSync git ETIMEDOUT" }
        : undefined,
    );

    assert.equal(
      fastForwardDefaultBranch(runner, value.repository, "main", false),
      "kept local main: could not fetch main from origin: spawnSync git ETIMEDOUT",
    );
    assert.deepEqual(await snapshot(value), before);
    assert.equal(runner.calls.find((call) => call.args.includes("ls-remote"))?.options?.timeoutMs, 60_000);
  });
});

function lockFailure(): CommandResult {
  return {
    code: 1,
    stdout: "",
    stderr: "error: cannot lock ref 'refs/remotes/origin/main': is at 5d6e7f8 but expected 1a2b3c4",
  };
}

function recordingSleeper(): { sleep: (milliseconds: number) => void; pauses: number[] } {
  const pauses: number[] = [];
  return { sleep: (milliseconds) => pauses.push(milliseconds), pauses };
}

test("fastForwardDefaultBranch fast-forwards after a lock failure when another fetch already moved the ref", async () => {
  await withFixture(async (value) => {
    await advanceRemote(value, { "tracked.txt": "base\nremote\n" });
    let fetches = 0;
    const runner = fastForwardRunner((commandName, args) => {
      if (commandName !== "git" || !args.includes("fetch") || fetches++ > 0) return undefined;
      // Another process wins the race and writes the same commit.
      command(value.repository, "fetch", "origin", "refs/heads/main:refs/remotes/origin/main");
      return lockFailure();
    });
    const { sleep, pauses } = recordingSleeper();

    assert.equal(fastForwardDefaultBranch(runner, value.repository, "main", false, sleep), undefined);
    assert.equal(
      command(value.repository, "rev-parse", "HEAD").stdout.trim(),
      command(value.repository, "rev-parse", "refs/remotes/origin/main").stdout.trim(),
    );
    assert.equal(await readFile(join(value.repository, "tracked.txt"), "utf8"), "base\nremote\n");
    assert.equal(fetches, 1);
    assert.deepEqual(pauses, []);
  });
});

test("fastForwardDefaultBranch fast-forwards after a lock failure when the single retry succeeds", async () => {
  await withFixture(async (value) => {
    await advanceRemote(value, { "tracked.txt": "base\nremote\n" });
    let fetches = 0;
    const runner = fastForwardRunner((commandName, args) =>
      commandName === "git" && args.includes("fetch") && fetches++ === 0 ? lockFailure() : undefined,
    );
    const { sleep, pauses } = recordingSleeper();

    assert.equal(fastForwardDefaultBranch(runner, value.repository, "main", false, sleep), undefined);
    assert.equal(
      command(value.repository, "rev-parse", "HEAD").stdout.trim(),
      command(value.repository, "rev-parse", "refs/remotes/origin/main").stdout.trim(),
    );
    assert.equal(fetches, 2);
    assert.deepEqual(pauses, [1_000]);
  });
});

test("fastForwardDefaultBranch neither retries nor sleeps after an auth failure or a fetch timeout", async () => {
  for (const failure of [
    { code: 128, stdout: "", stderr: "fatal: Authentication failed for 'https://example.invalid/repo.git'" },
    { code: 1, stdout: "", stderr: "spawnSync git ETIMEDOUT" },
  ]) {
    await withFixture(async (value) => {
      await advanceRemote(value, { "tracked.txt": "base\nremote\n" });
      const before = await snapshot(value);
      const runner = fastForwardRunner((commandName, args) =>
        commandName === "git" && args.includes("fetch") ? failure : undefined,
      );
      const { sleep, pauses } = recordingSleeper();

      assert.equal(
        fastForwardDefaultBranch(runner, value.repository, "main", false, sleep),
        `kept local main: could not fetch main from origin: ${failure.stderr}`,
      );
      assert.deepEqual(await snapshot(value), before);
      assert.equal(runner.calls.filter((call) => call.args.includes("fetch")).length, 1);
      assert.deepEqual(pauses, []);
    });
  }
});

test("fastForwardDefaultBranch keeps the branch when no local branch exists", async () => {
  await withFixture(async (value) => {
    command(value.repository, "switch", "-c", "work");
    command(value.repository, "branch", "-D", "main");
    const before = await snapshot(value);

    assert.equal(
      fastForwardDefaultBranch(fastForwardRunner(), value.repository, "main", false),
      "kept local main: there is no local main",
    );
    assert.deepEqual(await snapshot(value), before);
  });
});

test("fastForwardDefaultBranch keeps a branch with commits missing from origin", async () => {
  await withFixture(async (value) => {
    await writeFile(join(value.repository, "tracked.txt"), "local\n");
    command(value.repository, "commit", "-am", "local commit");
    await advanceRemote(value, { "tracked.txt": "remote\n" });
    const before = await snapshot(value);

    assert.equal(
      fastForwardDefaultBranch(fastForwardRunner(), value.repository, "main", false),
      "kept local main: it has commits that origin/main does not contain",
    );
    assert.deepEqual(await snapshot(value), before);
  });
});

test("fastForwardDefaultBranch keeps a dirty checked-out branch", async () => {
  await withFixture(async (value) => {
    await writeFile(join(value.repository, "tracked.txt"), "local edit\n");
    await advanceRemote(value, { "tracked.txt": "base\nremote\n" });
    const before = await snapshot(value);

    assert.equal(
      fastForwardDefaultBranch(fastForwardRunner(), value.repository, "main", false),
      "kept local main: the main checkout has uncommitted changes",
    );
    assert.deepEqual(await snapshot(value), before);
  });
});

test("fastForwardDefaultBranch keeps a branch checked out in another worktree", async () => {
  await withFixture(async (value) => {
    command(value.repository, "switch", "-c", "work");
    const linked = join(value.root, "linked-worktree");
    command(value.repository, "worktree", "add", linked, "main");
    const resolvedLinked = await realpath(linked);
    await advanceRemote(value, { "tracked.txt": "base\nremote\n" });
    const before = await snapshot(value);

    assert.equal(
      fastForwardDefaultBranch(fastForwardRunner(), value.repository, "main", false),
      `kept local main: it is checked out in ${resolvedLinked}`,
    );
    assert.deepEqual(await snapshot(value), before);
    assert.equal(
      command(linked, "rev-parse", "HEAD").stdout.trim(),
      command(value.repository, "rev-parse", "refs/heads/main").stdout.trim(),
    );
  });
});

test("fastForwardDefaultBranch keeps a checked-out branch when an untracked file blocks the update", async () => {
  await withFixture(async (value) => {
    await advanceRemote(value, { "new-file.txt": "remote\n" });
    await writeFile(join(value.repository, "new-file.txt"), "local untracked\n");
    const before = await snapshot(value);

    assert.match(
      fastForwardDefaultBranch(fastForwardRunner(), value.repository, "main", false) ?? "",
      /^kept local main: git refused the fast-forward:/,
    );
    assert.deepEqual(await snapshot(value), before);
  });
});

test("fastForwardDefaultBranch turns a thrown runner error into one warning", () => {
  const runner: Runner = {
    run() {
      throw new Error("fatal: https://user:secret@example.invalid/repo.git unavailable");
    },
  };

  assert.equal(
    fastForwardDefaultBranch(runner, REPOSITORY, "main", false),
    "kept local main: could not update from origin: fatal: https://example.invalid/repo.git unavailable",
  );
});
