import assert from "node:assert/strict";
import test from "node:test";
import type { CommandResult, Runner } from "../../../src/shared/types.ts";
import {
  commitsAfter,
  ensureRepositoryWorkspace,
  fetchCommit,
  findRepository,
  hasOrigin,
  hasUncommittedWork,
  HerdrUnavailableError,
  listWorktrees,
  refreshRemoteRefs,
  removeWorktree,
  WorktreeError,
  type WorktreeCache,
} from "../../../src/stations/helm/worktree.ts";
import { InMemoryHerdr } from "./in-memory-herdr.ts";

const REPOSITORY = "/repositories/demo";
const BRANCH = "feat/NBR-0006-sample";
const PATH = "/worktrees/feat-NBR-0006-sample";
const SHA = "0123456789abcdef0123456789abcdef01234567";
const TIMEOUT = 60_000;

const ok = (stdout = ""): CommandResult => ({ code: 0, stdout, stderr: "" });
const failed = (stderr: string, code = 1): CommandResult => ({ code, stdout: "", stderr });

// Herdr commands go to the in-memory Herdr; Git commands get the next queued
// answer for their subcommand, then the answer that `git` gives for it, or
// succeed with no output.
class Machine implements Runner {
  readonly herdr = new InMemoryHerdr(() => 0);
  readonly git = new Map<string, CommandResult>();
  readonly gitSequences = new Map<string, CommandResult[]>();
  readonly gitCalls: Array<{ args: string[]; timeoutMs?: number | undefined }> = [];

  run(command: string, args: string[], options?: { timeoutMs?: number }): CommandResult {
    if (command !== "git") return this.herdr.run(command, args);
    this.gitCalls.push({ args, timeoutMs: options?.timeoutMs });
    return this.gitSequences.get(args[2])?.shift() ?? this.git.get(args[2]) ?? ok();
  }

  gitCommands(): string[] {
    return this.gitCalls.map(({ args }) => args.slice(2).join(" "));
  }
}

function cache(): WorktreeCache {
  return { worktrees: new Map() };
}

function machineWithWorktree(): Machine {
  const machine = new Machine();
  const worktree = machine.herdr.addWorktree(BRANCH, PATH, "workspace-7");
  worktree.linked = true;
  worktree.repoRoot = REPOSITORY;
  machine.herdr.addPane(worktree);
  machine.herdr.addWorktree("main", REPOSITORY).linked = false;
  return machine;
}

test("the helm finds a change's worktree and its repository through Herdr", () => {
  const machine = machineWithWorktree();
  const answers = cache();
  assert.equal(findRepository(machine, answers, BRANCH), REPOSITORY);
  assert.equal(findRepository(machine, answers, "feat/other"), undefined);
  assert.deepEqual(listWorktrees(machine, answers, REPOSITORY), [
    { path: PATH, branch: BRANCH, linked: true, workspace: "workspace-7" },
    { path: REPOSITORY, branch: "main", linked: false, workspace: undefined },
  ]);
  // Each answer is asked for once.
  assert.equal(machine.herdr.herdrCalls().filter((args) => args[1] === "list").length, 2);
});

test("the helm reuses a single repository workspace or creates one without focus", () => {
  const machine = new Machine();
  const created = ensureRepositoryWorkspace(machine, REPOSITORY);
  assert.equal(created, "workspace-1");
  assert.deepEqual(machine.herdr.herdrCalls(), [
    ["workspace", "list"],
    ["--version"],
    ["workspace", "create", "--cwd", REPOSITORY, "--no-focus"],
  ]);

  const existing = new Machine();
  existing.herdr.addRepositoryWorkspace("repo-parent", REPOSITORY);
  existing.herdr.addRepositoryWorkspace("other-parent", "/repositories/other");
  assert.equal(ensureRepositoryWorkspace(existing, REPOSITORY), "repo-parent");
  assert.deepEqual(existing.herdr.herdrCalls(), [
    ["workspace", "list"],
    ["--version"],
    ["worktree", "list", "--workspace", "repo-parent"],
    ["worktree", "list", "--workspace", "other-parent"],
  ]);
});

test("the helm skips a change's open child workspace when it finds the repository workspace", () => {
  const machine = new Machine();
  machine.herdr.addRepositoryWorkspace("repo-parent", REPOSITORY);
  const child = machine.herdr.addWorktree(BRANCH, PATH, "workspace-7");
  child.linked = true;
  child.repoRoot = REPOSITORY;
  assert.equal(ensureRepositoryWorkspace(machine, REPOSITORY), "repo-parent");
  assert.deepEqual(machine.herdr.herdrCalls(), [
    ["workspace", "list"],
    ["--version"],
    ["worktree", "list", "--workspace", "repo-parent"],
  ]);
});

