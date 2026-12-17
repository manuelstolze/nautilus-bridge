#!/usr/bin/env node

import { readFileSync } from "node:fs";
import { harnessModels, isKnownModel } from "../../shared/harness-models.ts";
import { discoverModules } from "../../shared/modules.ts";
import { readSettings } from "../../shared/settings.ts";
import type { Change, Logbook } from "../../shared/logbook.ts";
import { branchScopeWarning, scopeOf, ticketMismatch } from "../../shared/scope.ts";
import { fastForwardDefaultBranch } from "../../shared/default-branch.ts";
import { findRepository, hasConstitution } from "../../shared/repository.ts";
import type { Environment, ModuleDiscovery, Runner } from "../../shared/types.ts";
import {
  baseCommitExists,
  emptyRepositoryHint,
  invalidBranchName,
  originRemote,
  recordableRemote,
  repositoryHasCommits,
  resolveBase,
} from "./repository.ts";
export { recordableRemote, withoutUserInfo } from "./repository.ts";
import {
  defaultHarness,
  HARNESS_TYPE_NAMES,
  herdrAgentName,
  isHarnessType,
  type HarnessType,
} from "./harness-types.ts";
export { HARNESS_TYPES, type HarnessType } from "./harness-types.ts";
import { createAgentPane, type AgentPane, type PrepareOptions, type Runtime } from "./agent-pane.ts";
export type { AgentPane, Runtime } from "./agent-pane.ts";
import { backendProblem, detectBackend, NOT_IN_HERDR_MESSAGE, otherBackend, type Backend } from "./backend.ts";
import { latestReviewValues, readDelegatedChange } from "./delegate-change.ts";
import {
  delegatePromptValues,
  documentLinks,
  fillTemplate,
  mergeRequestSection,
  oneLinePrompt,
  renderPrompt,
} from "./delegate-prompt.ts";
import { addWarnings, forward, keeping, reportStatus, stop, type Report } from "./delegate-report.ts";
import { createHcAgentPane, ensureRepositorySpace, hcVersionProblem } from "./hc-agent-pane.ts";
import { harnessCheck } from "./harness-check.ts";
import { claudeTrustFor, trustBeforeClaude, type ClaudeTrust } from "./claude-trust.ts";
import { copilotTrustFor, trustBeforeCopilot, type CopilotTrust } from "./copilot-trust.ts";

// `bridge delegate` sends an approved change to an implementation agent in a
// worktree; delegate-command.ts reads its arguments, and delegate-queued.ts
// runs it for the watcher.

export type DelegateOptions = {
  changeId: string;
  branch: string;
  base: string;
  repoPath?: string | undefined;
  harnessType: HarnessType;
  harnessTypeGiven: boolean;
  model?: string | undefined;
  resume: boolean;
  timeoutMs: number;
  json: boolean;
  unrecorded?: boolean | undefined;
  // The implementation agent gives the merge request the review label.
  review?: boolean | undefined;
  // The resumed agent gets the change's latest review report.
  withReview?: boolean | undefined;
  // The backend given with --backend: used instead of the detected one, and
  // probed before the branch check and the claim.
  backend?: Backend | undefined;
  // The watcher made sure of the repository space before its claim.
  repositorySpaceChecked?: boolean | undefined;
  // The watcher ran the harness check before its claim.
  harnessChecked?: boolean | undefined;
  // The absolute path that the watcher's harness check found.
  harnessProgram?: string | undefined;
};
export type Dependencies = {
  runner: Runner;
  environment: Environment;
  homeDirectory: string;
  templatePath: string;
  template?: string | undefined;
  runtime: Runtime;
  logbook: Logbook;
  agentPane: AgentPane;
  temporaryDirectory?: string | undefined;
  backend?: Backend | undefined;
  modules?: ModuleDiscovery | undefined;
  // The host name for the machine name; the system's by default.
  hostname?: (() => string) | undefined;
  // The settings and Claude file for repository trust; the real ones by default.
  claudeTrust?: ClaudeTrust | undefined;
  copilotTrust?: CopilotTrust | undefined;
};

export const DEFAULT_TIMEOUT_MS = 120_000;

export const realRuntime: Runtime = {
  now: () => Date.now(),
  sleep: (milliseconds) => new Promise((resolveSleep) => setTimeout(resolveSleep, milliseconds)),
};

