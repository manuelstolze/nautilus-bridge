import { resolve } from "node:path";
import { blockingSleep, fetchBranch, type Sleeper } from "../../shared/branch-fetch.ts";
import { fastForwardDefaultBranch, gitError } from "../../shared/default-branch.ts";
import { bridgeError, type BridgeError } from "../../shared/errors.ts";
import { isMissingFile } from "../../shared/files.ts";
import { toolLoginFailure } from "../../shared/failure-class.ts";
import { parseJson, record, successful } from "../../shared/json.ts";
import type { CommandResult, JsonRecord, Runner } from "../../shared/types.ts";
import { supportsVersion } from "../../shared/versions.ts";

// A failure of a Herdr or Git command that finding, inspecting, or removing a
// worktree relies on. The message is the text the caller reports. `failure`
// is `unauthenticated` when Git's login is missing or was rejected.
export class WorktreeError extends Error {
  readonly failure?: BridgeError;
  readonly originalError?: unknown;

  constructor(message: string, failure?: BridgeError, originalError?: unknown) {
    super(message);
    if (failure) this.failure = failure;
    if (originalError !== undefined) this.originalError = originalError;
  }
}

export class HerdrUnavailableError extends WorktreeError {}

// A WorktreeError for a failed command, `unauthenticated` for a Git login
// failure.
export function commandError(command: string, result: CommandResult, message: string): WorktreeError {
  return command === "git" && toolLoginFailure("git", result)
    ? new WorktreeError(message, bridgeError("unauthenticated", message))
    : new WorktreeError(message);
}

export type Worktree = { path: string; branch: string; linked: boolean; workspace?: string | undefined };

// Herdr's answers that stay the same until a worktree is removed, so that the
// caller does not ask Herdr again for every change.
export type WorktreeCache = {
  worktrees: Map<string, Worktree[]>;
  linkedRoots?: string[] | undefined;
};

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function runResult(runner: Runner, command: string, args: string[], options?: { timeoutMs?: number }): CommandResult {
  try {
    return runner.run(command, args, options);
  } catch (error) {
    throw new WorktreeError(message(error), undefined, error);
  }
}

function output(label: string, result: CommandResult): string {
  try {
    return successful(result, label);
  } catch (error) {
    throw commandError(label.split(" ")[0], result, message(error));
  }
}

// Runs a command and returns its output, or throws a WorktreeError. The Git
// worktree module for herdr-core shares it.
export function run(
  runner: Runner,
  label: string,
  command: string,
  args: string[],
  options?: { timeoutMs?: number },
): string {
  return output(label, runResult(runner, command, args, options));
}

function herdrResult(text: string, label: string): JsonRecord {
  try {
    const parsed = record(parseJson(text, label));
    if (!parsed) throw new Error(`${label} returned an invalid response`);
    return record(parsed.result) ?? parsed;
  } catch (error) {
    throw new WorktreeError(message(error));
  }
}

export const HERDR_VERSION_RANGE = "^0.9.5";

// Why the Herdr CLI cannot be used, or undefined when its version is supported.
export function herdrVersionProblem(runner: Runner): string | undefined {
  let result: CommandResult;
  try {
    result = runner.run("herdr", ["--version"]);
  } catch (error) {
    return `Herdr CLI does not answer: ${message(error)}`;
  }
  if (result.code !== 0) {
    return `Herdr CLI does not answer: ${(result.stderr || result.stdout).trim() || `exit code ${result.code}`}`;
  }
  const version = /^herdr\s+(\S+)/i.exec(result.stdout.trim())?.[1];
  if (supportsVersion(version, HERDR_VERSION_RANGE)) return undefined;
  return `Herdr CLI ${version ?? "with an unknown version"} is not supported; the Bridge needs Herdr CLI ${HERDR_VERSION_RANGE}.`;
}

function herdrErrorCode(result: CommandResult, label: string): string | undefined {
  for (const text of [result.stderr, result.stdout]) {
    try {
      const parsed = record(parseJson(text, label));
      const error = record(parsed?.error);
      if (typeof error?.code === "string") return error.code;
    } catch {
      // A non-JSON command error is handled by the caller.
    }
  }
  return undefined;
}