test("the helm refuses ambiguous repository workspaces and other Herdr failures", () => {
  const ambiguous = new Machine();
  ambiguous.herdr.addRepositoryWorkspace("repo-one", REPOSITORY);
  ambiguous.herdr.addRepositoryWorkspace("repo-two", REPOSITORY);
  assert.throws(
    () => ensureRepositoryWorkspace(ambiguous, REPOSITORY),
    (error: unknown) =>
      error instanceof WorktreeError && /More than one open Herdr repository workspace/.test(error.message),
  );
  assert.equal(
    ambiguous.herdr.herdrCalls().some((args) => args[1] === "create"),
    false,
  );

  const answeringFailure = new Machine();
  answeringFailure.herdr.failures["workspace list"] = { stderr: "server is down" };
  assert.throws(
    () => ensureRepositoryWorkspace(answeringFailure, REPOSITORY),
    (error: unknown) =>
      error instanceof WorktreeError &&
      !(error instanceof HerdrUnavailableError) &&
      error.message === "herdr workspace list failed: server is down",
  );
  assert.deepEqual(answeringFailure.herdr.herdrCalls(), [["workspace", "list"]]);

  const createFailure = new Machine();
  createFailure.herdr.failures["workspace create"] = { stderr: "cannot create workspace" };
  assert.throws(
    () => ensureRepositoryWorkspace(createFailure, REPOSITORY),
    (error: unknown) =>
      error instanceof WorktreeError && error.message === "herdr workspace create failed: cannot create workspace",
  );
});

test("the helm refuses a Herdr CLI below the confirmed minimum", () => {
  const machine = new Machine();
  machine.herdr.version = "0.9.4";
  assert.throws(
    () => ensureRepositoryWorkspace(machine, REPOSITORY),
    (error: unknown) =>
      error instanceof WorktreeError &&
      !(error instanceof HerdrUnavailableError) &&
      error.message.includes("needs Herdr CLI ^0.9.5"),
  );
  assert.deepEqual(machine.herdr.herdrCalls(), [["workspace", "list"], ["--version"]]);
});

test("the helm classifies a missing Herdr CLI and server_not_running as unavailable", () => {
  const missing = new Machine();
  missing.herdr.missingCli = true;
  assert.throws(
    () => ensureRepositoryWorkspace(missing, REPOSITORY),
    (error: unknown) => error instanceof HerdrUnavailableError && /ENOENT/.test(error.message),
  );
  assert.deepEqual(missing.herdr.herdrCalls(), [["workspace", "list"]]);

  for (const stream of ["stdout", "stderr"] as const) {
    const stopped = new Machine();
    const refusal = JSON.stringify({ error: { code: "server_not_running" } });
    stopped.herdr.failures["workspace list"] = { [stream]: refusal };
    assert.throws(
      () => ensureRepositoryWorkspace(stopped, REPOSITORY),
      (error: unknown) => error instanceof HerdrUnavailableError && error.message.includes("server_not_running"),
    );
    assert.deepEqual(stopped.herdr.herdrCalls(), [["workspace", "list"]]);
  }
});

test("the helm reports a Herdr failure with the command's message", () => {
  const machine = machineWithWorktree();
  machine.herdr.failures["worktree list"] = { stderr: "herdr is not running" };
  assert.throws(
    () => listWorktrees(machine, cache(), REPOSITORY),
    (error: unknown) =>
      error instanceof WorktreeError && error.message === "herdr worktree list failed: herdr is not running",
  );
});

test("the helm inspects a clean, uncommitted, and unpushed worktree", () => {
  const machine = machineWithWorktree();
  const [worktree] = listWorktrees(machine, cache(), REPOSITORY);
  machine.git.set("rev-list", ok("0\n"));
  assert.equal(hasUncommittedWork(machine, worktree), false);
  assert.equal(fetchCommit(machine, REPOSITORY, worktree, SHA, TIMEOUT), undefined);
  assert.equal(commitsAfter(machine, worktree, SHA), 0);
  assert.deepEqual(machine.gitCommands(), [
    "status --porcelain --untracked-files=all",
    `cat-file -e ${SHA}^{commit}`,
    `rev-list --count ${SHA}..HEAD`,
  ]);

  machine.git.set("status", ok(" M notes.md\n"));
  machine.git.set("rev-list", ok("2\n"));
  assert.equal(hasUncommittedWork(machine, worktree), true);
  assert.equal(commitsAfter(machine, worktree, SHA), 2);

  machine.git.set("rev-list", ok("not a count"));
  assert.throws(
    () => commitsAfter(machine, worktree, SHA),
    (error: unknown) =>
      error instanceof WorktreeError && error.message === "git rev-list returned no count: not a count",
  );
});

