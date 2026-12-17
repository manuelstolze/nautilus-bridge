import { resolve } from "node:path";
import { parseJson, record, successful } from "../../shared/json.ts";
import { outputExcerpt } from "../../shared/output-excerpt.ts";
import type { CommandResult, JsonRecord, Runner } from "../../shared/types.ts";
import { blockedDetails } from "./harness-check.ts";
import { HARNESS_TYPES, type HarnessType } from "./harness-types.ts";
// Low-level Herdr pane calls that the agent pane and the review tabs share: reading
// panes and worktrees, waiting for an agent, and sending a prompt.

import type { AgentStatus, PaneDetails, PaneFailure, Runtime } from "./agent-pane.ts";

export const POLL_INTERVAL_MS = 1_000;
export const HERDR_LINE_LIMIT_BYTES = 1_024;
// Herdr Plus fills a new root pane within a second; wait longer before
// treating the pane as a plain shell.
export const GRACE_PERIOD_MS = 10_000;
export const PICKER_MARKER = "Nautilus harness type?";
export const SETUP_GUIDE = "guide/herdr-setup.md";

export const HERDR_LINE_LIMIT_MESSAGE = new RegExp(
  `^input contains a \\d+-byte line but the terminal is in canonical mode with a ${HERDR_LINE_LIMIT_BYTES}-byte limit; wait for the shell prompt and retry$`,
);

export function isLineLimitRefusal(result: CommandResult): boolean {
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

export function herdrResult(output: string, label: string): JsonRecord {
  const parsed = record(parsedOutput(output, label));
  if (!parsed) throw new Error(`${label} returned an invalid response: ${outputExcerpt(output)}`);
  const result = record(parsed.result) ?? parsed;
  return result;
}

export function parsedOutput(output: string, label: string): unknown {
  try {
    return parseJson(output, label);
  } catch {
    throw new Error(`${label} returned invalid JSON: ${outputExcerpt(output)}`);
  }
}

// `herdr worktree create` and `herdr worktree open` answer in the same shape.
export function openedWorktree(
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

export function extractPane(value: unknown): JsonRecord | undefined {
  const outer = record(value);
  if (!outer) return undefined;
  return record(outer.pane) ?? outer;
}

export function getPaneStatus(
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

export function worktreeList(runner: Runner, repositoryPath: string): JsonRecord[] {
  const output = successful(runner.run("herdr", ["worktree", "list", "--cwd", repositoryPath]), "herdr worktree list");
  const result = herdrResult(output, "herdr worktree list");
  if (!Array.isArray(result.worktrees)) throw new Error("herdr worktree list returned no worktree list");
  return result.worktrees.map(record).filter((item): item is JsonRecord => Boolean(item));
}

export function samePath(left: unknown, right: string): boolean {
  return typeof left === "string" && resolve(left) === resolve(right);
}

export function findPane(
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
export function failureText(error: unknown, output: string): string {
  return error instanceof Error && error.message.includes("returned") ? error.message : outputExcerpt(output);
}

export async function waitForAgent(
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

export type PromptSendResult =
  { sent: true } | { sent: false; message: string; workspace?: string | undefined; status?: AgentStatus | undefined };

export type PromptSendOptions = {
  runner: Runner;
  paneId: string;
  agent: HarnessType;
  prompt: string;
  deadline: number;
  workspace?: string | undefined;
  runtime: Runtime;
};

export async function sendPrompt({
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

export function paneShowsPicker(runner: Runner, paneId: string): boolean {
  const result = runner.run("herdr", ["pane", "read", paneId, "--source", "recent-unwrapped", "--format", "text"]);
  if (result.code !== 0) return false;
  // Only a picker still waiting counts; an answered one can remain in scrollback.
  const lines = result.stdout.split("\n").filter((line) => line.trim());
  return lines.at(-1)?.includes(PICKER_MARKER) ?? false;
}

export function readPaneProcessInfo(runner: Runner, paneId: string): { info?: JsonRecord; reason?: string } {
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

export function checkForegroundAgent(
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

export function shellInForeground(runner: Runner, paneId: string): boolean {
  const { info } = readPaneProcessInfo(runner, paneId);
  return typeof info?.shell_pid === "number" && info.foreground_process_group_id === info.shell_pid;
}

// The screen lines and harness hint of a blocked agent's failure.
export function blocked(runner: Runner, paneId: string, harness: HarnessType, status: AgentStatus): string {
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

export function failure(message: string, details: PaneDetails = {}): PaneFailure {
  return { ok: false, message, details };
}

// Gets the requested agent going in a new pane: answers the harness picker, accepts
// an agent the layout started directly, or starts the agent in a plain shell.
export async function prepareAgent(
  runner: Runner,
  paneId: string,
  agent: HarnessType,
  herdrName: string,
  timeoutMs: number,
  runtime: Runtime,
  // Copilot started in a plain shell gets --allow-all-tools for implementation
  // and specify sessions, never for review (constitution rule II, ADR 0049).
  allowAllTools = false,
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
      const started = runner.run("herdr", [
        "agent",
        "start",
        herdrName,
        "--kind",
        agent,
        "--pane",
        paneId,
        ...(agent === "copilot" && allowAllTools ? ["--", "--allow-all-tools"] : []),
      ]);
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