// Finds or creates the open Herdr workspace for the repository's main checkout.
export function ensureRepositoryWorkspace(runner: Runner, repository: string): string {
  const listLabel = "herdr workspace list";
  let listResult: CommandResult;
  try {
    listResult = runResult(runner, "herdr", ["workspace", "list"]);
  } catch (error) {
    const originalError = error instanceof WorktreeError ? error.originalError : undefined;
    if (isMissingFile(originalError)) {
      throw new HerdrUnavailableError(`Herdr CLI is unavailable: ${message(originalError)}`);
    }
    throw error;
  }
  if (listResult.code !== 0) {
    const code = herdrErrorCode(listResult, listLabel);
    if (code === "server_not_running") {
      throw new HerdrUnavailableError("Herdr server is unavailable: server_not_running");
    }
    const detail = (listResult.stderr || listResult.stdout).trim();
    throw commandError(
      "herdr",
      listResult,
      detail ? `${listLabel} failed: ${detail}` : `${listLabel} failed with exit code ${listResult.code}`,
    );
  }

  const versionProblem = herdrVersionProblem(runner);
  if (versionProblem) throw new WorktreeError(versionProblem);

  const listed = herdrResult(listResult.stdout, listLabel);
  if (!Array.isArray(listed.workspaces)) throw new WorktreeError(`${listLabel} returned no workspace list`);
  const workspaces = listed.workspaces.map((value) => {
    const workspace = record(value);
    const id = workspace?.workspace_id;
    if (typeof id !== "string" || id.length === 0)
      throw new WorktreeError(`${listLabel} returned a workspace without an ID`);
    return { id, linked: record(workspace?.worktree)?.is_linked_worktree === true };
  });
  // A linked checkout's workspace is a child, never the repository workspace;
  // Herdr lists its parent repository for it, so it is skipped here.
  const workspaceIds = workspaces.filter((workspace) => !workspace.linked).map((workspace) => workspace.id);

  const expectedRoot = resolve(repository);
  const matches: string[] = [];
  for (const workspaceId of workspaceIds) {
    const label = "herdr worktree list";
    let result: CommandResult;
    try {
      result = runResult(runner, "herdr", ["worktree", "list", "--workspace", workspaceId]);
    } catch (error) {
      throw new WorktreeError(message(error));
    }
    if (result.code !== 0) {
      const code = herdrErrorCode(result, label);
      if (code === "not_git_worktree" || code === "linked_worktree_source") continue;
      const detail = (result.stderr || result.stdout).trim();
      throw commandError(
        "herdr",
        result,
        detail ? `${label} failed: ${detail}` : `${label} failed with exit code ${result.code}`,
      );
    }
    const answer = herdrResult(result.stdout, label);
    const source = record(answer.source);
    if (!Array.isArray(answer.worktrees)) throw new WorktreeError(`${label} returned no worktree list`);
    if (!source || typeof source.repo_root !== "string") {
      throw new WorktreeError(`${label} returned no repository root for workspace ${workspaceId}`);
    }
    if (resolve(source.repo_root) !== expectedRoot) continue;
    if (source.source_workspace_id !== workspaceId) {
      throw new WorktreeError(`${label} returned an unexpected source workspace for ${expectedRoot}`);
    }
    matches.push(workspaceId);
  }

  if (matches.length > 1) {
    throw new WorktreeError(
      `More than one open Herdr repository workspace matches ${expectedRoot} (${matches.join(", ")}); refusing to choose one.`,
    );
  }
  if (matches.length === 1) return matches[0];

  const createLabel = "herdr workspace create";
  const created = herdrResult(
    run(runner, createLabel, "herdr", ["workspace", "create", "--cwd", expectedRoot, "--no-focus"]),
    createLabel,
  );
  const workspaceId = record(created.workspace)?.workspace_id;
  if (typeof workspaceId !== "string" || workspaceId.length === 0) {
    throw new WorktreeError(`${createLabel} returned no workspace ID`);
  }
  return workspaceId;
}

