import { resolve } from "node:path";
import { parseJson, record, successful } from "../../shared/json.ts";
import type { Change } from "../../shared/logbook.ts";
import { runModuleCommand } from "../../shared/modules.ts";
import type { JsonRecord, Runner } from "../../shared/types.ts";
import { findMergeRequest, RefreshError } from "./refresh.ts";

// A failure of a command the watcher relies on. The watcher logs it, removes
// its lock, and exits with code 1.
export class WatchStop extends Error {
  readonly subject: string;

  constructor(subject: string, message: string) {
    super(message);
    this.subject = subject;
  }
}

type Worktree = { path: string; branch: string; linked: boolean; workspace?: string };

// Charts does not list the repository. Unlike a listed repository without a
// usable path, cleanup does not look for it through Herdr.
const NOT_LISTED = Symbol("not listed");

// Answers that stay the same within one poll, so every done change does not
// ask Charts and Herdr again.
export type PollCache = {
  chartsPaths: Map<string, string | typeof NOT_LISTED | undefined>;
  worktrees: Map<string, Worktree[]>;
  linkedRoots?: string[];
};

export function newPollCache(): PollCache {
  return { chartsPaths: new Map(), worktrees: new Map() };
}

export type CleanupContext = {
  runner: Runner;
  cache: PollCache;
  // The Charts module path, when Charts is available.
  chartsPath?: string;
  log(subject: string, text: string): void;
  // Logs a kept or skipped reason only when it differs from the last one for
  // the same change.
  note(subject: string, text: string): void;
};

function run(context: CleanupContext, subject: string, label: string, command: string, args: string[]): string {
  try {
    return successful(context.runner.run(command, args), label);
  } catch (error) {
    throw new WatchStop(subject, error instanceof Error ? error.message : String(error));
  }
}

function herdrResult(subject: string, output: string, label: string): JsonRecord {
  try {
    const parsed = record(parseJson(output, label));
    if (!parsed) throw new Error(`${label} returned an invalid response`);
    return record(parsed.result) ?? parsed;
  } catch (error) {
    throw new WatchStop(subject, error instanceof Error ? error.message : String(error));
  }
}

function worktrees(context: CleanupContext, subject: string, repository: string): Worktree[] {
  const cached = context.cache.worktrees.get(repository);
  if (cached) return cached;
  const label = "herdr worktree list";
  const result = herdrResult(subject, run(context, subject, label, "herdr", ["worktree", "list", "--cwd", repository]), label);
  if (!Array.isArray(result.worktrees)) throw new WatchStop(subject, `${label} returned no worktree list`);
  const list = result.worktrees.flatMap((value) => {
    const item = record(value);
    if (!item || typeof item.path !== "string" || typeof item.branch !== "string") return [];
    return [{
      path: resolve(item.path),
      branch: item.branch,
      linked: item.is_linked_worktree === true,
      workspace: typeof item.open_workspace_id === "string" ? item.open_workspace_id : undefined,
    }];
  });
  context.cache.worktrees.set(repository, list);
  return list;
}

function chartsPath(context: CleanupContext, change: Change): string | typeof NOT_LISTED | undefined {
  if (!context.chartsPath) return undefined;
  if (context.cache.chartsPaths.has(change.repository)) return context.cache.chartsPaths.get(change.repository);
  const label = "charts show";
  let chart: JsonRecord | undefined;
  try {
    const result = runModuleCommand(context.runner, context.chartsPath, "charts", ["show", change.repository, "--json"]);
    // Charts answers an unlisted ID with `unknown entry ID: <id>` on stdout.
    if (result.code !== 0 && `${result.stdout}\n${result.stderr}`.includes(`unknown entry ID: ${change.repository}`)) {
      context.cache.chartsPaths.set(change.repository, NOT_LISTED);
      return NOT_LISTED;
    }
    const output = successful(result, label);
    chart = record(parseJson(output, label));
  } catch (error) {
    throw new WatchStop(change.id, error instanceof Error ? error.message : String(error));
  }
  if (!chart) throw new WatchStop(change.id, `${label} returned an invalid record`);
  const path = chart.local_path_status === "ok" && typeof chart.local_path === "string" ? chart.local_path : undefined;
  context.cache.chartsPaths.set(change.repository, path);
  return path;
}

