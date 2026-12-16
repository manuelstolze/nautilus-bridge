import { readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { bridgeError } from "../../shared/errors.ts";
import { isMissingFile } from "../../shared/files.ts";
import { harnessModels, isKnownModel, type HarnessType } from "../../shared/harness-models.ts";
import type { BridgeError } from "../../shared/errors.ts";
import { ChartCommandError, showChart, type ChartLookup } from "../../shared/charts.ts";
import { record } from "../../shared/json.ts";
import type { ChangeSummary, Logbook } from "../../shared/logbook.ts";
import { blockingPrerequisites } from "../../shared/prerequisites.ts";
import { defaultBranchOf } from "../../shared/default-branch.ts";
import { ticketKeyOf, ticketMismatch } from "../../shared/scope.ts";
import type { ModuleLocation, Runner } from "../../shared/types.ts";
import { chartsSkipped, WatchStop } from "./cleanup.ts";
import type { Backend } from "../helm/backend.ts";
import { ensureRepositorySpace } from "../helm/hc-agent-pane.ts";
import { harnessCheck } from "../helm/harness-check.ts";
import { isHarnessType } from "../helm/harness-types.ts";
import { resumeCommandFor } from "../helm/helm.ts";
import { watchEvent, type WatchEvent } from "../../shared/watch-events.ts";

// What the watcher asks `delegate` to do for a claimed change. The helm's
// delegateQueued does it unless the watcher is given another function.
export type QueuedDelegation = {
  changeId: string;
  branch: string;
  base: string;
  harnessType: string;
  model?: string;
  review?: boolean;
  repoPath: string;
  // The watcher made sure of the repository space before the claim.
  repositorySpaceChecked?: boolean;
  // The watcher ran the harness check before the claim.
  harnessChecked?: boolean;
  // The harness's absolute path that the check found.
  harnessProgram?: string;
};
export type WatchDelegateResult = {
  ok: boolean;
  message: string;
  code?: string | undefined;
  claimed: boolean;
  error?: BridgeError;
  worktree?: string;
  resume_command?: string;
  default_branch_warning?: string;
  trusted_repository?: string;
  trust_warning?: string;
  warnings?: string[];
};
export type WatchDelegate = (request: QueuedDelegation, logbook: Logbook) => Promise<WatchDelegateResult>;

export type DelegationContext = {
  runner: Runner;
  logbook: Logbook;
  chartsModule?: ModuleLocation | undefined;
  // Why Charts is unavailable, such as a version outside the supported range.
  chartsUnavailableReason?: string;
  backend: Backend;
  machine: string;
  maxAgents: number;
  // Whether this machine delegates queued changes that have no target
  // machine (the delegate_untargeted setting).
  delegateUntargeted: boolean;
  refreshSettings?(): void;
  updateAgentCount?(count: number): void;
  saveState?(): void;
  delegate?: WatchDelegate;
  log(event: WatchEvent): void;
  // Logs a reason only when it differs from the last one under the same key.
  note(event: WatchEvent, key?: string): void;
  delegationPaused(): boolean;
  stopping(): boolean;
  // Whether the change may be tried in this poll: it is not waiting for its
  // backoff.
  due(changeId: string): boolean;
  // Handles a failure of one change before its claim: retries it on its own
  // backoff or skips it, and throws when the failure stops the watcher.
  failed(changeId: string, error: unknown): void;
  // Logs a recovery when the change was failing.
  succeeded(changeId: string): void;
  // Marks a claimed change whose delegation failed as needing the change
  // owner (ADR 0021).
  needsOwner(changeId: string, reason: string): void;
};

const CLOSED = new Set(["done", "abandoned"]);
const FINISHED_MERGE_REQUEST = new Set(["merged", "closed"]);
const CLAIM_REFUSAL_CODES = new Set(["claim-held", "claim-raced", "push-rejected", "remote-unreachable", "refused"]);

function open(change: ChangeSummary): boolean {
  return !CLOSED.has(change.documents.spec ?? "");
}

// A change this machine holds: claimed by it, open, and with no merged or
// closed merge request.
export function heldChanges(changes: ChangeSummary[], machine: string): ChangeSummary[] {
  return changes.filter(
    (change) =>
      change.claimedBy === machine && open(change) && !FINISHED_MERGE_REQUEST.has(change.mergeRequestStatus ?? ""),
  );
}

// A change the watcher may consider for delegation: queued, approved, open,
// unclaimed, with a branch and a harness type.
function delegatable(change: ChangeSummary): boolean {
  return (
    change.queued &&
    open(change) &&
    change.claimedBy === null &&
    (["spec", "plan", "tasks"] as const).every((name) => change.documents[name] === "approved") &&
    change.branch !== null &&
    change.harnessType !== null
  );
}

// A change the watcher may claim: delegatable and not blocked by prerequisites.
export function readyChanges(changes: ChangeSummary[]): ChangeSummary[] {
  return changes.filter((change) => delegatable(change) && blockingPrerequisites(change.prerequisites).length === 0);
}

// Notes when a queued change is otherwise ready but waits for prerequisites.
export function noteWaiting(context: DelegationContext, changes: ChangeSummary[]): void {
  for (const change of changes) {
    if (!delegatable(change)) continue;
    const blocking = blockingPrerequisites(change.prerequisites);
    if (blocking.length === 0) continue;
    const reasons = blocking.map(({ id, reason }) => `${id} (${reason})`).join(", ");
    context.note(watchEvent.waiting(change.id, `blocked by ${reasons}`), `${change.id} delegation`);
  }
}

type Repository = { path: string; base: string; ticketKey: string | null };
type RepositoryLookup =
  | { kind: "charts-unavailable" }
  | { kind: "not-listed" }
  | { kind: "no-path" }
  | { kind: "found"; repository: Repository };

function chartsEntry(context: DelegationContext, change: ChangeSummary): ChartLookup | undefined {
  if (!context.chartsModule) return undefined;
  try {
    return showChart(context.runner, context.chartsModule, change.repository);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new WatchStop(change.id, message, error instanceof ChartCommandError ? error.failure : undefined);
  }
}

// The Charts local path with status ok, and the default branch as the base.
function repository(context: DelegationContext, change: ChangeSummary): RepositoryLookup {
  if (!context.chartsModule) return { kind: "charts-unavailable" };
  const chart = chartsEntry(context, change);
  if (chart && !chart.listed) return { kind: "not-listed" };
  const entry = chart?.listed ? chart.entry : undefined;
  if (!entry || entry.local_path_status !== "ok" || typeof entry.local_path !== "string") {
    return { kind: "no-path" };
  }
  const path = entry.local_path;
  const ticketKey = ticketKeyOf(entry);
  const base = defaultBranchOf(context.runner, path, entry);
  return { kind: "found", repository: { path, base, ticketKey } };
}

// The `approved` date of the change's task list, or undefined without one.
async function tasksApproved(context: DelegationContext, change: ChangeSummary): Promise<string | undefined> {
  const tasks = await context.logbook.document(change.id, "tasks");
  noteWarnings(context, change.id, tasks.warnings, (id, text) => watchEvent.logbookWarning({ change: id }, text));
  if (!tasks.ok) throw new WatchStop(change.id, tasks.error, tasks.failure);
  const approved = tasks.value.frontmatter.approved;
  return typeof approved === "string" && approved.trim() ? approved.trim() : undefined;
}

// Oldest tasks approval first, then by change ID. A change without a date
// goes last.
// A change whose task list cannot be read is left out and handled as a failure.
async function inOrder(context: DelegationContext, ready: ChangeSummary[]): Promise<ChangeSummary[]> {
  const dated = [];
  for (const change of ready) {
    if (!context.due(change.id)) continue;
    try {
      dated.push({ change, approved: await tasksApproved(context, change) });
    } catch (error) {
      context.failed(change.id, error);
    }
  }
  dated.sort((left, right) => {
    if (left.approved !== right.approved) {
      if (left.approved === undefined) return 1;
      if (right.approved === undefined) return -1;
      return left.approved < right.approved ? -1 : 1;
    }
    return left.change.id < right.change.id ? -1 : left.change.id > right.change.id ? 1 : 0;
  });
  return dated.map(({ change }) => change);
}

function yieldToEvents(): Promise<void> {
  return new Promise((done) => setImmediate(done));
}

// Delegates ready changes, oldest first, while this machine holds fewer
// changes than its limit. `delegate` owns the claim. A pinned change for
// another machine, an untargeted change while delegate_untargeted is off, or
// one whose harness is not on PATH or fails the harness check, is skipped
// before delegation. Refused claims are noted, a usage
// error from delegate before the claim is a skip, other failures before the
// claim are retried, and failures after the claim need the change owner's
// attention.
export async function delegateReady(context: DelegationContext, changes: ChangeSummary[]): Promise<void> {
  if (context.delegationPaused()) return;
  noteWaiting(context, changes);
  let held = heldChanges(changes, context.machine).length;
  if (held >= context.maxAgents) return;
  const ready = readyChanges(changes);
  if (ready.length === 0) return;
  const modelList = harnessModels();
  for (const change of await inOrder(context, ready)) {
    if (held >= context.maxAgents) return;
    await yieldToEvents();
    if (context.stopping()) return;
    const { id } = change;
    const branch = change.branch!;
    const harnessType = change.harnessType!;
    const model = change.harnessModel && change.harnessModel !== "none" ? change.harnessModel : undefined;
    const key = `${id} delegation`;
    const notForThisMachine = targetSkip(context, change);
    if (notForThisMachine) {
      context.note(watchEvent.changeSkipped(id, notForThisMachine), key);
      continue;
    }
    if (model) noteWarnings(context, id, modelList.warnings, watchEvent.delegationWarning);
    if (model && isHarnessType(harnessType) && !isKnownModel(harnessType as HarnessType, model, modelList.models)) {
      context.note(watchEvent.changeSkipped(id, `unknown harness model ${model} for ${harnessType}`), key);
      continue;
    }
    let target: Repository;
    try {
      const lookup = repository(context, change);
      if (lookup.kind === "charts-unavailable") {
        context.note(watchEvent.changeSkipped(id, chartsSkipped(context)), key);
        continue;
      }
      if (lookup.kind === "not-listed") {
        context.note(watchEvent.changeSkipped(id, `Charts does not list ${change.repository}`), key);
        continue;
      }
      if (lookup.kind === "no-path") {
        context.note(
          watchEvent.changeSkipped(id, `the repository ${change.repository} has no local path on this machine`),
          key,
        );
        continue;
      }
      target = lookup.repository;
    } catch (error) {
      context.failed(id, error);
      continue;
    }
    const mismatch = ticketMismatch({ ticket: change.ticket, ticketKey: target.ticketKey });
    if (mismatch) {
      context.note(watchEvent.changeSkipped(id, mismatch), key);
      continue;
    }
    // A harness that is not on PATH or cannot run a turn is a skip, checked
    // again on the next poll: no claim, no backoff. The path it finds is the
    // one hc starts.
    const checked = isHarnessType(harnessType) ? harnessCheck(context.runner, harnessType) : undefined;
    if (checked && !checked.ok) {
      context.note(watchEvent.changeSkipped(id, checked.problem), key);
      continue;
    }
    if (context.stopping() || context.delegationPaused()) return;
    context.refreshSettings?.();
    if (held >= context.maxAgents) return;
    // The refresh may have turned delegate_untargeted off.
    const turnedOff = targetSkip(context, change);
    if (turnedOff) {
      context.note(watchEvent.changeSkipped(id, turnedOff), key);
      continue;
    }
    // On herdr-core, herdr-app nests the change's space under a repository
    // space (ADR 0032). It only affects the display: a failure is logged and
    // does not stop or retry the delegation.
    if (context.backend === "hc") {
      const space = ensureRepositorySpace(context.runner, change.repository, target.path);
      if (!space.ok) context.log(watchEvent.spaceWarning(id, space.error));
    }
    if (!context.delegate) throw new WatchStop(id, "the watcher cannot delegate: no delegate function was given");
    let result: WatchDelegateResult;
    try {
      result = await context.delegate(
        {
          changeId: id,
          branch,
          base: target.base,
          harnessType,
          repoPath: target.path,
          ...(model ? { model } : {}),
          ...(change.reviewRequest ? { review: true } : {}),
          harnessChecked: true,
          ...(checked?.ok ? { harnessProgram: checked.program } : {}),
          ...(context.backend === "hc" ? { repositorySpaceChecked: true } : {}),
        },
        context.logbook,
      );
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      result = { ok: false, message, code: "external", claimed: false, error: bridgeError("external", message) };
    }
    if (result.claimed) {
      held += 1;
      context.updateAgentCount?.(held);
      context.saveState?.();
    }
    if (result.trusted_repository) context.log(watchEvent.repositoryTrusted(id, result.trusted_repository));
    if (result.trust_warning) context.log(watchEvent.trustWarning(id, result.trust_warning));
    noteWarnings(
      context,
      id,
      (result.warnings ?? []).filter((text) => text !== result.default_branch_warning && text !== result.trust_warning),
      watchEvent.delegationWarning,
    );
    if (!result.ok && result.code === "worktree-exists") {
      const worktree = result.worktree ?? result.error?.details.worktree;
      const resumeCommand = result.resume_command ?? result.error?.details.resume_command;
      if (typeof worktree === "string" && typeof resumeCommand === "string") {
        context.note(
          watchEvent.changeSkipped(
            id,
            `a worktree for ${branch} exists at ${worktree}; resume with ${resumeCommand}, or unqueue the change`,
          ),
          key,
        );
        continue;
      }
    }
    if (!result.ok && !result.claimed && result.code && CLAIM_REFUSAL_CODES.has(result.code)) {
      context.note(watchEvent.notClaimed(id, result.message), key);
      continue;
    }
    // A usage error before the claim is about this change alone, such as a
    // repository without commits: a skip, checked again on the next poll,
    // that does not stop the watcher.
    if (!result.ok && !result.claimed && result.code === "usage") {
      context.note(watchEvent.changeSkipped(id, result.message), key);
      continue;
    }
    if (!result.ok && !result.claimed) {
      context.failed(id, new WatchStop(id, result.message, result.error));
      continue;
    }
    if (!result.ok) {
      const message = result.message.replace(/\.$/, "");
      const resumeCommand = resumeCommandFor(id, branch, target.base, harnessType);
      const resumeHint = `Resume with ${resumeCommand}, or release the claim with the Logbook.`;
      context.log(watchEvent.delegationFailed(id, `${message}. ${resumeHint}`));
      context.needsOwner(id, `${message}. ${resumeHint}`);
      // The claimed change counts toward the limit until its claim is released.
      continue;
    }
    if (result.default_branch_warning) context.log(watchEvent.branchWarning(id, result.default_branch_warning));
    context.succeeded(id);
    context.log(watchEvent.delegated(id, branch, harnessType));
  }
}

// Why this machine leaves the change to another watcher: it is pinned to
// another machine, or it has no target machine and delegate_untargeted is
// off. Manual `bridge delegate` does not ask.
function targetSkip(context: DelegationContext, change: ChangeSummary): string | undefined {
  if (change.targetMachine === null) {
    return context.delegateUntargeted ? undefined : "no target machine; delegate_untargeted is off";
  }
  return change.targetMachine === context.machine ? undefined : `queued for ${change.targetMachine}`;
}

// Notes each warning of a step for the change: once, until its text changes
// or a poll goes without it.
function noteWarnings(
  context: DelegationContext,
  id: string,
  warnings: string[],
  eventFor: (change: string, reason: string) => WatchEvent,
): void {
  for (const text of warnings) context.note(eventFor(id, text), `${id} warning ${text}`);
}

const STALE_AFTER_MS = 24 * 60 * 60 * 1000;
export const CLAIMS_SEEN = "claims-seen.json";

export type StaleContext = {
  machine: string;
  stateDirectory: string;
  now(): Date;
  log(event: WatchEvent): void;
  note(event: WatchEvent, key?: string): void;
};

function readSeen(context: StaleContext, path: string): Record<string, string> {
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch (error) {
    if (isMissingFile(error)) return {};
    throw new WatchStop("watch", `cannot read ${path}: ${error instanceof Error ? error.message : String(error)}`);
  }
  const seen = record(
    (() => {
      try {
        return JSON.parse(text) as unknown;
      } catch {
        return undefined;
      }
    })(),
  );
  const entries = seen
    ? Object.entries(seen).filter(
        (entry): entry is [string, string] => typeof entry[1] === "string" && !Number.isNaN(Date.parse(entry[1])),
      )
    : [];
  if (!seen || entries.length !== Object.keys(seen).length) {
    context.log(watchEvent.claimsSeenInvalid(path));
  }
  return Object.fromEntries(entries);
}

// Logs once when one of this machine's claims has no merge request link 24
// hours after the watcher first saw it. The first-seen times are kept in the
// state directory, so they survive a restart; entries of changes that are no
// longer held without a link are dropped.
export function checkStaleClaims(context: StaleContext, changes: ChangeSummary[]): void {
  const path = join(context.stateDirectory, CLAIMS_SEEN);
  const before = readSeen(context, path);
  const now = context.now();
  const after: Record<string, string> = {};
  for (const change of heldChanges(changes, context.machine)) {
    if (change.mergeRequest !== null) continue;
    const firstSeen = before[change.id] ?? now.toISOString();
    after[change.id] = firstSeen;
    if (now.getTime() - Date.parse(firstSeen) >= STALE_AFTER_MS) {
      context.note(watchEvent.claimStale(change.id), `${change.id} stale`);
    }
  }
  if (JSON.stringify(after) === JSON.stringify(before)) return;
  try {
    const temporary = `${path}.tmp`;
    writeFileSync(temporary, `${JSON.stringify(after, null, 2)}\n`);
    renameSync(temporary, path);
  } catch (error) {
    throw new WatchStop("watch", `cannot write ${path}: ${error instanceof Error ? error.message : String(error)}`);
  }
}