function repositoryWorktree(runner: Runner, label: string, args: string[], path: string, branch: string): Worktree {
  const answer = herdrResult(run(runner, label, "herdr", args), label);
  const item = record(answer.worktree);
  if (typeof item?.path !== "string") throw new WorktreeError(`${label} returned no worktree path`);
  const actualPath = resolve(item.path);
  if (actualPath !== resolve(path)) {
    throw new WorktreeError(`${label} returned worktree path ${actualPath}, expected ${resolve(path)}`);
  }
  const workspaceId = record(answer.workspace)?.workspace_id ?? record(answer.root_pane)?.workspace_id;
  if (typeof workspaceId !== "string" || workspaceId.length === 0) {
    throw new WorktreeError(`${label} returned no child workspace`);
  }
  if (typeof item.branch === "string" && item.branch !== branch) {
    throw new WorktreeError(`${label} returned branch ${item.branch}, expected ${branch}`);
  }
  return { path: actualPath, branch, linked: true, workspace: workspaceId };
}

// Creates the branch checkout under its repository workspace at the given path.
export function createRepositoryWorktree(
  runner: Runner,
  repositoryWorkspaceId: string,
  path: string,
  branch: string,
  base: string,
): Worktree {
  return repositoryWorktree(
    runner,
    "herdr worktree create",
    [
      "worktree",
      "create",
      "--workspace",
      repositoryWorkspaceId,
      "--branch",
      branch,
      "--base",
      base,
      "--path",
      resolve(path),
      "--no-focus",
    ],
    path,
    branch,
  );
}

// Opens an existing branch checkout under its repository workspace.
export function openRepositoryWorktree(runner: Runner, repositoryWorkspaceId: string, worktree: Worktree): Worktree {
  return repositoryWorktree(
    runner,
    "herdr worktree open",
    ["worktree", "open", "--workspace", repositoryWorkspaceId, "--path", worktree.path, "--no-focus"],
    worktree.path,
    worktree.branch,
  );
}

// The worktrees Herdr lists for the repository.
export function listWorktrees(runner: Runner, cache: WorktreeCache, repository: string): Worktree[] {
  const cached = cache.worktrees.get(repository);
  if (cached) return cached;
  const label = "herdr worktree list";
  const result = herdrResult(run(runner, label, "herdr", ["worktree", "list", "--cwd", repository]), label);
  if (!Array.isArray(result.worktrees)) throw new WorktreeError(`${label} returned no worktree list`);
  const list = result.worktrees.flatMap((value) => {
    const item = record(value);
    if (!item || typeof item.path !== "string" || typeof item.branch !== "string") return [];
    return [
      {
        path: resolve(item.path),
        branch: item.branch,
        linked: item.is_linked_worktree === true,
        workspace: typeof item.open_workspace_id === "string" ? item.open_workspace_id : undefined,
      },
    ];
  });
  cache.worktrees.set(repository, list);
  return list;
}

// The repositories of open Herdr workspaces on a linked worktree.
function linkedRoots(runner: Runner, cache: WorktreeCache): string[] {
  if (cache.linkedRoots) return cache.linkedRoots;
  const label = "herdr workspace list";
  const result = herdrResult(run(runner, label, "herdr", ["workspace", "list"]), label);
  if (!Array.isArray(result.workspaces)) throw new WorktreeError(`${label} returned no workspace list`);
  const roots = new Set<string>();
  for (const value of result.workspaces) {
    const worktree = record(record(value)?.worktree);
    if (worktree?.is_linked_worktree === true && typeof worktree.repo_root === "string") roots.add(worktree.repo_root);
  }
  cache.linkedRoots = [...roots];
  return cache.linkedRoots;
}

// Without a known path, the repository is the one of an open Herdr workspace
// whose linked worktree is on the branch.
export function findRepository(runner: Runner, cache: WorktreeCache, branch: string): string | undefined {
  for (const root of linkedRoots(runner, cache)) {
    if (listWorktrees(runner, cache, root).some((item) => item.branch === branch && item.linked && item.workspace)) {
      return root;
    }
  }
  return undefined;
}

// Whether the worktree holds uncommitted changes or untracked files.
export function hasUncommittedWork(runner: Runner, worktree: Worktree): boolean {
  return (
    run(runner, "git status", "git", ["-C", worktree.path, "status", "--porcelain", "--untracked-files=all"]) !== ""
  );
}

