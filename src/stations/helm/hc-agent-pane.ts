import { homedir } from "node:os";
import type { PaneState } from "../../shared/review-report.ts";
import type { Runner } from "../../shared/types.ts";
import type {
  AgentPane,
  AgentStatus,
  ExistingWorktreeResult,
  PaneDetails,
  PaneFailure,
  PrepareOptions,
  ReadyPane,
  ReviewTab,
  ReviewTabOptions,
  ReviewTabs,
  Runtime,
} from "./agent-pane.ts";
import { createGitWorktree, listGitWorktrees } from "./git-worktree.ts";
import { HARNESS_TYPE_NAMES, isHarnessType, type HarnessType } from "./harness-types.ts";
import {
  AXIS_LABEL,
  CHANGE_LABEL,
  errorText,
  failure,
  HARNESS_LABEL,
  HERDR_SPACE_LABEL,
  hcTerminal,
  hcTerminals,
  herdrSpaceId,
  notReadyMessage,
  ready,
  ROLE_LABEL,
  sendHcPrompt,
  startHcAgent,
  waitForHcAgent,
  type Labels,
} from "./hc-terminals.ts";

export * from "./hc-terminals.ts";

// The herdr-core side of a delegation: the agent pane is a plain hc terminal
// in the change's worktree, labelled with the change ID and its role, that
// runs `pi` or `claude` directly, without a picker (ADR 0029). The checkout
// is a plain Git worktree, and this path never runs `herdr` (ADR 0032). hc's
// JSON may still change, so only `address`, `cwd`, `state`, `status.state`,
// and `labels` are read. This is the only helm module that runs `hc`.

export function createHcAgentPane({
  runner,
  runtime,
  homeDirectory = homedir(),
}: {
  runner: Runner;
  runtime: Runtime;
  homeDirectory?: string;
}): AgentPane {
  return {
    async existingWorktree(repositoryPath, branch): Promise<ExistingWorktreeResult> {
      let worktrees;
      try {
        worktrees = listGitWorktrees(runner, repositoryPath).filter((worktree) => worktree.branch === branch);
      } catch (error) {
        return failure(error instanceof Error ? error.message : String(error));
      }
      if (worktrees.length > 1) return failure(`More than one Git worktree uses branch ${branch}.`);
      return worktrees.length === 0 ? { ok: true } : { ok: true, path: worktrees[0].path };
    },
    async existingHarness(_repositoryPath, _branch, changeId): Promise<HarnessType | undefined> {
      if (!changeId) return undefined;
      const terminals = hcTerminals(runner, { [CHANGE_LABEL]: changeId, [ROLE_LABEL]: "implementation" });
      if (!terminals.ok || terminals.addresses.length !== 1) return undefined;
      const named = hcTerminal(runner, terminals.addresses[0]).labels[HARNESS_LABEL];
      return named && isHarnessType(named) ? named : undefined;
    },
    prepare: (options) => prepare(runner, runtime, homeDirectory, options),
  };
}

