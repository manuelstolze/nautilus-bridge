import { bridgeError } from "../../shared/errors.ts";
import type { BridgeError } from "../../shared/errors.ts";
import { ChartCommandError, showChart } from "../../shared/charts.ts";
import { defaultBranchOf, gitError } from "../../shared/default-branch.ts";
import { toolLoginFailure } from "../../shared/failure-class.ts";
import { remoteLocation } from "../../shared/remote.ts";
import type { Change } from "../../shared/logbook.ts";
import type { JsonRecord, ModuleLocation, Runner } from "../../shared/types.ts";
import {
  commitsAfter,
  fastForward,
  fetchCommit,
  findRepository,
  hasOrigin,
  hasUncommittedWork,
  listWorktrees,
  refreshRemoteRefs,
  removeWorktree,
  WorktreeError,
  type Worktree,
  type WorktreeCache,
} from "../helm/worktree.ts";
import { findMergeRequest, HOST_TIMEOUT_MS, RefreshError } from "../radio/refresh.ts";
import type { Backend } from "../helm/backend.ts";
import { listGitWorktrees, removeGitWorktree } from "../helm/git-worktree.ts";
import { endHcTerminals, hcHoldsChange } from "../helm/hc-agent-pane.ts";

// A failure of a command the watcher relies on. The watcher classifies it by
// its failure's code (ADR 0021): it retries it, skips the change, or stops.
// `fatal` always stops the watcher, as lock errors and a failed daily-log
// write do; `host` names the host whose `gh` or `glab` call failed.
export class WatchStop extends Error {
  readonly subject: string;
  readonly failure: BridgeError;
  readonly fatal: boolean;
  readonly host?: string;

  constructor(
    subject: string,
    message: string,
    failure = bridgeError("external", message),
    options: { fatal?: boolean; host?: string } = {},
  ) {
    super(message);
    this.subject = subject;
    this.failure = failure;
    this.fatal = options.fatal ?? false;
    if (options.host !== undefined) this.host = options.host;
  }
}

type CleanupDecision = { keep: string } | { base: string };

// Charts does not list the repository. Unlike a listed repository without a
// usable path, cleanup does not look for it through Herdr.
const NOT_LISTED = Symbol("not listed");

// Answers that stay the same within one poll, so every done change does not
// ask Charts and Herdr again.
type ChartRepository = { path?: string; entry: JsonRecord; defaultBranch?: string };

export type PollCache = WorktreeCache & {
  chartsPaths: Map<string, ChartRepository | typeof NOT_LISTED | undefined>;
};

export function newPollCache(): PollCache {
  return { chartsPaths: new Map(), worktrees: new Map() };
}

export type CleanupContext = {
  runner: Runner;
  cache: PollCache;
  // The watcher's backend; Herdr TUI when unset.
  backend?: Backend;
  // The resolved Charts command, when Charts is available.
  chartsModule?: ModuleLocation;
  log(subject: string, text: string): void;
  // Logs a kept or skipped reason only when it differs from the last one for
  // the same change.
  note(subject: string, text: string): void;
};

// Runs a step of the helm, and stops the watcher with the helm's message when
// it fails.
function helm<T>(subject: string, step: () => T): T {
  try {
    return step();
  } catch (error) {
    if (error instanceof WorktreeError) throw new WatchStop(subject, error.message, error.failure);
    throw error;
  }
}

function chartsRepository(context: CleanupContext, change: Change): ChartRepository | typeof NOT_LISTED | undefined {
  if (!context.chartsModule) return undefined;
  if (context.cache.chartsPaths.has(change.repository)) return context.cache.chartsPaths.get(change.repository);
  try {
    const answer = showChart(context.runner, context.chartsModule, change.repository);
    if (!answer.listed) {
      context.cache.chartsPaths.set(change.repository, NOT_LISTED);
      return NOT_LISTED;
    }
    const entry = answer.entry;
    const path = entry.local_path_status === "ok" && typeof entry.local_path === "string" ? entry.local_path : undefined;
    const chart = { ...(path ? { path } : {}), entry };
    context.cache.chartsPaths.set(change.repository, chart);
    return chart;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new WatchStop(change.id, message, error instanceof ChartCommandError ? error.failure : undefined);
  }
}