export async function delegate(options: DelegateOptions, dependencies: Dependencies): Promise<Report> {
  const { runner, environment, homeDirectory, templatePath } = dependencies;
  // agent becomes the worktree's agent once a resume finds it.
  const baseDetails: Partial<Report> = {
    claimed: false,
    change: options.changeId,
    branch: options.branch,
    base: options.base,
    agent: options.harnessType,
  };

  // A backend given with --backend wins over the caller's and the detected
  // one, so delegation runs from any process.
  const backend = options.backend ?? dependencies.backend ?? detectBackend(environment);
  if (!backend) return stop("not-in-herdr", NOT_IN_HERDR_MESSAGE, baseDetails);
  // A given backend must answer, as for `bridge watch --backend`; without
  // one, only the hc version is checked as before.
  const backendStop = options.backend
    ? backendProblem(runner, options.backend)
    : backend === "hc"
      ? hcVersionProblem(runner)
      : undefined;
  if (backendStop) return stop("external", `${backendStop} Nothing was delegated.`, baseDetails);
  // Before any Logbook call, fetch, or Herdr call: a branch Git refuses would
  // otherwise fail only at the worktree, after the claim recorded it.
  if (invalidBranchName(runner, options.branch)) {
    return stop("usage", `'${options.branch}' is not a valid Git branch name. Nothing was delegated.`, baseDetails);
  }

  const modules = dependencies.modules ?? discoverModules(environment, homeDirectory);
  const read = await readDelegatedChange(options, dependencies, modules, baseDetails);
  if ("message" in read) return read;
  const { repositoryId, recordedChange, machine, recordedSpecBody, unrecordedPaths } = read;

  const savedHarness = defaultHarness(readSettings(environment, homeDirectory));
  const harnessModel =
    options.model ??
    (recordedChange?.harnessModel && recordedChange.harnessModel !== "none"
      ? recordedChange.harnessModel
      : options.harnessType === savedHarness.harnessType
        ? savedHarness.harnessModel
        : "default");
  const modelList = harnessModels(environment, homeDirectory);
  addWarnings(baseDetails, modelList.warnings);
  if (!isKnownModel(options.harnessType, harnessModel, modelList.models)) {
    return stop(
      "usage",
      `unknown harness model ${harnessModel} for ${options.harnessType}. Valid models: ${modelList.models[options.harnessType].join(", ")}. Nothing was delegated.`,
      baseDetails,
    );
  }
  if (backend === "herdr" && harnessModel !== "default") {
    return stop("refused", "Harness models need herdr-core. Nothing was delegated.", baseDetails);
  }

  const repository = findRepository(runner, modules, repositoryId, options.repoPath);
  if (!repository.ok)
    return forward(repository.failure?.code ?? "repository-unavailable", repository.error, {
      ...baseDetails,
      ...repository.failure?.details,
    });
  const repositoryPath = repository.path;
  if (repository.warning) addWarnings(baseDetails, [repository.warning]);
  if (recordedChange) {
    const mismatch = ticketMismatch({ ticket: recordedChange.ticket, ticketKey: repository.ticketKey });
    if (mismatch) return stop("ticket-mismatch", mismatch, baseDetails);
  }
  const scope = recordedChange
    ? scopeOf({ changeId: options.changeId, ticket: recordedChange.ticket, ticketKey: repository.ticketKey })
    : options.changeId;
  if (recordedChange) {
    const branchWarning = branchScopeWarning(options.branch, scope);
    if (branchWarning) addWarnings(baseDetails, [branchWarning]);
  }
  const origin = originRemote(runner, repositoryPath);
  const resolvedBase = resolveBase(runner, repositoryPath, options.base, origin !== undefined);
  if (!resolvedBase.ok) return stop("external", resolvedBase.error, baseDetails);
  // Before the claim and the fast-forward: resolveBase keeps a base origin
  // does not have as given, so a misspelled base must stop here.
  if (!baseCommitExists(runner, repositoryPath, resolvedBase.ref)) {
    return stop("usage", missingBaseMessage(runner, repositoryPath, options.base, origin !== undefined), baseDetails);
  }
  const trackable = !options.unrecorded && origin !== undefined && recordableRemote(origin);
  // With --with-review, the latest review report of the change, read before
  // the claim: no report, or an incomplete one, stops here.
  const resumeReview = options.withReview
    ? latestReviewValues(options.changeId, options.unrecorded === true, repositoryId, dependencies, baseDetails)
    : undefined;
  if (resumeReview && !resumeReview.ok) return resumeReview.report;
  const warning =
    !options.unrecorded && origin !== undefined && !trackable
      ? ` The origin remote ${origin} has a form the Logbook cannot record, so no branch was recorded and the watcher cannot find the merge request.`
      : "";

  let template: string;
  try {
    template = dependencies.template ?? readFileSync(templatePath, "utf8");
  } catch (error) {
    return stop("external", `Could not read the delegation prompt template: ${String(error)}`, baseDetails);
  }
  let promptValues: Record<string, string>;
  try {
    promptValues = delegatePromptValues({
      template,
      options,
      scope,
      logbook: modules.logbook,
      unrecordedPaths,
      specBody: recordedSpecBody,
      trackable,
      origin,
      resumeReview: resumeReview?.values,
      hasConstitution: hasConstitution(runner, repositoryPath, resolvedBase.ref),
    });
    // Check both prompts before Herdr is asked about the worktree: the mode is
    // only known after that.
    for (const promptMode of ["delegate", "resume"] as const) {
      renderPrompt(template, promptMode, { ...promptValues, worktree_path: "<worktree>" });
    }
  } catch (error) {
    return stop("external", error instanceof Error ? error.message : String(error), baseDetails);
  }

  const warnings = [...(baseDetails.warnings ?? [])];
  if (warning) warnings.push(warning.trim());

  // A resume stays on the backend that started the change, and stops before
  // the claim when that is the other one (D3).
  if (options.resume) {
    const other = otherBackend(runner, backend, options.changeId, "No prompt was sent.");
    if (other) return stop("refused", other, keeping(baseDetails, warnings));
  }

  if (!options.resume) {
    const existing = await dependencies.agentPane.existingWorktree(repositoryPath, options.branch);
    if (!existing.ok)
      return stop("external", existing.message, { ...keeping(baseDetails, warnings), ...existing.details });
    if (existing.path) {
      const recorded = recordedChange?.harnessType;
      const known = options.harnessTypeGiven
        ? options.harnessType
        : recorded && isHarnessType(recorded)
          ? recorded
          : undefined;
      const resumeCommand = resumeCommandFor(options.changeId, options.branch, options.base, known);
      return stop(
        "worktree-exists",
        `A worktree for ${options.branch} exists at ${existing.path}. Resume with ${resumeCommand}.`,
        { ...keeping(baseDetails, warnings), worktree: existing.path, resume_command: resumeCommand },
      );
    }
  }

  // On herdr-core, make sure herdr-app has a repository space to nest the
  // change's space under (ADR 0032). It only affects the display, so a
  // failure is a warning.
  if (backend === "hc" && !options.repositorySpaceChecked) {
    const space = ensureRepositorySpace(runner, repositoryId, repositoryPath);
    if (!space.ok) warnings.push(`herdr-app may not nest this change under its repository: ${space.error}`);
  }

  // A resume uses a live agent's harness when no type was given, else the
  // recorded harness type, else Pi (NBR-0099).
  let harness = options.harnessType;
  if (options.resume) {
    const resumed = await resumeHarness(dependencies.agentPane, repositoryPath, options, recordedChange);
    if (!resumed.ok) return stop("usage", resumed.error, keeping(baseDetails, warnings));
    const liveResumeAgent = resumed.live;
    if (!options.harnessTypeGiven) harness = resumed.harness;
    if (liveResumeAgent && harnessModel !== "default") {
      warnings.push("the harness model applies only when a new agent starts");
    }
  }

  // The harness check, before the claim: a harness that is not on PATH or
  // cannot run a turn on this machine stops here with nothing claimed.
  let harnessProgram =
    options.harnessChecked && options.harnessProgram ? { harness, path: options.harnessProgram } : undefined;
  if (!options.harnessChecked) {
    const checked = harnessCheck(runner, harness);
    if (!checked.ok)
      return stop("external", `${checked.problem} Nothing was delegated.`, {
        ...keeping(baseDetails, warnings),
        agent: harness,
      });
    harnessProgram = { harness, path: checked.program };
  }

  // With the trustRepository setting on, record the harness's trust for the
  // repository's main checkout before the claim and the start, so Claude or
  // Copilot does not stop at its trust question (ADR 0042, ADR 0049). A
  // Copilot session never gets Claude's trust.
  if (harness === "claude" || harness === "copilot") {
    const trust =
      harness === "claude"
        ? trustBeforeClaude(
            runner,
            repositoryPath,
            dependencies.claudeTrust ?? claudeTrustFor(environment, homeDirectory),
          )
        : trustBeforeCopilot(
            runner,
            repositoryPath,
            dependencies.copilotTrust ?? copilotTrustFor(environment, homeDirectory),
          );
    for (const text of trust.warnings) if (!warnings.includes(text)) warnings.push(text);
    if (trust.trusted) baseDetails.trusted_repository = trust.trusted;
    if (trust.failure) baseDetails.trust_warning = trust.failure;
  }

  // Claim the change for this machine, with where the merge request will come
  // from, before any Herdr call (ADR 0009). Another machine's claim, a
  // mismatch, or a failed claim stops before a worktree exists. A later stop
  // keeps the claim; a resume on this machine claims again, which changes
  // nothing.
  if (recordedChange) {
    const recordedRemote = recordedChange.remote ?? undefined;
    const recordedBranch = recordedChange.branch ?? undefined;
    if (
      trackable &&
      ((recordedRemote !== undefined && recordedRemote !== origin) ||
        (recordedBranch !== undefined && recordedBranch !== options.branch))
    ) {
      return stop(
        "branch-mismatch",
        `the Logbook records remote ${recordedRemote ?? "(none)"} and branch ${recordedBranch ?? "(none)"}, ` +
          `but this delegation uses remote ${origin} and branch ${options.branch}. No prompt was sent.`,
        baseDetails,
      );
    }
    // A claim by this machine without a remote, such as the watcher's for a
    // change queued without one, keeps its fields; the remote is recorded
    // after it.
    const claimedHere = recordedChange.claimedBy === machine;
    const addRemote = trackable && claimedHere && recordedRemote === undefined;
    const claimed = await dependencies.logbook.claim(
      options.changeId,
      trackable && !addRemote ? { machine, remote: origin, branch: options.branch } : { machine },
    );
    if (!claimed.ok)
      return forward(
        claimed.failure?.code ?? (claimed.refused ? "refused" : "external"),
        `${claimed.error.replace(/\.$/, "")}. Nothing was delegated.`,
        { ...keeping(baseDetails, warnings), ...claimed.failure?.details },
      );
    baseDetails.claimed = true;
    warnings.push(...claimed.warnings);
    // Read before the record below: a successful claim is pushed, but the
    // record may only sync with a warning, and a link to an unpushed commit
    // would not open. Without an origin remote, the agent opens no merge
    // request to link from.
    if (origin !== undefined) {
      const links = await documentLinks(dependencies.logbook, options.changeId, template);
      warnings.push(...links.readWarnings.filter((text) => !warnings.includes(text)));
      if (links.warning) warnings.push(links.warning);
      promptValues.document_links = links.section;
      promptValues.merge_request = fillTemplate(mergeRequestSection(template, origin), promptValues);
    }
    if (addRemote) {
      const recorded = await dependencies.logbook.record(options.changeId, {
        remote: origin,
        ...(recordedBranch === undefined ? { branch: options.branch } : {}),
      });
      if (!recorded.ok)
        return forward(recorded.failure?.code ?? "external", recorded.error, {
          ...keeping(baseDetails, warnings),
          ...recorded.failure?.details,
        });
      warnings.push(...recorded.warnings);
    }
  }

  if (!options.resume) {
    const defaultBranchWarning = fastForwardDefaultBranch(
      runner,
      repositoryPath,
      repository.defaultBranch,
      resolvedBase.ref === `origin/${repository.defaultBranch}`,
    );
    if (defaultBranchWarning) {
      warnings.push(defaultBranchWarning);
      baseDetails.default_branch_warning = defaultBranchWarning;
    }
  }
  if (warnings.length) baseDetails.warnings = warnings;

  const paneOptions: PrepareOptions & { model?: string } = {
    repositoryPath,
    branch: options.branch,
    base: resolvedBase.ref,
    harnessType: harness,
    harnessTypeGiven: options.harnessTypeGiven,
    resume: options.resume,
    timeoutMs: options.timeoutMs,
    herdrName: herdrAgentName(options.changeId, options.unrecorded ?? false),
    // Only herdr-core labels its terminals with the change ID.
    ...(backend === "hc"
      ? {
          changeId: options.changeId,
          harnessProgram,
          ...(harnessModel !== "default" ? { model: harnessModel } : {}),
        }
      : {}),
  };
  const prepared = await dependencies.agentPane.prepare(paneOptions);
  if (!prepared.ok)
    return stop("external", prepared.message, { ...keeping(baseDetails, warnings), ...prepared.details });
  const { ready } = prepared;
  warnings.push(...(ready.warnings ?? []));
  if (warnings.length) baseDetails.warnings = warnings;
  baseDetails.agent = ready.harnessType;
  const paneDetails = { workspace: ready.workspace, worktree: ready.worktreePath, agent_status: ready.status };

  let rendered: string;
  try {
    rendered = renderPrompt(template, ready.mode === "resumed" ? "resume" : "delegate", {
      ...promptValues,
      worktree_path: ready.worktreePath,
    });
  } catch (error) {
    return stop("external", error instanceof Error ? error.message : String(error), {
      ...keeping(baseDetails, warnings),
      ...paneDetails,
    });
  }

  const sent = await ready.send(oneLinePrompt(rendered));
  if (!sent.ok) return stop("external", sent.message, { ...keeping(baseDetails, warnings), ...sent.details });

  return reportStatus(
    ready.mode,
    `${ready.mode === "delegated" ? "Delegation prompt sent." : "Resume prompt sent."}${warning}`,
    {
      ...baseDetails,
      workspace: sent.workspace,
      worktree: ready.worktreePath,
      agent_status: sent.status,
    },
  );
}