async function prepare(
  runner: Runner,
  runtime: Runtime,
  homeDirectory: string,
  options: PrepareOptions,
): Promise<{ ok: true; ready: ReadyPane } | PaneFailure> {
  if (!options.changeId) return failure("The hc agent pane needs the change ID to label its terminal.");
  const labels = { [CHANGE_LABEL]: options.changeId, [ROLE_LABEL]: "implementation" };
  const model = (options as PrepareOptions & { model?: string }).model;
  const warnings: string[] = [];

  let existing;
  try {
    existing = listGitWorktrees(runner, options.repositoryPath).filter(
      (worktree) => worktree.branch === options.branch,
    );
  } catch (error) {
    return failure(error instanceof Error ? error.message : String(error));
  }
  const terminals = hcTerminals(runner, labels);
  if (!terminals.ok) return failure(`${terminals.error}; refusing to assume the agent is missing`);
  if (terminals.addresses.length > 1) {
    return failure(
      `More than one hc terminal is labelled ${CHANGE_LABEL}=${options.changeId} and ${ROLE_LABEL}=implementation (${terminals.addresses.join(", ")}); refusing to choose one.`,
    );
  }

  let worktreePath: string;
  let mode: ReadyPane["mode"];
  let agent: HarnessType = options.harnessType;
  let found: Pick<PaneDetails, "agent"> = {};
  let address = terminals.addresses[0];
  let status: AgentStatus = "missing";
  let existingLabels: Labels | undefined;

  if (existing.length === 1) {
    worktreePath = existing[0].path;
    if (address) {
      const terminal = hcTerminal(runner, address);
      if (terminal.error)
        return failure(`${terminal.error}; refusing to assume the agent is missing`, {
          worktree: worktreePath,
          agent_status: terminal.status,
        });
      status = terminal.status;
      existingLabels = terminal.labels;
      const named = terminal.labels[HARNESS_LABEL];
      if (named) {
        if (options.harnessTypeGiven && named !== options.harnessType) {
          return failure(
            `The worktree's agent is '${named}'. Resume it without --harness-type or with --harness-type ${named}. No prompt was sent.`,
            {
              agent: named,
              worktree: worktreePath,
              agent_status: status,
            },
          );
        }
        if (!isHarnessType(named) && !options.harnessTypeGiven) {
          return failure(
            `The worktree's agent is unknown. Resume it with --harness-type <${HARNESS_TYPE_NAMES.join("|")}>. No prompt was sent.`,
            {
              agent: named,
              worktree: worktreePath,
              agent_status: status,
            },
          );
        }
        if (isHarnessType(named)) agent = named;
        found = { agent: named };
      }
      if (status === "working" || status === "blocked") {
        return failure(`The existing worktree has an agent with status '${status}'. No prompt was sent.`, {
          ...found,
          worktree: worktreePath,
          agent_status: status,
        });
      }
    }
    if (!options.resume) {
      return failure(`The existing worktree has status '${status}'. Ask the owner before using --resume.`, {
        ...found,
        worktree: worktreePath,
        agent_status: status,
      });
    }
    if (address && ready(status) && existingLabels && !(HERDR_SPACE_LABEL in existingLabels)) {
      const labelled = runner.run("hc", ["label", address, `${HERDR_SPACE_LABEL}=${herdrSpaceId(options.changeId)}`]);
      if (labelled.code !== 0) {
        const error = errorText(labelled.stdout, labelled.stderr) || `exit code ${labelled.code}`;
        warnings.push(`could not show hc terminal ${address} in herdr-app: ${error}`);
      }
    }
    mode = "resumed";
  } else if (existing.length > 1) {
    return failure(`More than one Git worktree uses branch ${options.branch}.`);
  } else {
    if (address) {
      return failure(
        `hc terminal ${address} is labelled ${CHANGE_LABEL}=${options.changeId}, but no worktree uses branch ${options.branch}. No prompt was sent.`,
      );
    }
    try {
      worktreePath = createGitWorktree(
        runner,
        options.repositoryPath,
        options.branch,
        options.base,
        homeDirectory,
      ).path;
    } catch (error) {
      return failure(`Could not create the worktree: ${error instanceof Error ? error.message : String(error)}`);
    }
    mode = "delegated";
  }

  // Without a live agent, start one and wait until it is ready.
  if (!address || !ready(status)) {
    const program = options.harnessProgram?.harness === agent ? options.harnessProgram.path : undefined;
    const started = startHcAgent(runner, {
      cwd: worktreePath,
      agent,
      labels,
      name: options.herdrName,
      program,
      model,
      allowAllTools: true,
    });
    if (!started.ok) return failure(started.error, { ...found, worktree: worktreePath, agent_status: "missing" });
    address = started.address;
    const waited = await waitForHcAgent(runner, address, options.timeoutMs, runtime);
    status = waited.status;
    if (waited.timedOut) {
      return failure(
        `No ready agent appeared within ${options.timeoutMs / 1000} seconds. Check hc terminal ${address} before continuing.`,
        {
          ...found,
          worktree: worktreePath,
          agent_status: status,
        },
      );
    }
    if (!ready(status)) {
      return failure(notReadyMessage(runner, status, address, "agent", agent), {
        ...found,
        worktree: worktreePath,
        agent_status: status,
      });
    }
  }

  const readyAddress = address;
  return {
    ok: true,
    ready: {
      mode,
      harnessType: agent,
      worktreePath,
      status,
      ...(warnings.length ? { warnings } : {}),
      async send(prompt) {
        const sent = sendHcPrompt(runner, readyAddress, prompt, agent);
        if (!sent.ok) return failure(sent.error, { ...found, worktree: worktreePath, agent_status: sent.status });
        return { ok: true, status: sent.status === "missing" ? status : sent.status };
      },
    },
  };
}

