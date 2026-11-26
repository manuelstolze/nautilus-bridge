import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdtemp, mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { readRepositories, readRepository, type GitOptions, type GitRunner } from "../../../src/stations/lookout/readers.ts";

function runGit(command: string, args: string[], options: GitOptions) {
  const result = spawnSync(command, args, {
    cwd: options.cwd,
    env: options.env,
    timeout: options.timeoutMs,
    encoding: "utf8",
  });
  return {
    code: result.status ?? 1,
    stdout: result.stdout ?? "",
    stderr: result.error ? `${result.stderr ?? ""}${result.error.message}` : result.stderr ?? "",
  };
}

function git(args: string[], cwd?: string): string {
  const result = spawnSync("git", args, {
    cwd,
    encoding: "utf8",
    env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
  });
  assert.equal(result.status, 0, `${args.join(" ")}\n${result.stderr}`);
  return result.stdout.trim();
}

async function makeRepository(directory: string): Promise<string> {
  const repository = join(directory, "project");
  await mkdir(repository, { recursive: true });
  git(["init", "-b", "main", repository]);
  await writeFile(join(repository, "README.md"), "main branch README\n");
  await writeFile(join(repository, "CONTRIBUTING.md"), "Contribution guide\n");
  await writeFile(join(repository, "AGENTS.md"), "Instructions without a skills heading\n");
  await mkdir(join(repository, "docs", "adr"), { recursive: true });
  await writeFile(join(repository, "docs", "adr", "0001.md"), "Decision\n");
  git(["-C", repository, "add", "."]);
  git(["-C", repository, "-c", "user.name=Readiness Test", "-c", "user.email=readiness@example.test", "commit", "-m", "initial"]);
  return repository;
}

function contents(result: Awaited<ReturnType<typeof readRepository>>) {
  assert.equal(result.kind, "read");
  if (result.kind !== "read") throw new Error("expected repository contents");
  return result.contents;
}