// Why the base names no commit: an empty repository gets the steps to fix
// it, which the Bridge leaves to the change owner; any other repository a
// misspelled base.
function missingBaseMessage(runner: Runner, repositoryPath: string, base: string, hasOrigin: boolean): string {
  if (repositoryHasCommits(runner, repositoryPath)) {
    return `Base ${base} does not name a commit in ${repositoryPath}. Nothing was delegated.`;
  }
  return `${emptyRepositoryHint(repositoryPath, base, hasOrigin, "delegate")} Nothing was delegated.`;
}

// The command that resumes a change, with --harness-type when the harness
// type is known, so it is explicit and also right on an older Bridge.
export function resumeCommandFor(changeId: string, branch: string, base: string, harnessType?: string): string {
  const command = `bridge delegate ${changeId} --resume --branch ${branch} --base ${base}`;
  return harnessType ? `${command} --harness-type ${harnessType}` : command;
}

// The harness of a resume without --harness-type: the one the live agent of
// the change names, else the recorded change's harness type, else the
// default. A recorded type that is not a harness type stops the resume.
async function resumeHarness(
  agentPane: AgentPane,
  repositoryPath: string,
  options: DelegateOptions,
  recordedChange: Change | undefined,
): Promise<{ ok: true; harness: HarnessType; live: boolean } | { ok: false; error: string }> {
  const live = await agentPane.existingHarness(repositoryPath, options.branch, options.changeId);
  if (live) return { ok: true, harness: options.harnessTypeGiven ? options.harnessType : live, live: true };
  const recorded = recordedChange?.harnessType;
  if (!recorded) return { ok: true, harness: options.harnessType, live: false };
  if (!isHarnessType(recorded)) {
    return {
      ok: false,
      error: `The recorded harness type '${recorded}' is not one of: ${HARNESS_TYPE_NAMES.join(", ")}. Pass --harness-type. Nothing was delegated.`,
    };
  }
  return { ok: true, harness: options.harnessTypeGiven ? options.harnessType : recorded, live: false };
}

// The agent pane of the backend: a Herdr pane, or an hc terminal.
export function agentPaneFor(backend: Backend | undefined, runner: Runner, runtime: Runtime = realRuntime): AgentPane {
  return backend === "hc" ? createHcAgentPane({ runner, runtime }) : createAgentPane({ runner, runtime });
}