// Returns a reason to keep the worktree, or the target branch when the worktree
// is clean and every local commit is in the merge request's head commit.
function keepReason(context: CleanupContext, change: Change, repository: string, worktree: Worktree): CleanupDecision {
  const { id } = change;
  const { runner } = context;
  if (helm(id, () => hasUncommittedWork(runner, worktree))) return { keep: "uncommitted changes" };

  let found;
  try {
    found = findMergeRequest(runner, change.remote ?? "", worktree.branch, { headSha: true });
  } catch (error) {
    if (error instanceof RefreshError && error.kind === "data") return { keep: `skipped: ${error.message}` };
    const message = error instanceof Error ? error.message : String(error);
    const host = remoteLocation(change.remote ?? "")?.host;
    throw new WatchStop(id, message, error instanceof RefreshError ? error.failure : undefined, host ? { host } : {});
  }
  if (!found?.headSha) return { keep: "the host shows no merge request for the branch" };
  if (found.status !== "merged") return { keep: `the newest merge request is ${found.status}` };
  const sha = found.headSha;

  const fetchFailure = fetchCommit(runner, repository, worktree, sha, HOST_TIMEOUT_MS);
  if (fetchFailure !== undefined) return { keep: `cannot fetch the merge request head ${sha}: ${fetchFailure}` };
  // Without a count, the worktree might hold work, so stop instead of removing it.
  const count = helm(id, () => commitsAfter(runner, worktree, sha));
  if (count > 0) return { keep: `${count} unpushed commit${count === 1 ? "" : "s"}` };
  if (typeof found.targetBranch !== "string") {
    throw new WatchStop(id, "the host returned a merge request without a target branch");
  }
  return { base: found.targetBranch };
}

export type ChangeWorktree = {
  chartsAnswer?: ChartRepository;
  repository: string;
  worktree: Worktree;
};

// The change's worktree on this machine: in the repository at its Charts
// path, or else in the repository Herdr knows for its branch. Inside
// herdr-core, Git lists worktrees and Herdr identifies linked children before
// cleanup. Undefined without a branch, repository, or worktree; a
// repository that Charts does not list is noted as skipped.
export function findChangeWorktree(context: CleanupContext, change: Change): ChangeWorktree | undefined {
  const { id, branch } = change;
  const { runner, cache } = context;
  if (typeof branch !== "string") return undefined;
  const chartsAnswer = chartsRepository(context, change);
  if (chartsAnswer === NOT_LISTED) {
    context.note(id, `skipped: Charts does not list ${change.repository}`);
    return undefined;
  }
  const onHc = context.backend === "hc";
  const repository = chartsAnswer?.path ?? (onHc ? herdrRepository(context, branch) : helm(id, () => findRepository(runner, cache, branch)));
  if (!repository) return undefined;
  const worktree = helm(id, () => onHc ? listGitWorktrees(runner, repository) : listWorktrees(runner, cache, repository))
    .find((item) => item.branch === branch);
  if (!worktree) return undefined;
  return { ...(chartsAnswer ? { chartsAnswer } : {}), repository, worktree };
}

function herdrRepository(context: CleanupContext, branch: string): string | undefined {
  try {
    return findRepository(context.runner, context.cache, branch);
  } catch {
    return undefined;
  }
}