test("remote reads use a temporary blob-less clone and leave a local checkout unchanged", async () => {
  const directory = await mkdtemp(join(tmpdir(), "readiness-reader-test-"));
  try {
    const seed = await makeRepository(directory);
    const bare = join(directory, "remote.git");
    git(["clone", "--bare", seed, bare]);
    git(["--git-dir", bare, "symbolic-ref", "HEAD", "refs/heads/main"]);
    const checkout = join(directory, "checkout");
    git(["clone", bare, checkout]);
    git(["-C", checkout, "checkout", "-b", "other"]);
    await writeFile(join(checkout, "README.md"), "other branch working file\n");
    await writeFile(join(checkout, "CONTRIBUTING.md"), "staged local change\n");
    git(["-C", checkout, "add", "CONTRIBUTING.md"]);
    await writeFile(join(checkout, "untracked.txt"), "untracked local file\n");

    const snapshot = async () => JSON.stringify({
      head: git(["-C", checkout, "rev-parse", "HEAD"]),
      refs: git(["-C", checkout, "for-each-ref", "--format=%(refname) %(objectname)"]),
      index: git(["-C", checkout, "ls-files", "--stage"]),
      status: git(["-C", checkout, "status", "--porcelain=v1", "--untracked-files=all"]),
      readme: await readFile(join(checkout, "README.md"), "utf8"),
      contributing: await readFile(join(checkout, "CONTRIBUTING.md"), "utf8"),
    });
    const before = await snapshot();
    const calls: Array<{ args: string[]; options: GitOptions }> = [];
    const actualGit: GitRunner = async (command, args, options) => {
      calls.push({ args, options });
      return runGit(command, args, options);
    };
    const result = await readRepository({
      id: "demo",
      remote: bare,
      "default-branch": "main",
      local_path: checkout,
      local_path_status: "ok",
    }, { git: actualGit, temporaryDirectory: directory });
    const after = await snapshot();

    const repositoryContents = contents(result);
    assert.equal(repositoryContents.files.get("README.md"), "main branch README\n");
    assert.deepEqual(repositoryContents.adrFiles, ["docs/adr/0001.md"]);
    assert.equal(after, before);

    const clone = calls.find(({ args }) => args[0] === "clone");
    assert.ok(clone);
    assert.deepEqual(clone.args.slice(0, 8), [
      "clone", "--depth", "1", "--filter=blob:none", "--no-checkout", "--single-branch", "--branch", "main",
    ]);
    const clonePath = clone.args.at(-1);
    assert.ok(clonePath);
    assert.equal(existsSync(join(clonePath, ".git")), false);
    assert.equal(existsSync(join(clonePath, "..")), false);
    assert.equal(clone.options.env.GIT_TERMINAL_PROMPT, "0");
    assert.equal(clone.options.env.GIT_SSH_COMMAND, "ssh -o BatchMode=yes");
    assert.ok(clone.options.timeoutMs <= 60_000 && clone.options.timeoutMs > 0);
    assert.equal(calls.some(({ args }) => args.includes(checkout)), false);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("local reads use the Charts default branch without checkout or fetch", async () => {
  const directory = await mkdtemp(join(tmpdir(), "readiness-local-test-"));
  try {
    const repository = await makeRepository(directory);
    git(["-C", repository, "checkout", "-b", "other"]);
    await writeFile(join(repository, "README.md"), "other branch README\n");
    git(["-C", repository, "-c", "user.name=Readiness Test", "-c", "user.email=readiness@example.test", "commit", "-am", "other branch"]);
    const head = git(["-C", repository, "rev-parse", "HEAD"]);
    const calls: string[][] = [];
    const actualGit: GitRunner = async (command, args, options) => {
      calls.push(args);
      return runGit(command, args, options);
    };

    const result = await readRepository({
      id: "demo",
      local_path: repository,
      local_path_status: "ok",
      "default-branch": "main",
    }, { git: actualGit });

    assert.equal(contents(result).files.get("README.md"), "main branch README\n");
    assert.equal(git(["-C", repository, "rev-parse", "HEAD"]), head);
    assert.ok(calls.every((args) => args[0] === "-C" && args[1] === repository));
    assert.equal(calls.some((args) => args.includes("fetch") || args.includes("checkout")), false);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("local entries without a usable path or Charts default branch are not checked", async () => {
  let calls = 0;
  const git: GitRunner = async () => {
    calls += 1;
    return { code: 0, stdout: "", stderr: "" };
  };

  assert.deepEqual(await readRepository({ id: "no-path" }, { git }), {
    kind: "not checked",
    reason: "no usable local path in Charts",
  });
  assert.deepEqual(await readRepository({ id: "no-branch", local_path: "/work/demo", local_path_status: "ok" }, { git }), {
    kind: "not checked",
    reason: "no default branch in Charts",
  });
  assert.equal(calls, 0);
});

test("remote entries without a Charts branch use the remote default branch", async () => {
  const directory = await mkdtemp(join(tmpdir(), "readiness-default-branch-test-"));
  try {
    const calls: Array<{ args: string[]; options: GitOptions }> = [];
    const fakeGit: GitRunner = async (_command, args, options) => {
      calls.push({ args, options });
      return { code: 0, stdout: "", stderr: "" };
    };
    const result = await readRepository({ id: "demo", remote: "https://example.test/demo.git" }, {
      git: fakeGit,
      temporaryDirectory: directory,
    });

    assert.equal(result.kind, "read");
    const clone = calls.find(({ args }) => args[0] === "clone");
    assert.ok(clone);
    assert.equal(clone.args.includes("--branch"), false);
    assert.equal(clone.options.env.GIT_TERMINAL_PROMPT, "0");
    assert.equal(clone.options.env.GIT_SSH_COMMAND, "ssh -o BatchMode=yes");
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("remote failures report the Git error and disable prompts", async () => {
  const directory = await mkdtemp(join(tmpdir(), "readiness-failed-clone-test-"));
  try {
    let cloneOptions: GitOptions | undefined;
    const fakeGit: GitRunner = async (_command, args, options) => {
      if (args[0] === "clone") {
        cloneOptions = options;
        return { code: 128, stdout: "", stderr: "fatal: deliberate clone failure\n" };
      }
      throw new Error("Git must not read a failed clone");
    };
    const result = await readRepository({ id: "demo", remote: "https://example.test/missing.git" }, {
      git: fakeGit,
      temporaryDirectory: directory,
    });

    assert.deepEqual(result, { kind: "check failed", reason: "fatal: deliberate clone failure" });
    assert.equal(cloneOptions?.env.GIT_TERMINAL_PROMPT, "0");
    assert.equal(cloneOptions?.env.GIT_SSH_COMMAND, "ssh -o BatchMode=yes");
    assert.deepEqual(await readdir(directory), []);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("at most four repository reads run at the same time", async () => {
  const directory = await mkdtemp(join(tmpdir(), "readiness-concurrency-test-"));
  try {
    let activeClones = 0;
    let maximumClones = 0;
    const fakeGit: GitRunner = async (_command, args) => {
      if (args[0] === "clone") {
        activeClones += 1;
        maximumClones = Math.max(maximumClones, activeClones);
        await new Promise((resolve) => setTimeout(resolve, 10));
        activeClones -= 1;
      }
      return { code: 0, stdout: "", stderr: "" };
    };
    const results = await readRepositories(Array.from({ length: 5 }, (_, index) => ({
      id: `repo-${index}`,
      remote: `https://example.test/repo-${index}.git`,
    })), { git: fakeGit, temporaryDirectory: directory });

    assert.equal(results.length, 5);
    assert.equal(maximumClones, 4);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
