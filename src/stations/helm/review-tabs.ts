import { fileURLToPath } from "node:url";
import { record } from "../../shared/json.ts";
import type { PaneState } from "../../shared/review-report.ts";
import type { Runner } from "../../shared/types.ts";
import type { AgentStatus, PaneDetails, PaneFailure, Runtime } from "./agent-pane.ts";
import { isHarnessType, type HarnessType } from "./harness-types.ts";
import {
  blocked,
  failure,
  getPaneStatus,
  herdrResult,
  paneShowsPicker,
  POLL_INTERVAL_MS,
  prepareAgent,
  sendPrompt,
  shellInForeground,
  waitForAgent,
} from "./herdr-pane.ts";

// The harness picker, which a new tab starts in its plain shell.
export const PICKER_PATH = fileURLToPath(new URL("../../../scripts/start-agent.sh", import.meta.url));

// The variable that makes the harness picker start Copilot with --allow-all-tools.
const ALLOW_ALL_VARIABLE = "NAUTILUS_HARNESS_ALLOW_ALL";

export type ReviewTabOptions = {
  workspace: string;
  worktreePath: string;
  label: string;
  // Answers the picker with this harness type; without one the picker stays
  // open for the change owner.
  harnessType?: HarnessType | undefined;
  // The absolute path the harness check found for harnessType; herdr-core
  // starts the review agent by it.
  harnessProgram?: string | undefined;
  timeoutMs: number;
  // A Herdr agent name, used only when the agent must be started in a plain
  // shell.
  herdrName: string;
  pickerPath?: string;
  // Starts Copilot with --allow-all-tools: a specify session sets it, a review
  // never does (constitution rule II, ADR 0050).
  allowAllTools?: boolean;
  // The change ID and review axis that herdr-core terminals are labelled
  // with; Herdr TUI does not use them.
  changeId?: string;
  axis?: string;
};

export type ReviewTab = {
  tab?: string | undefined;
  pane: string;
  workspace: string;
  // Waits for an idle agent in the tab, then sends the one-line prompt.
  send(prompt: string): Promise<{ ok: true; harnessType: HarnessType; status: AgentStatus } | PaneFailure>;
};

export type ReviewTabs = {
  open(options: ReviewTabOptions): Promise<{ ok: true; tab: ReviewTab } | PaneFailure>;
};

// Review tabs open in an existing worktree's workspace, each with a fresh
// agent session (ADR 0023).
export function createReviewTabs({ runner, runtime }: { runner: Runner; runtime: Runtime }): ReviewTabs {
  return { open: (options) => openReviewTab(runner, runtime, options) };
}

function shellQuoted(value: string): string {
  return `'${value.replaceAll("'", "'\\''")}'`;
}

// A new tab's root pane runs a plain shell, so the harness picker is started
// in it. An agent or a picker that a layout started is taken as it is.
async function startPicker(
  runner: Runner,
  runtime: Runtime,
  paneId: string,
  pickerPath: string,
  timeoutMs: number,
  allowAllTools: boolean,
): Promise<{
  status: AgentStatus;
  agent?: string | undefined;
  workspace?: string | undefined;
  error?: string | undefined;
}> {
  const deadline = runtime.now() + timeoutMs;
  let started = false;
  while (true) {
    const current = getPaneStatus(runner, paneId);
    if (current.agent || paneShowsPicker(runner, paneId)) return current;
    if (!started && shellInForeground(runner, paneId)) {
      const run = runner.run("herdr", [
        "pane",
        "run",
        paneId,
        `${allowAllTools ? `${ALLOW_ALL_VARIABLE}=1 ` : ""}${shellQuoted(pickerPath)}`,
      ]);
      if (run.code !== 0) {
        return {
          ...current,
          error: `Could not start the harness picker in the review tab: ${(run.stderr || run.stdout).trim()}`,
        };
      }
      started = true;
      continue;
    }
    const remaining = deadline - runtime.now();
    if (remaining <= 0) {
      return {
        ...current,
        error: `The review tab showed no shell, picker, or agent within ${timeoutMs / 1000} seconds. Check the Herdr workspace.`,
      };
    }
    await runtime.sleep(Math.min(POLL_INTERVAL_MS, remaining));
  }
}