// Review terminals: one hc terminal per review axis in the worktree, each with
// a fresh agent session, labelled with the change ID and the axis (ADR 0027).
// herdr-core has no harness picker, so a review there needs a harness type.
export function createHcReviewTabs({ runner, runtime }: { runner: Runner; runtime: Runtime }): ReviewTabs {
  return { open: async (options) => openReviewTerminal(runner, runtime, options) };
}

function openReviewTerminal(
  runner: Runner,
  runtime: Runtime,
  options: ReviewTabOptions,
): { ok: true; tab: ReviewTab } | PaneFailure {
  const details: PaneDetails = { worktree: options.worktreePath };
  const agent = options.harnessType;
  if (!agent) {
    return failure(
      `herdr-core has no harness picker. Pass --harness-type <${HARNESS_TYPE_NAMES.join("|")}>. No prompt was sent.`,
      details,
    );
  }
  if (!options.changeId || !options.axis)
    return failure("An hc review terminal needs the change ID and the axis to label it.", details);
  const started = startHcAgent(runner, {
    cwd: options.worktreePath,
    agent,
    program: options.harnessProgram,
    labels: { [CHANGE_LABEL]: options.changeId, [ROLE_LABEL]: "review", [AXIS_LABEL]: options.axis },
  });
  if (!started.ok) return failure(started.error, { ...details, agent_status: "missing" });
  const address = started.address;
  return {
    ok: true,
    tab: {
      pane: address,
      workspace: options.workspace,
      async send(prompt) {
        const waited = await waitForHcAgent(runner, address, options.timeoutMs, runtime);
        if (waited.timedOut) {
          return failure(
            `No ready agent appeared in hc terminal ${address} within ${options.timeoutMs / 1000} seconds. No prompt was sent.`,
            {
              ...details,
              agent,
              agent_status: waited.status,
            },
          );
        }
        if (!ready(waited.status)) {
          return failure(notReadyMessage(runner, waited.status, address, "review agent", agent), {
            ...details,
            agent,
            agent_status: waited.status,
          });
        }
        const sent = sendHcPrompt(runner, address, prompt, agent);
        if (!sent.ok) return failure(sent.error, { ...details, agent, agent_status: sent.status });
        return { ok: true, harnessType: agent, status: sent.status === "missing" ? waited.status : sent.status };
      },
    },
  };
}

// The agent status of a review agent's hc terminal for the watcher's end
// check: `gone` once the terminal or its program is gone, and `unknown` when
// hc does not answer or the agent reports no status.
export function hcReviewPaneState(runner: Runner, address: string): PaneState {
  const terminal = hcTerminal(runner, address);
  if (terminal.notFound || terminal.status === "missing") return "gone";
  if (terminal.error || terminal.status === "unknown") return "unknown";
  return terminal.status;
}

// Ends the programs of the change's live hc terminals, for the cleanup of a
// merged change. Returns the first failure, or undefined.
export function endHcTerminals(runner: Runner, changeId: string): string | undefined {
  const terminals = hcTerminals(runner, { [CHANGE_LABEL]: changeId });
  if (!terminals.ok) return terminals.error;
  for (const address of terminals.addresses) {
    const killed = runner.run("hc", ["kill", address, "--json"]);
    if (killed.code !== 0)
      return `hc kill ${address} failed: ${errorText(killed.stdout, killed.stderr) || `exit code ${killed.code}`}`;
  }
  return undefined;
}

// Whether hc lists a terminal of the change, finished ones too. A hc that
// does not answer lists none.
export function hcHoldsChange(runner: Runner, changeId: string): boolean {
  const terminals = hcTerminals(runner, { [CHANGE_LABEL]: changeId }, true);
  return terminals.ok && terminals.addresses.length > 0;
}