// Without a Charts path, the repository is the one of an open Herdr workspace
// whose linked worktree is on the recorded branch.
function linkedRoots(context: CleanupContext, subject: string): string[] {
  if (context.cache.linkedRoots) return context.cache.linkedRoots;
  const label = "herdr workspace list";
  const result = herdrResult(subject, run(context, subject, label, "herdr", ["workspace", "list"]), label);
  if (!Array.isArray(result.workspaces)) throw new WatchStop(subject, `${label} returned no workspace list`);
  const roots = new Set<string>();
  for (const value of result.workspaces) {
    const worktree = record(record(value)?.worktree);
    if (worktree?.is_linked_worktree === true && typeof worktree.repo_root === "string") roots.add(worktree.repo_root);
  }
  context.cache.linkedRoots = [...roots];
  return context.cache.linkedRoots;
}

function herdrRepository(context: CleanupContext, change: Change, branch: string): string | undefined {
  for (const root of linkedRoots(context, change.id)) {
    if (worktrees(context, change.id, root).some((item) => item.branch === branch && item.linked && item.workspace)) {
      return root;
    }
  }
  return undefined;
}

// The reason to keep the worktree, or undefined when it is clean and every
// local commit is in the merge request's head commit on the host.
function keepReason(context: CleanupContext, change: Change, repository: string, worktree: Worktree): string | undefined {
  const { id } = change;
  const status = run(context, id, "git status", "git", ["-C", worktree.path, "status", "--porcelain", "--untracked-files=all"]);
  if (status) return "uncommitted changes";

  let found;
  try {
    found = findMergeRequest(context.runner, change.remote ?? "", worktree.branch, { headSha: true });
  } catch (error) {
    if (error instanceof RefreshError && error.kind === "data") return `skipped: ${error.message}`;
    throw new WatchStop(id, error instanceof Error ? error.message : String(error));
  }
  if (!found?.headSha) return "the host shows no merge request for the branch";
  if (found.status !== "merged") return `the newest merge request is ${found.status}`;
  const sha = found.headSha;

  const present = context.runner.run("git", ["-C", worktree.path, "cat-file", "-e", `${sha}^{commit}`]);
  if (present.code !== 0) {
    const fetched = context.runner.run("git", ["-C", repository, "fetch", "origin", sha]);
    if (fetched.code !== 0) return `cannot fetch the merge request head ${sha}`;
  }
  // Without a count, the worktree might hold work, so stop instead of removing it.
  const output = run(context, id, "git rev-list", "git", ["-C", worktree.path, "rev-list", "--count", `${sha}..HEAD`]);
  if (!/^\d+$/.test(output)) throw new WatchStop(id, `git rev-list returned no count: ${output || "empty output"}`);
  const count = Number(output);
  if (count > 0) return `${count} unpushed commit${count === 1 ? "" : "s"}`;
  return undefined;
}

function openWorkspace(context: CleanupContext, id: string, repository: string, worktree: Worktree): string {
  if (worktree.workspace) return worktree.workspace;
  const label = "herdr worktree open";
  const result = herdrResult(id, run(context, id, label, "herdr", [
    "worktree", "open", "--cwd", repository, "--path", worktree.path, "--no-focus",
  ]), label);
  const workspace = record(result.workspace);
  const workspaceId = workspace?.workspace_id ?? workspace?.id ?? record(result.root_pane)?.workspace_id;
  if (typeof workspaceId !== "string") throw new WatchStop(id, `${label} returned no workspace`);
  return workspaceId;
}

// Removes the Herdr workspace, the worktree, and the local branch of a done
// change whose merge request is merged, when its worktree is on this machine
// and holds no uncommitted or unpushed work. The source checkout is never
// removed, and a repository that Charts does not list is skipped. Throws
// WatchStop when a command fails.
export function cleanUp(context: CleanupContext, change: Change): void {
  const { id, branch } = change;
  if (typeof branch !== "string") return;
  const chartsAnswer = chartsPath(context, change);
  if (chartsAnswer === NOT_LISTED) {
    context.note(id, `skipped: Charts does not list ${change.repository}`);
    return;
  }
  const repository = chartsAnswer ?? herdrRepository(context, change, branch);
  if (!repository) return;
  const worktree = worktrees(context, id, repository).find((item) => item.branch === branch);
  if (!worktree) return;
  if (!worktree.linked) {
    context.note(id, `kept ${worktree.path}: the branch is checked out in the source checkout`);
    return;
  }
  const reason = keepReason(context, change, repository, worktree);
  if (reason) {
    context.note(id, reason.startsWith("skipped: ") ? reason : `kept ${worktree.path}: ${reason}`);
    return;
  }
  const workspace = openWorkspace(context, id, repository, worktree);
  run(context, id, "herdr worktree remove", "herdr", ["worktree", "remove", "--workspace", workspace]);
  context.cache.worktrees.delete(repository);
  context.cache.linkedRoots = undefined;
  run(context, id, "git branch -D", "git", ["-C", repository, "branch", "-D", branch]);
  context.log(id, `cleaned up ${worktree.path}`);
}
