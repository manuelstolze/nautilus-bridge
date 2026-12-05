import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import type { Runner } from "../../../src/shared/types.ts";
import {
  createGitWorktree,
  herdrStylePath,
  listGitWorktrees,
  removeGitWorktree,
} from "../../../src/stations/helm/git-worktree.ts";
import { WorktreeError } from "../../../src/stations/helm/worktree.ts";

const systemRunner: Runner = {
  run(command, args) {
    const result = spawnSync(command, args, { encoding: "utf8" });
    return { code: result.status ?? 1, stdout: result.stdout ?? "", stderr: result.stderr ?? "" };
  },
};

function git(cwd: string, args: string[]): string {
  const result = spawnSync("git", ["-C", cwd, ...args], { encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
  return result.stdout.trim();
}

// A temporary home with a repository folder named demo that has one commit.
function withRepository(body: (paths: { home: string; repository: string }) => void): void {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "bridge-git-worktree-")));
  try {
    const repository = join(root, "src", "demo");
    spawnSync("git", ["init", "-q", "-b", "main", repository]);
    git(repository, [
      "-c",
      "user.name=T",
      "-c",
      "user.email=t@example.com",
      "commit",
      "-q",
      "--allow-empty",
      "-m",
      "init",
    ]);
    body({ home: join(root, "home"), repository });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

test("herdrStylePath uses the repository folder and the lower-cased branch with '-' for '/'", () => {
  assert.equal(herdrStylePath("/work/demo", "Feat/ABC-1-x", "/home/me"), "/home/me/.herdr/worktrees/demo/feat-abc-1-x");
});

test("creates a worktree on a new branch from the base, lists it, and removes it with its branch", () => {
  withRepository(({ home, repository }) => {
    const created = createGitWorktree(systemRunner, repository, "Feat/ABC-1-x", "main", home);
    assert.deepEqual(created, {
      path: join(home, ".herdr", "worktrees", "demo", "feat-abc-1-x"),
      branch: "Feat/ABC-1-x",
      linked: true,
    });
    assert.equal(git(created.path, ["rev-parse", "--abbrev-ref", "HEAD"]), "Feat/ABC-1-x");
    assert.deepEqual(listGitWorktrees(systemRunner, repository), [
      { path: repository, branch: "main", linked: false },
      created,
    ]);

    removeGitWorktree(systemRunner, repository, created);
    assert.equal(existsSync(created.path), false);
    assert.deepEqual(listGitWorktrees(systemRunner, repository), [{ path: repository, branch: "main", linked: false }]);
    assert.equal(git(repository, ["branch", "--list", "Feat/ABC-1-x"]), "");
  });
});

test("an existing branch is checked out without -b", () => {
  withRepository(({ home, repository }) => {
    git(repository, ["branch", "feat/existing"]);
    const created = createGitWorktree(systemRunner, repository, "feat/existing", "does-not-matter", home);
    assert.equal(git(created.path, ["rev-parse", "--abbrev-ref", "HEAD"]), "feat/existing");
  });
});

test("a failing Git command raises a WorktreeError", () => {
  withRepository(({ home, repository }) => {
    assert.throws(() => createGitWorktree(systemRunner, repository, "feat/new", "no-such-base", home), WorktreeError);
    assert.throws(
      () =>
        removeGitWorktree(systemRunner, repository, { path: join(home, "missing"), branch: "feat/none", linked: true }),
      WorktreeError,
    );
    assert.throws(() => listGitWorktrees(systemRunner, join(home, "no-repository")), WorktreeError);
  });
});