async function openReviewTab(
  runner: Runner,
  runtime: Runtime,
  options: ReviewTabOptions,
): Promise<{ ok: true; tab: ReviewTab } | PaneFailure> {
  const details: PaneDetails = { workspace: options.workspace, worktree: options.worktreePath };
  const created = runner.run("herdr", [
    "tab",
    "create",
    "--workspace",
    options.workspace,
    "--cwd",
    options.worktreePath,
    "--label",
    options.label,
    "--no-focus",
  ]);
  if (created.code !== 0) {
    return failure(`Could not open a Herdr tab: ${(created.stderr || created.stdout).trim()}`, details);
  }
  let paneId: string | undefined;
  let tabId: string | undefined;
  try {
    const result = herdrResult(created.stdout, "herdr tab create");
    const rootPane = record(result.root_pane);
    paneId = typeof rootPane?.pane_id === "string" ? rootPane.pane_id : undefined;
    const tab = record(result.tab);
    tabId =
      typeof tab?.tab_id === "string" ? tab.tab_id : typeof rootPane?.tab_id === "string" ? rootPane.tab_id : undefined;
  } catch (error) {
    return failure(error instanceof Error ? error.message : String(error), details);
  }
  if (!paneId) return failure("Herdr opened a tab but returned no root pane.", details);

  const allowAllTools = options.allowAllTools === true;
  const picker = await startPicker(
    runner,
    runtime,
    paneId,
    options.pickerPath ?? PICKER_PATH,
    options.timeoutMs,
    allowAllTools,
  );
  if (picker.error) return failure(picker.error, { ...details, agent_status: picker.status });
  if (options.harnessType) {
    const prepared = await prepareAgent(
      runner,
      paneId,
      options.harnessType,
      options.herdrName,
      options.timeoutMs,
      runtime,
      allowAllTools,
    );
    if (prepared.error) return failure(prepared.error, { ...details, agent_status: prepared.status });
  }

  const readyPaneId = paneId;
  return {
    ok: true,
    tab: {
      tab: tabId,
      pane: readyPaneId,
      workspace: options.workspace,
      async send(prompt) {
        const deadline = runtime.now() + options.timeoutMs;
        let agent = options.harnessType;
        // Without a harness type the change owner answers the picker; the
        // prompt goes to the agent they picked.
        while (!agent) {
          const current = getPaneStatus(runner, readyPaneId);
          if (current.agent && isHarnessType(current.agent)) {
            agent = current.agent;
            break;
          }
          const remaining = deadline - runtime.now();
          if (remaining <= 0) {
            return failure(
              `No harness type was picked in the review tab within ${options.timeoutMs / 1000} seconds. No prompt was sent.`,
              {
                ...details,
                agent_status: current.status,
              },
            );
          }
          await runtime.sleep(Math.min(POLL_INTERVAL_MS, remaining));
        }
        const ready = await waitForAgent(runner, readyPaneId, Math.max(0, deadline - runtime.now()), runtime);
        if (ready.timedOut) {
          return failure(
            `No ready agent appeared in the review tab within ${options.timeoutMs / 1000} seconds. No prompt was sent.`,
            {
              ...details,
              agent: agent,
              agent_status: ready.status,
            },
          );
        }
        if (ready.status !== "idle") {
          return failure(
            `The review agent became '${ready.status}' before the prompt was sent. No prompt was sent.${blocked(runner, readyPaneId, agent, ready.status)}`,
            {
              ...details,
              agent: agent,
              agent_status: ready.status,
            },
          );
        }
        const sent = await sendPrompt({
          runner,
          paneId: readyPaneId,
          agent,
          prompt,
          deadline,
          workspace: options.workspace,
          runtime,
        });
        if (!sent.sent) return failure(sent.message, { ...details, agent, agent_status: sent.status ?? ready.status });
        const final = getPaneStatus(runner, readyPaneId);
        return { ok: true, harnessType: agent, status: final.status === "missing" ? ready.status : final.status };
      },
    },
  };
}

// The agent status of a review agent's pane for the watcher's end check:
// `gone` only when Herdr lists its panes and this one is not among them, and
// `unknown` when Herdr does not answer.
export function reviewPaneState(runner: Runner, paneId: string): PaneState {
  const current = getPaneStatus(runner, paneId);
  if (!current.error) {
    if (current.status === "missing") return "gone";
    return current.status;
  }
  const list = runner.run("herdr", ["pane", "list"]);
  if (list.code !== 0) return "unknown";
  try {
    const panes = herdrResult(list.stdout, "herdr pane list").panes;
    if (!Array.isArray(panes)) return "unknown";
    return panes.some((pane) => record(pane)?.pane_id === paneId) ? "unknown" : "gone";
  } catch {
    return "unknown";
  }
}
