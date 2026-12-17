import { resolve } from "node:path";
import type { JsonRecord, Runner } from "../../shared/types.ts";
import { HARNESS_TYPE_NAMES, isHarnessType, type HarnessType } from "./harness-types.ts";
import {
  failure,
  findPane,
  getPaneStatus,
  openedWorktree,
  blocked,
  sendPrompt,
  prepareAgent,
  waitForAgent,
  worktreeList,
} from "./herdr-pane.ts";

export { createReviewTabs, PICKER_PATH, reviewPaneState } from "./review-tabs.ts";
export type { ReviewTab, ReviewTabOptions, ReviewTabs } from "./review-tabs.ts";

// The agent pane is the Herdr pane in a delegation's worktree where the
// implementation agent runs. This module holds the Herdr side of a delegation:
// the worktree, the pane, the resume rules, the harness picker, the ready wait,
// and sending the prompt. It is the only helm module that runs `herdr`.

export type AgentStatus = "idle" | "working" | "blocked" | "done" | "unknown" | "missing";
export type Runtime = { now(): number; sleep(milliseconds: number): Promise<void> };

export type PrepareOptions = {
  repositoryPath: string;
  branch: string;
  base: string;
  harnessType: HarnessType;
  harnessTypeGiven: boolean;
  resume: boolean;
  timeoutMs: number;
  // The change's Herdr agent name, for an agent started in a plain shell.
  herdrName: string;
  // The change ID that herdr-core terminals are labelled with; Herdr TUI
  // does not use it.
  changeId?: string | undefined;
  // The absolute path the harness check found for a harness. herdr-core
  // starts that harness by it; Herdr TUI starts the harness by name.
  harnessProgram?: { harness: HarnessType; path: string } | undefined;
};

// The report fields a failure knows. `agent` is the worktree's agent once a
// resume finds it.
export type PaneDetails = {
  agent?: string | undefined;
  workspace?: string | undefined;
  worktree?: string;
  agent_status?: AgentStatus;
};
export type PaneFailure = { ok: false; message: string; details: PaneDetails };

export type ReadyPane = {
  mode: "delegated" | "resumed";
  harnessType: HarnessType;
  worktreePath: string;
  workspace?: string | undefined;
  status: AgentStatus;
  warnings?: string[];
  // Sends the one-line prompt and reads the final status.
  send(prompt: string): Promise<{ ok: true; workspace?: string | undefined; status: AgentStatus } | PaneFailure>;
};

export type ExistingWorktreeResult = { ok: true; path?: string } | PaneFailure;

export type AgentPane = {
  existingWorktree(repositoryPath: string, branch: string): Promise<ExistingWorktreeResult>;
  // The harness that the agent of the branch's existing worktree names, read
  // before a resume's claim for the harness check. Undefined when there is no
  // such agent or it cannot be read; prepare reports those cases.
  existingHarness(repositoryPath: string, branch: string, changeId?: string): Promise<HarnessType | undefined>;
  prepare(options: PrepareOptions): Promise<{ ok: true; ready: ReadyPane } | PaneFailure>;
};

export function createAgentPane({ runner, runtime }: { runner: Runner; runtime: Runtime }): AgentPane {
  return {
    async existingWorktree(repositoryPath, branch) {
      let worktrees: JsonRecord[];
      try {
        worktrees = worktreeList(runner, repositoryPath);
      } catch (error) {
        return failure(error instanceof Error ? error.message : String(error));
      }
      const existing = worktrees.filter((worktree) => worktree.branch === branch);
      if (existing.length > 1) return failure(`More than one Herdr worktree uses branch ${branch}.`);
      if (existing.length === 0) return { ok: true };
      if (typeof existing[0].path !== "string") return failure("Herdr did not return the existing worktree path.");
      return { ok: true, path: resolve(existing[0].path) };
    },
    async existingHarness(repositoryPath, branch) {
      try {
        const existing = worktreeList(runner, repositoryPath).filter((worktree) => worktree.branch === branch);
        if (existing.length !== 1 || typeof existing[0].path !== "string") return undefined;
        const pane = findPane(runner, existing[0], resolve(existing[0].path));
        return pane.agent && isHarnessType(pane.agent) ? pane.agent : undefined;
      } catch {
        // The harness is only a hint; without Herdr's answer there is none.
        return undefined;
      }
    },
    prepare: (options) => prepare(runner, runtime, options),
  };
}