test("the helm fetches a missing merge request head and reports a failed fetch", () => {
  const machine = machineWithWorktree();
  const [worktree] = listWorktrees(machine, cache(), REPOSITORY);
  machine.git.set("cat-file", failed("missing"));
  assert.equal(fetchCommit(machine, REPOSITORY, worktree, SHA, TIMEOUT), undefined);
  const fetch = machine.gitCalls.at(-1)!;
  assert.deepEqual(fetch.args, ["-C", REPOSITORY, "fetch", "origin", SHA]);
  assert.equal(fetch.timeoutMs, TIMEOUT);

  machine.git.set("fetch", failed("fatal: remote error\nmore detail"));
  assert.equal(fetchCommit(machine, REPOSITORY, worktree, SHA, TIMEOUT), "fatal: remote error");
});

test("the helm removes the workspace, the worktree, and the branch, and refreshes origin", () => {
  const machine = machineWithWorktree();
  const answers = cache();
  findRepository(machine, answers, BRANCH);
  const [worktree] = listWorktrees(machine, answers, REPOSITORY);
  removeWorktree(machine, answers, REPOSITORY, worktree);
  assert.deepEqual(
    machine.herdr.worktrees.map(({ branch }) => branch),
    ["main"],
  );
  assert.equal(machine.herdr.panes.length, 0);
  assert.equal(answers.worktrees.size, 0);
  assert.equal(answers.linkedRoots, undefined);

  machine.git.set("remote", ok("origin\nupstream\n"));
  assert.equal(hasOrigin(machine, REPOSITORY), true);
  machine.git.set("ls-remote", failed("", 2));
  assert.equal(refreshRemoteRefs(machine, REPOSITORY, "main", BRANCH, TIMEOUT), undefined);
  assert.deepEqual(machine.gitCommands(), [
    `branch -D ${BRANCH}`,
    "remote",
    "fetch origin refs/heads/main:refs/remotes/origin/main",
    `ls-remote --exit-code --heads origin ${BRANCH}`,
    `update-ref -d refs/remotes/origin/${BRANCH}`,
  ]);

  machine.git.set("fetch", failed("could not reach origin"));
  assert.equal(refreshRemoteRefs(machine, REPOSITORY, "main", BRANCH, TIMEOUT)?.stderr, "could not reach origin");
  machine.git.set("remote", failed("not a repository"));
  assert.throws(
    () => hasOrigin(machine, REPOSITORY),
    (error: unknown) => error instanceof WorktreeError && error.message === "git remote failed: not a repository",
  );
});

test("the helm retries the base refresh once after a ref-lock race and runs no base ls-remote", () => {
  const lock = failed("error: cannot lock ref 'refs/remotes/origin/main': is at 5d6e7f8 but expected 1a2b3c4");
  const machine = new Machine();
  machine.gitSequences.set("fetch", [lock, ok()]);
  const pauses: number[] = [];

  assert.equal(
    refreshRemoteRefs(machine, REPOSITORY, "main", BRANCH, TIMEOUT, (milliseconds) => pauses.push(milliseconds)),
    undefined,
  );
  assert.deepEqual(machine.gitCommands(), [
    "fetch origin refs/heads/main:refs/remotes/origin/main",
    "fetch origin refs/heads/main:refs/remotes/origin/main",
    `ls-remote --exit-code --heads origin ${BRANCH}`,
  ]);
  assert.deepEqual(pauses, [1_000]);

  const repeated = new Machine();
  const second = failed("error: cannot lock ref 'refs/remotes/origin/main': again");
  repeated.gitSequences.set("fetch", [lock, second]);
  assert.deepEqual(
    refreshRemoteRefs(repeated, REPOSITORY, "main", BRANCH, TIMEOUT, () => undefined),
    second,
  );
  assert.deepEqual(repeated.gitCommands(), [
    "fetch origin refs/heads/main:refs/remotes/origin/main",
    "fetch origin refs/heads/main:refs/remotes/origin/main",
  ]);

  const other = new Machine();
  other.git.set("fetch", failed("could not reach origin"));
  const noPauses: number[] = [];
  assert.equal(
    refreshRemoteRefs(other, REPOSITORY, "main", BRANCH, TIMEOUT, (milliseconds) => noPauses.push(milliseconds))
      ?.stderr,
    "could not reach origin",
  );
  assert.equal(other.gitCommands().length, 1);
  assert.deepEqual(noPauses, []);
});

test("the helm opens a worktree without a workspace before it removes it", () => {
  const machine = new Machine();
  machine.herdr.addWorktree(BRANCH, PATH).linked = true;
  const answers = cache();
  const [worktree] = listWorktrees(machine, answers, REPOSITORY);
  removeWorktree(machine, answers, REPOSITORY, worktree);
  assert.deepEqual(
    machine.herdr.herdrCalls().map((args) => args.slice(0, 2).join(" ")),
    ["worktree list", "worktree open", "worktree remove"],
  );
  assert.equal(machine.herdr.worktrees.length, 0);
});
