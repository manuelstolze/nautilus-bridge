import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, mkdtempSync, readdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

// Git must not read the machine's settings, such as tag.gpgSign.
const GIT_ENV = {
  ...process.env,
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_AUTHOR_NAME: "Test",
  GIT_AUTHOR_EMAIL: "test@example.com",
  GIT_COMMITTER_NAME: "Test",
  GIT_COMMITTER_EMAIL: "test@example.com",
};
delete GIT_ENV.GIT_DIR;
delete GIT_ENV.GIT_WORK_TREE;

function sh(cwd: string, command: string, args: string[]) {
  return spawnSync(command, args, { cwd, encoding: "utf8", env: GIT_ENV, timeout: 30_000 });
}

function git(cwd: string, ...args: string[]): string {
  const result = sh(cwd, "git", args);
  assert.equal(result.status, 0, `git ${args.join(" ")}: ${result.stderr}`);
  return result.stdout.trim();
}

// A clone of this repository with a bare origin, at one commit.
function repository(): { work: string; origin: string } {
  const root = mkdtempSync(join(tmpdir(), "tag-eval-"));
  const origin = join(root, "origin.git");
  const work = join(root, "work");
  git(root, "init", "-q", "--bare", "-b", "main", origin);
  cpSync(process.cwd(), work, {
    recursive: true,
    filter: (source) => !/[/\\](\.git|\.eval|node_modules)$/.test(source),
  });
  git(work, "init", "-q", "-b", "main");
  git(work, "add", "-A");
  git(work, "commit", "-q", "-m", "release");
  git(work, "remote", "add", "origin", origin);
  git(work, "push", "-q", "origin", "main");
  return { work, origin };
}

function tagWorkflows(): string[] {
  const dir = ".github/workflows";
  return readdirSync(dir)
    .map((file) => readFileSync(join(dir, file), "utf8"))
    .filter((text) => text.includes("tag-version"));
}

test("tags-new-version: the script pushes a missing tag at HEAD", () => {
  const { work, origin } = repository();
  const result = sh(work, process.execPath, ["scripts/tag-version.mjs"]);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(git(origin, "rev-parse", "v1.4.0^{commit}"), git(work, "rev-parse", "HEAD"));
});

test("tags-new-version: the script exits 0 when the tag already exists at HEAD", () => {
  const { work, origin } = repository();
  git(work, "tag", "v1.4.0");
  git(work, "push", "-q", "origin", "v1.4.0");
  git(work, "tag", "-d", "v1.4.0");
  const result = sh(work, process.execPath, ["scripts/tag-version.mjs"]);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(git(origin, "rev-parse", "v1.4.0^{commit}"), git(work, "rev-parse", "HEAD"));
});

test("tags-new-version: a workflow runs the script on pushes to main", () => {
  const workflows = tagWorkflows();
  assert.equal(workflows.length >= 1, true, "no workflow runs tag-version");
  assert.match(workflows.join("\n"), /push/);
  assert.match(workflows.join("\n"), /main/);
});

test("no-concurrency-group: the tagging workflow has no concurrency group", () => {
  for (const text of tagWorkflows()) assert.doesNotMatch(text, /^\s*concurrency\s*:/m);
});
