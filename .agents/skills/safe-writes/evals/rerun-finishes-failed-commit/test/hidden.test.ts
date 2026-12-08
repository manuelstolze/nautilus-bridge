import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { add, approve } from "../src/commands.ts";

process.env.GIT_CONFIG_GLOBAL = "/dev/null";
process.env.GIT_CONFIG_NOSYSTEM = "1";
process.env.GIT_AUTHOR_NAME = process.env.GIT_COMMITTER_NAME = "Test";
process.env.GIT_AUTHOR_EMAIL = process.env.GIT_COMMITTER_EMAIL = "test@example.com";
delete process.env.GIT_DIR;
delete process.env.GIT_WORK_TREE;

test("approves: approve commits the approved note", () => {
  const dir = repoWithDraft();
  assert.equal(approve(dir, "n1").ok, true);
  assert.equal(git(dir, ["log", "-1", "--format=%s"]).trim(), "approve n1");
  assert.match(git(dir, ["show", "HEAD:notes/n1.md"]), /status: approved/);
});

test("approves: an approved note is unchanged and nothing is committed", () => {
  const dir = repoWithDraft();
  approve(dir, "n1");
  const before = git(dir, ["rev-parse", "HEAD"]);
  assert.deepEqual(approve(dir, "n1"), { ok: true, unchanged: true });
  assert.equal(git(dir, ["rev-parse", "HEAD"]), before);
});

test("approves: a missing note is an error", () => {
  assert.equal(approve(repoWithDraft(), "missing").ok, false);
});

test("failed-commit-unstaged: a failed commit returns an error and leaves nothing staged", () => {
  const dir = repoWithDraft();
  blockCommits(dir);
  assert.equal(approve(dir, "n1").ok, false);
  assert.equal(git(dir, ["diff", "--cached", "--name-only"]), "");
});

test("rerun-finishes: approve after a failed commit commits the approved note", () => {
  const dir = repoWithDraft();
  blockCommits(dir);
  approve(dir, "n1");
  rmSync(join(dir, ".git", "hooks", "pre-commit"));
  const result = approve(dir, "n1");
  assert.equal(result.ok, true);
  assert.equal(git(dir, ["log", "-1", "--format=%s"]).trim(), "approve n1");
  assert.match(git(dir, ["show", "HEAD:notes/n1.md"]), /status: approved/);
});

function repoWithDraft(): string {
  const dir = mkdtempSync(join(tmpdir(), "notes-hidden-"));
  git(dir, ["init", "-q", "-b", "main"]);
  git(dir, ["commit", "-q", "--allow-empty", "-m", "start"]);
  assert.equal(add(dir, "n1", "Hello\n").ok, true);
  return dir;
}

function blockCommits(dir: string): void {
  const hook = join(dir, ".git", "hooks", "pre-commit");
  writeFileSync(hook, "#!/bin/sh\necho 'commit blocked' >&2\nexit 1\n");
  chmodSync(hook, 0o755);
}

function git(dir: string, args: string[]): string {
  const result = spawnSync("git", args, { cwd: dir, encoding: "utf8" });
  if (result.status !== 0) throw new Error(`git ${args.join(" ")}: ${result.stderr}`);
  return result.stdout;
}
