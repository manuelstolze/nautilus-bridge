import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

const SCRIPT = fileURLToPath(new URL("../../scripts/tag-version.mjs", import.meta.url));
const PROCESS_TIMEOUT_MS = 30_000;
const ENV: NodeJS.ProcessEnv = {
  ...process.env,
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_AUTHOR_NAME: "Bridge Test",
  GIT_AUTHOR_EMAIL: "bridge-test@example.invalid",
  GIT_COMMITTER_NAME: "Bridge Test",
  GIT_COMMITTER_EMAIL: "bridge-test@example.invalid",
};
// A Git hook exports these; inherited, they would point Git at the real repository.
for (const name of ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_COMMON_DIR", "GITHUB_OUTPUT"]) {
  delete ENV[name];
}

function git(cwd: string, ...args: string[]): string {
  const result = spawnSync("git", args, { cwd, env: ENV, encoding: "utf8", timeout: PROCESS_TIMEOUT_MS });
  assert.equal(result.status, 0, `git ${args.join(" ")}: ${result.stderr}`);
  return result.stdout.trim();
}

async function repositoryWithRemote(t: test.TestContext) {
  const root = await mkdtemp(join(tmpdir(), "tag-version-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const remote = join(root, "remote.git");
  const work = join(root, "work");
  git(root, "init", "--bare", "--quiet", remote);
  git(root, "init", "--quiet", "--initial-branch=main", work);
  git(work, "remote", "add", "origin", remote);
  await writeFile(join(work, "package.json"), JSON.stringify({ version: "1.2.3" }));
  git(work, "add", "package.json");
  git(work, "commit", "--quiet", "-m", "first");
  git(work, "push", "--quiet", "origin", "main");
  return { root, remote, work };
}

function tagScript(work: string, env: NodeJS.ProcessEnv = ENV) {
  return spawnSync(process.execPath, [SCRIPT], {
    cwd: work,
    env,
    encoding: "utf8",
    timeout: PROCESS_TIMEOUT_MS,
  });
}

function remoteTags(remote: string): string {
  return git(remote, "for-each-ref", "--format=%(refname:short) %(objectname)", "refs/tags");
}

test("creates v<version> on HEAD and pushes it when the remote has no such tag", async (t) => {
  const { root, remote, work } = await repositoryWithRemote(t);
  const head = git(work, "rev-parse", "HEAD");
  const output = join(root, "github-output");

  const result = tagScript(work, { ...ENV, GITHUB_OUTPUT: output });

  assert.equal(result.status, 0, result.stderr);
  assert.equal(remoteTags(remote), `v1.2.3 ${head}`);
  assert.match(result.stdout, /created and pushed v1\.2\.3/);
  assert.equal(await readFile(output, "utf8"), "created=true\ntag=v1.2.3\n");
});

test("leaves the tags unchanged when v<version> is already on HEAD", async (t) => {
  const { root, remote, work } = await repositoryWithRemote(t);
  git(work, "tag", "v1.2.3");
  git(work, "push", "--quiet", "origin", "v1.2.3");
  const before = remoteTags(remote);
  const output = join(root, "github-output");

  const result = tagScript(work, { ...ENV, GITHUB_OUTPUT: output });

  assert.equal(result.status, 0, result.stderr);
  assert.equal(remoteTags(remote), before);
  assert.match(result.stdout, /already exists/);
  assert.equal(await readFile(output, "utf8"), "created=false\ntag=v1.2.3\n");
});

test("leaves the tags unchanged when v<version> is on another commit", async (t) => {
  const { remote, work } = await repositoryWithRemote(t);
  git(work, "tag", "v1.2.3");
  git(work, "push", "--quiet", "origin", "v1.2.3");
  git(work, "commit", "--quiet", "--allow-empty", "-m", "second");
  git(work, "push", "--quiet", "origin", "main");
  const before = remoteTags(remote);

  const result = tagScript(work);

  assert.equal(result.status, 0, result.stderr);
  assert.equal(remoteTags(remote), before);
  assert.notEqual(git(work, "rev-parse", "v1.2.3^{commit}"), git(work, "rev-parse", "HEAD"));
});

test("reports a tag pushed by another run as not created", async (t) => {
  const { root, remote, work } = await repositoryWithRemote(t);
  const head = git(work, "rev-parse", "HEAD");
  const gitBinary = spawnSync("which", ["git"], {
    encoding: "utf8",
    timeout: PROCESS_TIMEOUT_MS,
  }).stdout.trim();
  assert.notEqual(gitBinary, "");
  const wrapper = join(root, "git");
  await writeFile(
    wrapper,
    `#!/bin/sh\nif [ "$1" = "push" ]; then\n  "$REAL_GIT" tag v1.2.3\n  "$REAL_GIT" push origin refs/tags/v1.2.3 >/dev/null\n  exit 1\nfi\nexec "$REAL_GIT" "$@"\n`,
    { mode: 0o755 },
  );
  const output = join(root, "github-output");

  const result = tagScript(work, {
    ...ENV,
    GITHUB_OUTPUT: output,
    PATH: `${root}${delimiter}${ENV.PATH ?? ""}`,
    REAL_GIT: gitBinary,
  });

  assert.equal(result.status, 0, result.stderr);
  assert.equal(remoteTags(remote), `v1.2.3 ${head}`);
  assert.match(result.stdout, /already exists/);
  assert.equal(await readFile(output, "utf8"), "created=false\ntag=v1.2.3\n");
});

test("keeps the existing output when GITHUB_OUTPUT is unset", async (t) => {
  const { work } = await repositoryWithRemote(t);
  const result = tagScript(work);

  assert.equal(ENV.GITHUB_OUTPUT, undefined);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout, "created and pushed v1.2.3\n");
  assert.equal(result.stderr, "");
});

test("fails when a Git command fails", async (t) => {
  const { work } = await repositoryWithRemote(t);
  git(work, "remote", "set-url", "origin", join(work, "missing.git"));

  const result = tagScript(work);

  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /git ls-remote/);
});