async function prepare(
  runner: Runner,
  runtime: Runtime,
  options: PrepareOptions,
): Promise<{ ok: true; ready: ReadyPane } | PaneFailure> {
  let worktrees: JsonRecord[];
  try {
    worktrees = worktreeList(runner, options.repositoryPath);
  } catch (error) {
    return failure(error instanceof Error ? error.message : String(error));
  }
  const existing = worktrees.filter((worktree) => worktree.branch === options.branch);
  if (existing.length > 1) {
    return failure(`More than one Herdr worktree uses branch ${options.branch}.`);
  }

  let paneId: string | undefined;
  let workspace: string | undefined;
  let worktreePath = "";
  let status: AgentStatus = "missing";
  let mode: "delegated" | "resumed";
  let needsReadyWait = false;
  let sendDeadline: number | undefined;
  let agent: string = options.harnessType;
  // The worktree's agent, once a resume finds it, names the agent in every
  // later failure.
  let found: Pick<PaneDetails, "agent"> = {};

  if (existing.length === 1) {
    const item = existing[0];
    if (typeof item.path !== "string") return failure("Herdr did not return the existing worktree path.");
    worktreePath = resolve(item.path);
    const pane = findPane(runner, item, worktreePath);
    if (pane.error) {
      return failure(pane.error, { workspace: pane.workspace, worktree: worktreePath, agent_status: pane.status });
    }
    paneId = pane.paneId;
    workspace = pane.workspace;
    status = pane.status;
    if (pane.agent) {
      if (options.harnessTypeGiven && pane.agent !== options.harnessType) {
        return failure(
          `The worktree's agent is '${pane.agent}'. Resume it without --harness-type or with --harness-type ${pane.agent}. No prompt was sent.`,
          {
            agent: pane.agent,
            workspace,
            worktree: worktreePath,
            agent_status: status,
          },
        );
      }
      agent = pane.agent;
      found = { agent };
    }
    if (status === "working" || status === "blocked") {
      return failure(`The existing worktree has an agent with status '${status}'. No prompt was sent.`, {
        ...found,
        workspace,
        worktree: worktreePath,
        agent_status: status,
      });
    }
    if (!options.resume) {
      return failure(`The existing worktree has status '${status}'. Ask the owner before using --resume.`, {
        ...found,
        workspace,
        worktree: worktreePath,
        agent_status: status,
      });
    }
    // Sending checks the agent in the foreground, so do not guess an agent Herdr
    // does not name.
    if (pane.hasAgent && !(pane.agent && isHarnessType(pane.agent)) && !options.harnessTypeGiven) {
      return failure(
        `The worktree's agent is unknown. Resume it with --harness-type <${HARNESS_TYPE_NAMES.join("|")}>. No prompt was sent.`,
        {
          ...found,
          workspace,
          worktree: worktreePath,
          agent_status: status,
        },
      );
    }
    mode = "resumed";
    if (paneId && !pane.hasAgent) needsReadyWait = true;
    if (!paneId || status === "missing") {
      const openResult = runner.run("herdr", ["worktree", "open", "--path", worktreePath, "--no-focus"]);
      if (openResult.code !== 0) {
        return failure(`Could not open the existing worktree: ${(openResult.stderr || openResult.stdout).trim()}`, {
          ...found,
          workspace,
          worktree: worktreePath,
          agent_status: "missing",
        });
      }
      try {
        const opened = openedWorktree(openResult.stdout, "herdr worktree open");
        paneId = opened.paneId;
        worktreePath = opened.worktreePath ?? worktreePath;
        workspace = opened.workspace ?? workspace;
      } catch (error) {
        return failure(error instanceof Error ? error.message : String(error), {
          ...found,
          worktree: worktreePath,
          agent_status: "missing",
        });
      }
      if (!paneId) {
        return failure("Herdr opened the worktree but returned no root pane.", {
          ...found,
          workspace,
          worktree: worktreePath,
          agent_status: "missing",
        });
      }
      needsReadyWait = true;
    }
  } else {
    const createResult = runner.run("herdr", [
      "worktree",
      "create",
      "--cwd",
      options.repositoryPath,
      "--branch",
      options.branch,
      "--base",
      options.base,
      "--no-focus",
    ]);
    if (createResult.code !== 0) {
      return failure(`Could not create the Herdr worktree: ${(createResult.stderr || createResult.stdout).trim()}`);
    }
    try {
      const created = openedWorktree(createResult.stdout, "herdr worktree create");
      paneId = created.paneId;
      worktreePath = created.worktreePath ?? "";
      workspace = created.workspace;
    } catch (error) {
      return failure(error instanceof Error ? error.message : String(error));
    }
    if (!paneId || !worktreePath) {
      return failure("Herdr created a worktree but returned no root pane or worktree path.");
    }
    mode = "delegated";
    needsReadyWait = true;
  }

  if (!paneId) {
    return failure("No Herdr pane is available for this worktree.", {
      ...found,
      workspace,
      worktree: worktreePath,
      agent_status: status,
    });
  }

  // The prompt is sent to the started agent, so both use the same harness type.
  const promptAgent: HarnessType = isHarnessType(agent) ? agent : options.harnessType;

  if (needsReadyWait) {
    sendDeadline = runtime.now() + options.timeoutMs;
    const prepared = await prepareAgent(
      runner,
      paneId,
      promptAgent,
      options.herdrName,
      options.timeoutMs,
      runtime,
      true,
    );
    if (prepared.error) {
      return failure(prepared.error, {
        ...found,
        workspace: prepared.workspace ?? workspace,
        worktree: worktreePath,
        agent_status: prepared.status,
      });
    }
    const ready = await waitForAgent(runner, paneId, Math.max(0, sendDeadline - runtime.now()), runtime);
    status = ready.status;
    workspace = ready.workspace ?? workspace;
    if (ready.timedOut) {
      return failure(
        `No ready agent appeared within ${options.timeoutMs / 1000} seconds. Check the Herdr workspace before continuing.`,
        {
          ...found,
          workspace,
          worktree: worktreePath,
          agent_status: status,
        },
      );
    }
    if (status !== "idle") {
      return failure(
        `The Herdr agent became '${status}' before the prompt was sent. No prompt was sent.${blocked(runner, paneId, promptAgent, status)}`,
        {
          ...found,
          workspace,
          worktree: worktreePath,
          agent_status: status,
        },
      );
    }
  }

  const readyPaneId = paneId;
  return {
    ok: true,
    ready: {
      mode,
      harnessType: promptAgent,
      worktreePath,
      workspace,
      status,
      async send(prompt) {
        // Without a ready wait, the send deadline starts at the send.
        const deadline = sendDeadline ?? runtime.now() + options.timeoutMs;
        const sent = await sendPrompt({
          runner,
          paneId: readyPaneId,
          agent: promptAgent,
          prompt,
          deadline,
          workspace,
          runtime,
        });
        if (!sent.sent) {
          return failure(sent.message, {
            ...found,
            workspace: sent.workspace ?? workspace,
            worktree: worktreePath,
            agent_status: sent.status ?? status,
          });
        }
        const finalStatus = getPaneStatus(runner, readyPaneId);
        return {
          ok: true,
          status: finalStatus.status === "missing" ? status : finalStatus.status,
          workspace: finalStatus.workspace ?? workspace,
        };
      },
    },
  };
}