// Where a merged change's worktree is removed: on the backend that started
// the change (D3). Inside Herdr TUI, a worktree with a Herdr workspace is
// Herdr's, and one without is herdr-core's when hc holds a terminal of the
// change. Inside herdr-core, hc terminals mean herdr-core. A linked Herdr
// child is removed through Herdr; an ungrouped legacy worktree uses Git. If
// Herdr cannot answer, cleanup skips.
function removalBackend(context: CleanupContext, change: Change, repository: string, worktree: Worktree): { backend: Backend; worktree: Worktree } | { skip: string } {
  const { runner } = context;
  if (context.backend !== "hc") {
    return { backend: !worktree.workspace && hcHoldsChange(runner, change.id) ? "hc" : "herdr", worktree };
  }
  const hasHcTerminal = hcHoldsChange(runner, change.id);
  let herdrWorktree: Worktree | undefined;
  try {
    herdrWorktree = listWorktrees(runner, context.cache, repository).find((item) => item.branch === worktree.branch);
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    return hasHcTerminal
      ? { skip: `skipped: ${change.id} has an hc terminal, but herdr does not answer (${reason}); keeping the checkout` }
      : { skip: `skipped: ${change.id} has no hc terminal and herdr does not answer (${reason}), so it may belong to Herdr TUI` };
  }
  if (hasHcTerminal) {
    return herdrWorktree?.linked && herdrWorktree.workspace
      ? { backend: "hc", worktree: herdrWorktree }
      : { backend: "hc", worktree };
  }
  return herdrWorktree?.workspace ? { backend: "herdr", worktree: herdrWorktree } : { backend: "hc", worktree };
}

// Ends the change's hc terminals, then removes a linked Herdr child when one
// is known. Ungrouped legacy worktrees keep the Git removal path.
function removeOnHc(context: CleanupContext, change: Change, repository: string, worktree: Worktree): void {
  const ended = endHcTerminals(context.runner, change.id);
  if (ended !== undefined) throw new WatchStop(change.id, ended);
  if (worktree.workspace) {
    helm(change.id, () => removeWorktree(context.runner, context.cache, repository, worktree));
    return;
  }
  helm(change.id, () => removeGitWorktree(context.runner, repository, worktree));
  context.cache.worktrees.delete(repository);
  context.cache.linkedRoots = undefined;
}

// Removes the Herdr workspace, or ends the hc terminals, and removes the
// worktree and the local branch of a done change whose merge request is
// merged, when its worktree is on this machine and holds no uncommitted or
// unpushed work. The source checkout is never removed, and a repository that
// Charts does not list is skipped. Throws WatchStop when a command fails; the
// watcher retries the change.
export function cleanUp(context: CleanupContext, change: Change): void {
  const { id } = change;
  const { runner, cache } = context;
  const found = findChangeWorktree(context, change);
  if (!found) return;
  const { chartsAnswer, repository, worktree } = found;
  const branch = worktree.branch;
  if (!worktree.linked) {
    context.note(id, `kept ${worktree.path}: the branch is checked out in the source checkout`);
    return;
  }
  const decision = keepReason(context, change, repository, worktree);
  if ("keep" in decision) {
    context.note(id, decision.keep.startsWith("skipped: ") ? decision.keep : `kept ${worktree.path}: ${decision.keep}`);
    return;
  }
  const removal = removalBackend(context, change, repository, worktree);
  if ("skip" in removal) {
    context.note(id, removal.skip);
    return;
  }
  if (removal.backend === "hc") removeOnHc(context, change, repository, removal.worktree);
  else helm(id, () => removeWorktree(runner, cache, repository, removal.worktree));
  context.log(id, `cleaned up ${worktree.path}`);
  const refreshFailure = helm(id, () => hasOrigin(runner, repository))
    ? helm(id, () => refreshRemoteRefs(runner, repository, decision.base, branch, HOST_TIMEOUT_MS))
    : undefined;
  const defaultBranch = chartsAnswer?.defaultBranch ?? defaultBranchOf(runner, repository, chartsAnswer?.entry);
  if (chartsAnswer) chartsAnswer.defaultBranch = defaultBranch;
  if (refreshFailure) {
    if (decision.base === defaultBranch) {
      context.log(id, `kept local ${defaultBranch}: could not fetch ${defaultBranch} from origin: ${gitError(refreshFailure)}`);
      return;
    }
    const message = `git fetch failed: ${refreshFailure.stderr.trim() || refreshFailure.stdout.trim() || `exit code ${refreshFailure.code}`}`;
    throw new WatchStop(id, message, toolLoginFailure("git", refreshFailure) ? bridgeError("unauthenticated", message) : undefined);
  }
  const warning = fastForward(runner, repository, defaultBranch, decision.base === defaultBranch);
  if (warning) context.log(id, warning);
}
