import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseJson, record, successful } from "../../shared/json.ts";
import { outputExcerpt } from "../../shared/output-excerpt.ts";
import type { PaneState } from "../../shared/review-report.ts";
import type { CommandResult, JsonRecord, Runner } from "../../shared/types.ts";
import { HARNESS_TYPE_NAMES, HARNESS_TYPES, isHarnessType, type HarnessType } from "./harness-types.ts";
import { blockedDetails } from "./harness-check.ts";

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

const POLL_INTERVAL_MS = 1_000;
const HERDR_LINE_LIMIT_BYTES = 1_024;
// Herdr Plus fills a new root pane within a second; wait longer before
// treating the pane as a plain shell.
const GRACE_PERIOD_MS = 10_000;
const PICKER_MARKER = "Nautilus harness type?";
const SETUP_GUIDE = "guide/herdr-setup.md";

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

function failure(message: string, details: PaneDetails = {}): PaneFailure {
  return { ok: false, message, details };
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
    const prepared = await prepareAgent(runner, paneId, promptAgent, options.herdrName, options.timeoutMs, runtime);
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

// The harness picker, which a new tab starts in its plain shell.
export const PICKER_PATH = fileURLToPath(new URL("../../../scripts/start-agent.sh", import.meta.url));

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
      const run = runner.run("herdr", ["pane", "run", paneId, shellQuoted(pickerPath)]);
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

  const picker = await startPicker(runner, runtime, paneId, options.pickerPath ?? PICKER_PATH, options.timeoutMs);
  if (picker.error) return failure(picker.error, { ...details, agent_status: picker.status });
  if (options.harnessType) {
    const prepared = await prepareAgent(
      runner,
      paneId,
      options.harnessType,
      options.herdrName,
      options.timeoutMs,
      runtime,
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

const HERDR_LINE_LIMIT_MESSAGE = new RegExp(
  `^input contains a \\d+-byte line but the terminal is in canonical mode with a ${HERDR_LINE_LIMIT_BYTES}-byte limit; wait for the shell prompt and retry$`,
);

function isLineLimitRefusal(result: CommandResult): boolean {
  if (result.code === 0) return false;
  try {
    const response = record(JSON.parse(result.stderr));
    const error = record(response?.error);
    return (
      error?.code === "pane_send_failed" &&
      typeof error.message === "string" &&
      HERDR_LINE_LIMIT_MESSAGE.test(error.message)
    );
  } catch {
    return false;
  }
}

function herdrResult(output: string, label: string): JsonRecord {
  const parsed = record(parsedOutput(output, label));
  if (!parsed) throw new Error(`${label} returned an invalid response: ${outputExcerpt(output)}`);
  const result = record(parsed.result) ?? parsed;
  return result;
}

function parsedOutput(output: string, label: string): unknown {
  try {
    return parseJson(output, label);
  } catch {
    throw new Error(`${label} returned invalid JSON: ${outputExcerpt(output)}`);
  }
}

// `herdr worktree create` and `herdr worktree open` answer in the same shape.
function openedWorktree(
  output: string,
  label: string,
): { paneId?: string | undefined; worktreePath?: string | undefined; workspace?: string | undefined } {
  const result = herdrResult(output, label);
  const rootPane = record(result.root_pane);
  const worktree = record(result.worktree);
  const workspace = record(result.workspace);
  return {
    paneId: typeof rootPane?.pane_id === "string" ? rootPane.pane_id : undefined,
    worktreePath: typeof worktree?.path === "string" ? resolve(worktree.path) : undefined,
    workspace:
      typeof workspace?.id === "string"
        ? workspace.id
        : typeof rootPane?.workspace_id === "string"
          ? rootPane.workspace_id
          : undefined,
  };
}

function extractPane(value: unknown): JsonRecord | undefined {
  const outer = record(value);
  if (!outer) return undefined;
  return record(outer.pane) ?? outer;
}

function getPaneStatus(
  runner: Runner,
  paneId: string,
): {
  status: AgentStatus;
  agent?: string | undefined;
  hasAgent?: boolean | undefined;
  workspace?: string | undefined;
  error?: string | undefined;
} {
  const result = runner.run("herdr", ["pane", "get", paneId]);
  if (result.code !== 0) return { status: "unknown", error: "could not read the Herdr pane status" };
  try {
    const payload = herdrResult(result.stdout, "herdr pane get");
    const pane = extractPane(payload);
    if (!pane) return { status: "unknown", error: "Herdr returned no pane details" };
    const value = pane.agent_status;
    const status: AgentStatus =
      value === "idle" || value === "working" || value === "blocked" || value === "done"
        ? value
        : value === "missing"
          ? "missing"
          : "unknown";
    const workspace = typeof pane.workspace_id === "string" ? pane.workspace_id : undefined;
    const session = record(pane.agent_session);
    const agent =
      typeof pane.agent === "string" ? pane.agent : typeof session?.agent === "string" ? session.agent : undefined;
    return { status, agent, hasAgent: Boolean(agent || session), workspace };
  } catch (error) {
    return { status: "unknown", error: `Herdr returned invalid pane details: ${failureText(error, result.stdout)}` };
  }
}

function worktreeList(runner: Runner, repositoryPath: string): JsonRecord[] {
  const output = successful(runner.run("herdr", ["worktree", "list", "--cwd", repositoryPath]), "herdr worktree list");
  const result = herdrResult(output, "herdr worktree list");
  if (!Array.isArray(result.worktrees)) throw new Error("herdr worktree list returned no worktree list");
  return result.worktrees.map(record).filter((item): item is JsonRecord => Boolean(item));
}

function samePath(left: unknown, right: string): boolean {
  return typeof left === "string" && resolve(left) === resolve(right);
}

function findPane(
  runner: Runner,
  worktree: JsonRecord,
  worktreePath: string,
): {
  paneId?: string | undefined;
  status: AgentStatus;
  agent?: string | undefined;
  hasAgent?: boolean | undefined;
  workspace?: string | undefined;
  error?: string | undefined;
} {
  const workspaceId = typeof worktree.open_workspace_id === "string" ? worktree.open_workspace_id : undefined;
  const list = runner.run("herdr", ["pane", "list"]);
  if (list.code !== 0) {
    return {
      status: "unknown",
      workspace: workspaceId,
      error: "could not list Herdr panes; refusing to assume the agent is missing",
    };
  }
  try {
    const result = herdrResult(list.stdout, "herdr pane list");
    if (!Array.isArray(result.panes)) {
      return {
        status: "unknown",
        workspace: workspaceId,
        error: "Herdr returned no pane list; refusing to assume the agent is missing",
      };
    }
    const matching = result.panes
      .map(record)
      .filter((pane): pane is JsonRecord => Boolean(pane))
      .filter(
        (pane) =>
          (!workspaceId || pane.workspace_id === workspaceId) &&
          (samePath(pane.cwd, worktreePath) || samePath(pane.foreground_cwd, worktreePath)),
      );
    if (matching.length === 0) return { status: "missing", workspace: workspaceId };

    const namedAgents = matching.filter((pane) => typeof pane.agent === "string" || record(pane.agent_session));
    if (namedAgents.length > 1 || (namedAgents.length === 0 && matching.length > 1)) {
      return {
        status: "unknown",
        workspace: workspaceId,
        error: "more than one pane matches this worktree; refusing to choose a pane",
      };
    }
    const pane = namedAgents[0] ?? matching[0];
    const paneId = typeof pane.pane_id === "string" ? pane.pane_id : undefined;
    if (!paneId) return { status: "missing", workspace: workspaceId };
    const current = getPaneStatus(runner, paneId);
    return {
      paneId,
      status: current.status,
      agent: current.agent ?? (typeof pane.agent === "string" ? pane.agent : undefined),
      hasAgent: Boolean(current.hasAgent || pane.agent || record(pane.agent_session)),
      workspace: current.workspace ?? workspaceId,
      error: current.error,
    };
  } catch (error) {
    return {
      status: "unknown",
      workspace: workspaceId,
      error: `could not read Herdr panes; refusing to choose a pane: ${failureText(error, list.stdout)}`,
    };
  }
}

// The parse failure with its excerpt, or the excerpt of the output.
function failureText(error: unknown, output: string): string {
  return error instanceof Error && error.message.includes("returned") ? error.message : outputExcerpt(output);
}

async function waitForAgent(
  runner: Runner,
  paneId: string,
  timeoutMs: number,
  runtime: Runtime,
): Promise<{ status: AgentStatus; workspace?: string | undefined; timedOut: boolean }> {
  const deadline = runtime.now() + timeoutMs;
  while (true) {
    const current = getPaneStatus(runner, paneId);
    if (current.status === "idle") return { ...current, timedOut: false };
    if (current.status === "working" || current.status === "blocked" || current.status === "done") {
      return { ...current, timedOut: false };
    }
    const remaining = deadline - runtime.now();
    if (remaining <= 0) return { ...current, timedOut: true };
    await runtime.sleep(Math.min(POLL_INTERVAL_MS, remaining));
  }
}

type PromptSendResult =
  { sent: true } | { sent: false; message: string; workspace?: string | undefined; status?: AgentStatus | undefined };

type PromptSendOptions = {
  runner: Runner;
  paneId: string;
  agent: HarnessType;
  prompt: string;
  deadline: number;
  workspace?: string | undefined;
  runtime: Runtime;
};

async function sendPrompt({
  runner,
  paneId,
  agent,
  prompt,
  deadline,
  workspace,
  runtime,
}: PromptSendOptions): Promise<PromptSendResult> {
  let currentWorkspace = workspace;
  let foreground = checkForegroundAgent(runner, paneId, agent);
  const timedOut = (): PromptSendResult => ({
    sent: false,
    message:
      `No prompt was sent because the terminal still had the ${HERDR_LINE_LIMIT_BYTES}-byte line limit when the timeout ended. ` +
      `Check workspace '${currentWorkspace ?? "(unknown)"}'.`,
    workspace: currentWorkspace,
  });
  const notInForeground = (reason: string | undefined): PromptSendResult => ({
    sent: false,
    message: `No prompt was sent: ${reason ?? `the expected agent '${agent}' is not in the foreground`}.`,
    workspace: currentWorkspace,
  });

  while (true) {
    if (!foreground.inForeground) return notInForeground(foreground.reason);
    const result = runner.run("herdr", ["pane", "run", paneId, prompt]);
    if (result.code === 0) return { sent: true };
    if (!isLineLimitRefusal(result)) {
      return {
        sent: false,
        message: `Could not send the prompt. The failed send was not retried: ${(result.stderr || result.stdout).trim()}`,
        workspace: currentWorkspace,
      };
    }

    const remaining = deadline - runtime.now();
    if (remaining > 0) await runtime.sleep(Math.min(POLL_INTERVAL_MS, remaining));

    const current = getPaneStatus(runner, paneId);
    currentWorkspace = current.workspace ?? currentWorkspace;
    foreground = checkForegroundAgent(runner, paneId, agent);
    if (runtime.now() >= deadline) return timedOut();
    if (current.status !== "idle" || current.agent !== agent) {
      const agentName = current.agent ?? "unknown";
      const reason = current.error ? ` ${current.error}.` : "";
      return {
        sent: false,
        message: `No prompt was sent: after Herdr refused the line-limit prompt, the pane did not show the same '${agent}' agent with status 'idle' (agent '${agentName}', status '${current.status}').${reason}${blocked(runner, paneId, agent, current.status)}`,
        workspace: currentWorkspace,
        status: current.status,
      };
    }
    if (!foreground.inForeground) return notInForeground(foreground.reason);
  }
}

function paneShowsPicker(runner: Runner, paneId: string): boolean {
  const result = runner.run("herdr", ["pane", "read", paneId, "--source", "recent-unwrapped", "--format", "text"]);
  if (result.code !== 0) return false;
  // Only a picker still waiting counts; an answered one can remain in scrollback.
  const lines = result.stdout.split("\n").filter((line) => line.trim());
  return lines.at(-1)?.includes(PICKER_MARKER) ?? false;
}

function readPaneProcessInfo(runner: Runner, paneId: string): { info?: JsonRecord; reason?: string } {
  const result = runner.run("herdr", ["pane", "process-info", "--pane", paneId]);
  if (result.code !== 0) {
    return { reason: (result.stderr || result.stdout).trim() || "process-info failed" };
  }
  try {
    const info = record(herdrResult(result.stdout, "herdr pane process-info").process_info);
    return info ? { info } : { reason: "Herdr returned no process_info details" };
  } catch {
    return { reason: "could not read Herdr pane process information" };
  }
}

function checkForegroundAgent(
  runner: Runner,
  paneId: string,
  agent: HarnessType,
): { inForeground: boolean; reason?: string | undefined } {
  const { info, reason } = readPaneProcessInfo(runner, paneId);
  if (!info) return { inForeground: false, reason };
  if (!Array.isArray(info.foreground_processes)) {
    return { inForeground: false, reason: "Herdr returned no foreground_processes list" };
  }
  const inForeground = info.foreground_processes.some((entry) => {
    const process = record(entry);
    if (!process) return false;
    const argv0 = typeof process.argv0 === "string" ? process.argv0.split(/[\\/]/).at(-1) : undefined;
    return argv0 === agent || process.name === agent;
  });
  return inForeground
    ? { inForeground: true }
    : { inForeground: false, reason: `the expected agent '${agent}' is not listed in the pane's foreground processes` };
}

function shellInForeground(runner: Runner, paneId: string): boolean {
  const { info } = readPaneProcessInfo(runner, paneId);
  return typeof info?.shell_pid === "number" && info.foreground_process_group_id === info.shell_pid;
}

// The screen lines and harness hint of a blocked agent's failure.
function blocked(runner: Runner, paneId: string, harness: HarnessType, status: AgentStatus): string {
  return blockedDetails(harness, status, { kind: "herdr" }, () => {
    const result = runner.run("herdr", ["pane", "read", paneId, "--source", "recent-unwrapped", "--format", "text"]);
    return result.code === 0
      ? { ok: true, text: result.stdout }
      : {
          ok: false,
          error: (result.stderr || result.stdout).trim() || `herdr pane read exited with code ${result.code}`,
        };
  });
}

// Gets the requested agent going in a new pane: answers the harness picker, accepts
// an agent the layout started directly, or starts the agent in a plain shell.
async function prepareAgent(
  runner: Runner,
  paneId: string,
  agent: HarnessType,
  herdrName: string,
  timeoutMs: number,
  runtime: Runtime,
): Promise<{ status: AgentStatus; workspace?: string | undefined; error?: string | undefined }> {
  const start = runtime.now();
  const deadline = start + timeoutMs;
  const gracePeriod = Math.min(GRACE_PERIOD_MS, timeoutMs / 2);
  while (true) {
    const current = getPaneStatus(runner, paneId);
    if (current.agent) {
      if (current.agent === agent) return current;
      return {
        ...current,
        error: `The worktree started '${current.agent}' instead of '${agent}'. No prompt was sent. Install the harness picker: ${SETUP_GUIDE}`,
      };
    }
    if (paneShowsPicker(runner, paneId)) {
      const key = HARNESS_TYPES.find((candidate) => candidate.name === agent)!.key;
      const sent = runner.run("herdr", ["pane", "send-text", paneId, key]);
      if (sent.code !== 0) {
        return { ...current, error: `Could not answer the harness picker: ${(sent.stderr || sent.stdout).trim()}` };
      }
      return { status: current.status, workspace: current.workspace };
    }
    if (runtime.now() - start >= gracePeriod && shellInForeground(runner, paneId)) {
      const started = runner.run("herdr", ["agent", "start", herdrName, "--kind", agent, "--pane", paneId]);
      if (started.code !== 0) {
        const after = getPaneStatus(runner, paneId);
        return {
          ...after,
          error: `Could not start '${agent}' in the pane. No prompt was sent: ${(started.stderr || started.stdout).trim()}${blocked(runner, paneId, agent, after.status)}`,
        };
      }
      return getPaneStatus(runner, paneId);
    }
    const remaining = deadline - runtime.now();
    if (remaining <= 0) {
      return {
        ...current,
        error: `No ready agent appeared within ${timeoutMs / 1000} seconds. Check the Herdr workspace before continuing.`,
      };
    }
    await runtime.sleep(Math.min(POLL_INTERVAL_MS, remaining));
  }
}