// Makes sure the commit is in the worktree, and fetches it from origin when it
// is missing, within the time limit. Returns the first line of the fetch
// failure, or undefined.
export function fetchCommit(
  runner: Runner,
  repository: string,
  worktree: Worktree,
  sha: string,
  timeoutMs: number,
): string | undefined {
  const present = runner.run("git", ["-C", worktree.path, "cat-file", "-e", `${sha}^{commit}`]);
  if (present.code === 0) return undefined;
  let fetched: CommandResult;
  try {
    fetched = runner.run("git", ["-C", repository, "fetch", "origin", sha], { timeoutMs });
  } catch (error) {
    fetched = { code: 1, stdout: "", stderr: message(error) };
  }
  return fetched.code === 0 ? undefined : gitError(fetched).split(/\r?\n/)[0];
}

// The number of commits in the worktree after the commit.
export function commitsAfter(runner: Runner, worktree: Worktree, sha: string): number {
  const count = run(runner, "git rev-list", "git", ["-C", worktree.path, "rev-list", "--count", `${sha}..HEAD`]);
  if (!/^\d+$/.test(count)) throw new WorktreeError(`git rev-list returned no count: ${count || "empty output"}`);
  return Number(count);
}

// The worktree's open Herdr workspace; opens the worktree when none is open.
export function openWorkspace(runner: Runner, repository: string, worktree: Worktree): string {
  if (worktree.workspace) return worktree.workspace;
  const label = "herdr worktree open";
  const result = herdrResult(
    run(runner, label, "herdr", ["worktree", "open", "--cwd", repository, "--path", worktree.path, "--no-focus"]),
    label,
  );
  const workspace = record(result.workspace);
  const workspaceId = workspace?.workspace_id ?? workspace?.id ?? record(result.root_pane)?.workspace_id;
  if (typeof workspaceId !== "string") throw new WorktreeError(`${label} returned no workspace`);
  return workspaceId;
}

// Removes the worktree's Herdr workspace, the worktree, and its local branch.
export function removeWorktree(runner: Runner, cache: WorktreeCache, repository: string, worktree: Worktree): void {
  const workspace = openWorkspace(runner, repository, worktree);
  run(runner, "herdr worktree remove", "herdr", ["worktree", "remove", "--workspace", workspace]);
  cache.worktrees.delete(repository);
  cache.linkedRoots = undefined;
  run(runner, "git branch -D", "git", ["-C", repository, "branch", "-D", worktree.branch]);
}

// Whether the repository has a remote named origin.
export function hasOrigin(runner: Runner, repository: string): boolean {
  const remotes = runResult(runner, "git", ["-C", repository, "remote"]);
  if (remotes.code !== 0) {
    throw commandError(
      "git",
      remotes,
      `git remote failed: ${remotes.stderr.trim() || remotes.stdout.trim() || `exit code ${remotes.code}`}`,
    );
  }
  return remotes.stdout.split(/\r?\n/).includes("origin");
}

// Refreshes origin's base branch, and drops the remote-tracking ref of a
// branch that origin no longer has. Host calls use the time limit. The base
// fetch runs no ls-remote first, so after a ref-lock race it only retries once
// (see fetchBranch). Returns the failed fetch of the base, or undefined.
export function refreshRemoteRefs(
  runner: Runner,
  repository: string,
  base: string,
  branch: string,
  timeoutMs: number,
  sleep: Sleeper = blockingSleep,
): CommandResult | undefined {
  const fetched = fetchBranch(runner, repository, base, { timeoutMs, sleep });
  if (fetched.code !== 0) return fetched;

  const remoteBranch = runResult(
    runner,
    "git",
    ["-C", repository, "ls-remote", "--exit-code", "--heads", "origin", branch],
    { timeoutMs },
  );
  if (remoteBranch.code === 2) {
    run(runner, "git update-ref", "git", ["-C", repository, "update-ref", "-d", `refs/remotes/origin/${branch}`]);
    return undefined;
  }
  output("git ls-remote", remoteBranch);
  return undefined;
}

// Fast-forwards the local default branch after a removal. Returns a warning
// to report, or undefined.
export function fastForward(
  runner: Runner,
  repository: string,
  defaultBranch: string,
  mergedIntoDefault: boolean,
): string | undefined {
  return fastForwardDefaultBranch(runner, repository, defaultBranch, mergedIntoDefault);
}
