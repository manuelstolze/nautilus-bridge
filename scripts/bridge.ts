#!/usr/bin/env node

import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, realpathSync, statSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { commitSpec, readFrontmatter } from "../src/shared/frontmatter.ts";
import { parseJson, record, requireObject, successful } from "../src/shared/json.ts";
import { discoverModules, moduleCommand } from "../src/shared/modules.ts";
import { pathIsWithin, safeRelativePath, unsafeUnrecordedPath } from "../src/shared/paths.ts";
import { CHANGE_ID, type CommandResult, type Environment, type JsonRecord, type Runner } from "../src/shared/types.ts";

export { CHANGE_ID, commitSpec, discoverModules, moduleCommand, parseJson, pathIsWithin, readFrontmatter, record, requireObject, safeRelativePath, successful, unsafeUnrecordedPath };
export type { CommandResult, Environment, JsonRecord, ModuleDiscovery, Runner } from "../src/shared/types.ts";

export type DelegateOptions = {
  changeId: string;
  branch: string;
  base: string;
  repoPath?: string;
  agent: AgentName;
  agentGiven: boolean;
  resume: boolean;
  timeoutMs: number;
  json: boolean;
  unrecorded?: boolean;
};
type AgentStatus = "idle" | "working" | "blocked" | "done" | "unknown" | "missing";
type Report = {
  ok: boolean;
  outcome: "delegated" | "resumed" | "stopped";
  message: string;
  change?: string;
  workspace?: string;
  worktree?: string;
  branch?: string;
  base?: string;
  agent?: string;
  agent_status?: AgentStatus;
};
export type Runtime = { now(): number; sleep(milliseconds: number): Promise<void> };
export type Dependencies = {
  runner: Runner;
  environment: Environment;
  homeDirectory: string;
  templatePath: string;
  runtime: Runtime;
  temporaryDirectory?: string;
};

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const DEFAULT_TIMEOUT_MS = 120_000;
const POLL_INTERVAL_MS = 1_000;
const HERDR_LINE_LIMIT_BYTES = 1_024;
// Herdr Plus fills a new root pane within a second; wait longer before
// treating the pane as a plain shell.
const GRACE_PERIOD_MS = 10_000;
const PICKER_MARKER = "Nautilus agent?";
const SETUP_GUIDE = "docs/herdr-setup.md";
// Herdr's rule for agent names, from its invalid_agent_name error.
// herdrAgentName always builds a name that matches it.
const HERDR_AGENT_NAME_MAX = 32;
const HERDR_AGENT_NAME_HASH = 6;
export const HERDR_AGENT_NAME = new RegExp(`^[a-z][a-z0-9_-]{0,${HERDR_AGENT_NAME_MAX - 1}}$`);

// Herdr agent names are unique across Herdr, so name the agent after the change.
// A recorded ID, which CHANGE_ID has checked, always fits in lowercase. An
// unrecorded ID joins its two kebab-case parts with "_", which neither part
// contains, so short names differ for different IDs; a leading digit gets
// "u_", and a long name is cut and ends in a short hash of the change ID. In
// rare cases a cut name equals another name; Herdr then refuses the start.
export function herdrAgentName(changeId: string, unrecorded: boolean): string {
  if (!unrecorded) return changeId.toLowerCase();
  let name = changeId.replace("/", "_");
  if (/^[0-9]/.test(name)) name = `u_${name}`;
  if (name.length <= HERDR_AGENT_NAME_MAX) return name;
  const hash = createHash("sha256").update(changeId).digest("hex").slice(0, HERDR_AGENT_NAME_HASH);
  return `${name.slice(0, HERDR_AGENT_NAME_MAX - HERDR_AGENT_NAME_HASH - 1)}_${hash}`;
}

// Agents offered by the picker, with its keys. The first entry is the default.
// Keep in sync with AGENTS in scripts/start-agent.sh.
export const AGENTS = [
  { name: "pi", key: "p" },
  { name: "claude", key: "c" },
] as const;
export type AgentName = typeof AGENTS[number]["name"];
const DEFAULT_AGENT: AgentName = AGENTS[0].name;
const AGENT_NAMES = AGENTS.map((agent) => agent.name);

function isAgentName(value: string): value is AgentName {
  return (AGENT_NAMES as string[]).includes(value);
}

const systemRunner: Runner = {
  run(command, args, options = {}) {
    const result = spawnSync(command, args, {
      cwd: options.cwd,
      encoding: "utf8",
      timeout: options.timeoutMs,
      env: process.env,
    });
    return {
      code: result.status ?? 1,
      stdout: result.stdout ?? "",
      stderr: result.error ? `${result.stderr ?? ""}${result.error.message}` : result.stderr ?? "",
    };
  },
};

const realRuntime: Runtime = {
  now: () => Date.now(),
  sleep: (milliseconds) => new Promise((resolveSleep) => setTimeout(resolveSleep, milliseconds)),
};

function helpText(): string {
  return [
    "Usage: bridge view",
    "       bridge delegate <change-id> --branch <branch> --base <ref> [options]",
    "       bridge delegate <repository-id>/<slug> --unrecorded --branch <branch> --base <ref> [options]",
    "       bridge merge-request [<change-id>] [--json]",
    "",
    "view shows recorded and unrecorded changes in a read-only terminal viewer.",
    "merge-request records a recorded change's merge request and marks it done after the merge.",
    "Run bridge merge-request --help for its options.",
    "",
    "Options:",
    "  --repo-path <path>     Use this local repository path if Charts has no usable path.",
    `  --agent <${AGENT_NAMES.join("|")}>    Implementation agent (default: ${DEFAULT_AGENT}).`,
    "  --resume               Resume an existing worktree after owner approval.",
    "  --unrecorded           Read an unrecorded change from the temporary folder, not the Logbook.",
    "  --timeout <seconds>   Wait limit for a new agent (default: 120).",
    "  --json                 Print the compact result as JSON.",
    "  -h, --help             Show this help.",
  ].join("\n");
}

function parseDelegateOptions(args: string[]): DelegateOptions | "help" {
  if (args.includes("--help") || args.includes("-h")) return "help";
  const positional: string[] = [];
  const values: Record<string, string> = {};
  let resume = false;
  let json = false;
  let unrecorded = false;
  const flags = new Set(["--branch", "--base", "--repo-path", "--agent", "--timeout"]);

  for (let index = 0; index < args.length; index += 1) {
    const argument = args[index];
    if (argument === "--resume") {
      resume = true;
      continue;
    }
    if (argument === "--json") {
      json = true;
      continue;
    }
    if (argument === "--unrecorded") {
      unrecorded = true;
      continue;
    }
    if (flags.has(argument)) {
      const value = args[index + 1];
      if (!value || value.startsWith("--")) throw new Error(`${argument} requires a value`);
      values[argument] = value;
      index += 1;
      continue;
    }
    if (argument.startsWith("-")) throw new Error(`unknown option: ${argument}`);
    positional.push(argument);
  }

  const idForm = unrecorded ? "<repository-id>/<slug>" : "<KEY>-<NNNN>";
  if (positional.length !== 1) throw new Error(`delegate requires ${idForm}`);
  const changeId = positional[0];
  if (unrecorded) {
    const match = /^[a-z0-9]+(?:-[a-z0-9]+)*\/([a-z0-9]+(?:-[a-z0-9]+)*)$/.exec(changeId);
    if (!match || /^[0-9]{4}$/.test(match[1])) {
      throw new Error("unrecorded change ID must be <repository-id>/<slug>, both lowercase kebab-case, and the slug must not be four digits only");
    }
  } else if (!CHANGE_ID.test(changeId)) {
    throw new Error("change ID must be <KEY>-<NNNN>, for example NBR-0006");
  }
  const branch = values["--branch"];
  const base = values["--base"];
  if (!branch) throw new Error("delegate requires --branch <branch>");
  if (!base) throw new Error("delegate requires --base <ref>");
  if (branch.startsWith("-") || base.startsWith("-")) throw new Error("branch and base must not start with '-'");
  const agent = values["--agent"] ?? DEFAULT_AGENT;
  if (!isAgentName(agent)) throw new Error(`--agent must be one of: ${AGENT_NAMES.join(", ")}`);

  const timeoutSeconds = values["--timeout"] === undefined
    ? DEFAULT_TIMEOUT_MS / 1000
    : Number(values["--timeout"]);
  if (!Number.isSafeInteger(timeoutSeconds) || timeoutSeconds < 1) {
    throw new Error("--timeout must be a positive whole number of seconds");
  }
  return {
    changeId,
    branch,
    base,
    repoPath: values["--repo-path"] ? resolve(values["--repo-path"]) : undefined,
    agent,
    agentGiven: values["--agent"] !== undefined,
    resume,
    timeoutMs: timeoutSeconds * 1000,
    json,
    unrecorded,
  };
}

const HERDR_LINE_LIMIT_MESSAGE = new RegExp(
  `^input contains a \\d+-byte line but the terminal is in canonical mode with a ${HERDR_LINE_LIMIT_BYTES}-byte limit; wait for the shell prompt and retry$`,
);

export function isLineLimitRefusal(result: CommandResult): boolean {
  if (result.code === 0) return false;
  try {
    const response = record(JSON.parse(result.stderr));
    const error = record(response?.error);
    return error?.code === "pane_send_failed" && typeof error.message === "string" &&
      HERDR_LINE_LIMIT_MESSAGE.test(error.message);
  } catch {
    return false;
  }
}

function herdrResult(output: string, label: string): JsonRecord {
  const parsed = record(parseJson(output, label));
  if (!parsed) throw new Error(`${label} returned an invalid response`);
  const result = record(parsed.result) ?? parsed;
  return result;
}

function extractPane(value: unknown): JsonRecord | undefined {
  const outer = record(value);
  if (!outer) return undefined;
  return record(outer.pane) ?? outer;
}

function getPaneStatus(
  runner: Runner,
  paneId: string,
): { status: AgentStatus; agent?: string; hasAgent?: boolean; workspace?: string; error?: string } {
  const result = runner.run("herdr", ["pane", "get", paneId]);
  if (result.code !== 0) return { status: "unknown", error: "could not read the Herdr pane status" };
  try {
    const payload = herdrResult(result.stdout, "herdr pane get");
    const pane = extractPane(payload);
    if (!pane) return { status: "unknown", error: "Herdr returned no pane details" };
    const value = pane.agent_status;
    const status: AgentStatus = value === "idle" || value === "working" || value === "blocked" || value === "done"
      ? value
      : value === "missing" ? "missing" : "unknown";
    const workspace = typeof pane.workspace_id === "string" ? pane.workspace_id : undefined;
    const session = record(pane.agent_session);
    const agent = typeof pane.agent === "string"
      ? pane.agent
      : typeof session?.agent === "string" ? session.agent : undefined;
    return { status, agent, hasAgent: Boolean(agent || session), workspace };
  } catch {
    return { status: "unknown", error: "Herdr returned invalid pane details" };
  }
}

function worktreeList(runner: Runner, repositoryPath: string): JsonRecord[] {
  const output = successful(
    runner.run("herdr", ["worktree", "list", "--cwd", repositoryPath]),
    "herdr worktree list",
  );
  const result = herdrResult(output, "herdr worktree list");
  if (!Array.isArray(result.worktrees)) throw new Error("herdr worktree list returned no worktree list");
  return result.worktrees.map(record).filter((item): item is JsonRecord => Boolean(item));
}

function isDirectory(path: string): boolean {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}

function realPath(path: string): string {
  try {
    return realpathSync(path);
  } catch {
    return resolve(path);
  }
}

function samePath(left: unknown, right: string): boolean {
  return typeof left === "string" && resolve(left) === resolve(right);
}

function findPane(
  runner: Runner,
  worktree: JsonRecord,
  worktreePath: string,
): { paneId?: string; status: AgentStatus; agent?: string; hasAgent?: boolean; workspace?: string; error?: string } {
  const workspaceId = typeof worktree.open_workspace_id === "string"
    ? worktree.open_workspace_id
    : undefined;
  const list = runner.run("herdr", ["pane", "list"]);
  if (list.code !== 0) {
    return { status: "unknown", workspace: workspaceId, error: "could not list Herdr panes; refusing to assume the agent is missing" };
  }
  try {
    const result = herdrResult(list.stdout, "herdr pane list");
    if (!Array.isArray(result.panes)) {
      return { status: "unknown", workspace: workspaceId, error: "Herdr returned no pane list; refusing to assume the agent is missing" };
    }
    const matching = result.panes
      .map(record)
      .filter((pane): pane is JsonRecord => Boolean(pane))
      .filter((pane) => (!workspaceId || pane.workspace_id === workspaceId) &&
        (samePath(pane.cwd, worktreePath) || samePath(pane.foreground_cwd, worktreePath)));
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
  } catch {
    return { status: "unknown", workspace: workspaceId, error: "could not read Herdr panes; refusing to choose a pane" };
  }
}

function renderPrompt(
  template: string,
  mode: "delegate" | "resume",
  agent: AgentName,
  values: Record<string, string>,
): string {
  const content = templateSection(template, mode === "delegate" ? "# Delegation prompt" : "# Resume prompt");
  if (!content) throw new Error(`prompt template has no content for '${mode}'`);
  const review = fillTemplate(reviewSection(template, agent), values);
  return fillTemplate(content, { ...values, review });
}

const REVIEW_HEADING = "# Review: ";
const MERGE_REQUEST_HEADING = "# Merge request";
const NO_REMOTE_HEADING = "# Merge request: no remote";
const NOTHING_TO_MARK_DONE = "This change is not in the Logbook, so there is nothing to mark done.";

const LOGBOOK_STATUS_STEP = "After the merge, mark the change done with the `logbook-status` skill.";

// The forms `logbook check` accepts for `remote`. Another form, such as a
// local path or an ssh alias, cannot be recorded.
export function recordableRemote(url: string): boolean {
  return !/[?#\s]/.test(url) &&
    (/^https:\/\/[^/@]+/.test(url) || /^ssh:\/\/(?:[^/@:]+@)?[^/@]+/.test(url) || /^[^/@:]+@[^/@:]+:/.test(url));
}

function refreshStep(changeId: string): string {
  return `After the merge, run \`npm run bridge -- merge-request ${changeId}\` to record the merge request and mark the change done.`;
}

// The review step differs per agent. The review sections follow the prompts and
// are never sent as prompts themselves.
function reviewSection(template: string, agent: AgentName): string {
  const content = templateSection(template, `${REVIEW_HEADING}${agent}`);
  if (!content) throw new Error(`prompt template has no content for '${REVIEW_HEADING}${agent}'`);
  return content;
}

// The merge request step depends on whether the target repository has an
// `origin` remote. Both sections must exist, whichever one is used.
function mergeRequestSection(template: string, hasRemote: boolean): string {
  const sections = [MERGE_REQUEST_HEADING, NO_REMOTE_HEADING].map((heading) => {
    const content = templateSection(template, heading);
    if (!content) throw new Error(`prompt template has no content for '${heading}'`);
    return content;
  });
  return hasRemote ? sections[0] : sections[1];
}

// A section runs from its heading line to the next `# ` heading.
function templateSection(template: string, heading: string): string {
  const lines = template.split(/\r?\n/);
  const start = lines.findIndex((line) => line.trimEnd() === heading);
  if (start < 0) throw new Error(`prompt template is missing '${heading}'`);
  const next = lines.findIndex((line, index) => index > start && line.startsWith("# "));
  return lines.slice(start + 1, next < 0 ? lines.length : next).join("\n").trim();
}

// The merge request title is the specification's title. A document without a
// heading falls back to the given name.
function specificationTitle(path: string, fallback: string): string {
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch {
    return fallback;
  }
  const lines = text.split(/\r?\n/);
  let start = 0;
  if (lines[0]?.trim() === "---") start = lines.findIndex((line, index) => index > 0 && line.trim() === "---") + 1;
  let fenced = false;
  const headings: string[] = [];
  for (const line of lines.slice(start)) {
    if (/^\s*(```|~~~)/.test(line)) fenced = !fenced;
    else if (!fenced && line.startsWith("# ")) headings.push(line.slice(2).trim());
  }
  const title = headings.find((heading) => heading.startsWith("Specification:"))?.replace(/^Specification: */, "") ?? headings[0];
  return title?.trim() || fallback;
}

// Credentials in a remote must not reach the Logbook or the output: an
// http(s):// URL loses its user information, and any other URL its password.
export function withoutUserInfo(url: string): string {
  return url
    .replace(/^(https?:\/\/)[^/@]*@/i, "$1")
    .replace(/^([a-z][a-z0-9+.-]*:\/\/[^/@:]*):[^/@]*@/i, "$1@");
}

function fillTemplate(content: string, values: Record<string, string>): string {
  return content.replace(/\{\{([a-z_]+)\}\}/g, (match, key: string) => {
    const value = values[key];
    if (value === undefined) throw new Error(`prompt template uses unknown value ${match}`);
    return value;
  });
}

function oneLinePrompt(prompt: string): string {
  return prompt.replace(/\s+/g, " ").trim();
}

function stop(message: string, details: Partial<Report> = {}): Report {
  return { ok: false, outcome: "stopped", message, ...details };
}

async function waitForAgent(
  runner: Runner,
  paneId: string,
  timeoutMs: number,
  runtime: Runtime,
): Promise<{ status: AgentStatus; workspace?: string; timedOut: boolean }> {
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
  | { sent: true }
  | { sent: false; message: string; workspace?: string; status?: AgentStatus };

type PromptSendOptions = {
  runner: Runner;
  paneId: string;
  agent: AgentName;
  prompt: string;
  deadline: number;
  workspace?: string;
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
    message: `No prompt was sent because the terminal still had the ${HERDR_LINE_LIMIT_BYTES}-byte line limit when the timeout ended. ` +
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
        message: `No prompt was sent: after Herdr refused the line-limit prompt, the pane did not show the same '${agent}' agent with status 'idle' (agent '${agentName}', status '${current.status}').${reason}${blockedHint(current.status)}`,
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

function readPaneProcessInfo(
  runner: Runner,
  paneId: string,
): { info?: JsonRecord; reason?: string } {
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
  agent: AgentName,
): { inForeground: boolean; reason?: string } {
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

function blockedHint(status: AgentStatus): string {
  return status === "blocked"
    ? ` The agent may be asking whether to trust the folder; answer it in the pane and resume with --resume. See ${SETUP_GUIDE}.`
    : "";
}

// Gets the requested agent going in a new pane: answers the agent picker, accepts
// an agent the layout started directly, or starts the agent in a plain shell.
async function prepareAgent(
  runner: Runner,
  paneId: string,
  agent: AgentName,
  herdrName: string,
  timeoutMs: number,
  runtime: Runtime,
): Promise<{ status: AgentStatus; workspace?: string; error?: string }> {
  const start = runtime.now();
  const deadline = start + timeoutMs;
  const gracePeriod = Math.min(GRACE_PERIOD_MS, timeoutMs / 2);
  while (true) {
    const current = getPaneStatus(runner, paneId);
    if (current.agent) {
      if (current.agent === agent) return current;
      return {
        ...current,
        error: `The worktree started '${current.agent}' instead of '${agent}'. No prompt was sent. Install the agent picker: ${SETUP_GUIDE}`,
      };
    }
    if (paneShowsPicker(runner, paneId)) {
      const key = AGENTS.find((candidate) => candidate.name === agent)!.key;
      const sent = runner.run("herdr", ["pane", "send-text", paneId, key]);
      if (sent.code !== 0) {
        return { ...current, error: `Could not answer the agent picker: ${(sent.stderr || sent.stdout).trim()}` };
      }
      return { status: current.status, workspace: current.workspace };
    }
    if (runtime.now() - start >= gracePeriod && shellInForeground(runner, paneId)) {
      const started = runner.run("herdr", ["agent", "start", herdrName, "--kind", agent, "--pane", paneId]);
      if (started.code !== 0) {
        const after = getPaneStatus(runner, paneId);
        return {
          ...after,
          error: `Could not start '${agent}' in the pane. No prompt was sent: ${(started.stderr || started.stdout).trim()}${blockedHint(after.status)}`,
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

function reportStatus(
  ok: boolean,
  outcome: "delegated" | "resumed" | "stopped",
  message: string,
  details: Partial<Report>,
): Report {
  return { ok, outcome, message, ...details };
}

export async function delegate(options: DelegateOptions, dependencies: Dependencies): Promise<Report> {
  const { runner, environment, homeDirectory, templatePath, runtime } = dependencies;
  // agent becomes the worktree's agent once a resume finds it.
  const baseDetails: Partial<Report> = {
    change: options.changeId,
    branch: options.branch,
    base: options.base,
    agent: options.agent,
  };

  if (environment.HERDR_ENV !== "1") {
    return stop("Run this command inside a Herdr-managed pane (HERDR_ENV=1 is required).", baseDetails);
  }

  const modules = discoverModules(environment, homeDirectory);
  let changePath: string;
  let repositoryId: string;
  let pathFor: (name: string) => string;
  let recordedChange: JsonRecord | undefined;
  if (options.unrecorded) {
    const temporaryRoot = resolve(dependencies.temporaryDirectory ?? tmpdir(), "nautilus-bridge");
    repositoryId = options.changeId.split("/")[0];
    changePath = resolve(temporaryRoot, options.changeId);
    if (!pathIsWithin(temporaryRoot, changePath)) {
      return stop("The unrecorded change path is outside the temporary folder.", baseDetails);
    }
    if (!isDirectory(changePath)) {
      return stop(`The unrecorded change was not found at ${changePath}. Unrecorded changes do not survive a restart.`, baseDetails);
    }
    const unsafe = unsafeUnrecordedPath(temporaryRoot, changePath);
    if (unsafe) {
      return stop(`The unrecorded change folder is not safe to read: ${unsafe}.`, baseDetails);
    }
    for (const name of ["spec", "plan", "tasks"]) {
      if (readFrontmatter(join(changePath, `${name}.md`))?.status !== "approved") {
        return stop(`${name}.md must be approved before delegation.`, baseDetails);
      }
    }
    pathFor = (name) => join(changePath, `${name}.md`);
  } else {
    if (!modules.logbook.available) {
      return stop(`Logbook is required but was not found at ${modules.logbook.path}. For an unrecorded change, pass --unrecorded.`, baseDetails);
    }

    const showResult = moduleCommand(runner, modules.logbook.path, "logbook", ["show", options.changeId, "--json"]);
    let change: JsonRecord;
    try {
      change = requireObject(parseJson(successful(showResult, "Logbook show"), "Logbook show"), "Logbook show returned an invalid record");
    } catch (error) {
      return stop(error instanceof Error ? error.message : String(error), baseDetails);
    }
    if (typeof change.repository !== "string" || !change.repository.trim()) {
      return stop("Logbook show returned no repository", baseDetails);
    }
    repositoryId = change.repository.trim();
    let documents: JsonRecord;
    try {
      documents = requireObject(change.documents, "Logbook show returned no documents");
    } catch (error) {
      return stop(error instanceof Error ? error.message : String(error), baseDetails);
    }
    for (const name of ["spec", "plan", "tasks"]) {
      const document = record(documents[name]);
      if (!document || document.status !== "approved") {
        return stop(`${name}.md must be approved before delegation.`, baseDetails);
      }
    }
    if (!safeRelativePath(change.path)) {
      return stop("Logbook returned an unsafe change path.", baseDetails);
    }
    changePath = resolve(modules.logbook.path, change.path);
    if (!pathIsWithin(modules.logbook.path, changePath)) {
      return stop("Logbook change path is outside the Logbook folder.", baseDetails);
    }
    const changesRoot = join(modules.logbook.path, "changes");
    if (!pathIsWithin(changesRoot, changePath)) {
      return stop("Logbook change path is outside the changes folder.", baseDetails);
    }
    // Inside the Logbook, Git falls back to the Logbook repository, which
    // ignores changes/, so the folder must be the top level of its own.
    const changesTopLevel = runner.run("git", ["-C", changesRoot, "rev-parse", "--show-toplevel"]);
    if (changesTopLevel.code !== 0 || realPath(changesTopLevel.stdout.trim()) !== realPath(changesRoot)) {
      return stop(`The Logbook changes folder is not a Git repository: ${changesRoot}. Set it up with: git init ${changesRoot}`, baseDetails);
    }

    const statusResult = runner.run("git", [
      "-C", changesRoot, "status", "--porcelain", "--untracked-files=all", "--", relative(changesRoot, changePath),
    ]);
    if (statusResult.code !== 0) {
      return stop(`Could not check the Logbook change folder: ${(statusResult.stderr || statusResult.stdout).trim()}`, baseDetails);
    }
    if (statusResult.stdout.trim()) {
      return stop(`The Logbook change folder has uncommitted changes: ${change.path}.`, baseDetails);
    }

    recordedChange = change;
    pathFor = (name) => {
      const document = record(documents[name]);
      const value = document?.path;
      if (!safeRelativePath(value)) throw new Error(`Logbook returned an unsafe ${name}.md path.`);
      const absolute = resolve(modules.logbook.path, value);
      if (!pathIsWithin(modules.logbook.path, absolute)) throw new Error(`${name}.md path is outside the Logbook folder.`);
      return absolute;
    };
  }

  let repositoryPath: string | undefined;
  let chartsProblem: string | undefined;
  if (modules.charts.available) {
    const chartResult = moduleCommand(runner, modules.charts.path, "charts", ["show", repositoryId, "--json"]);
    try {
      const chart = requireObject(parseJson(successful(chartResult, "Charts show"), "Charts show"), "Charts show returned an invalid entry");
      if (chart.local_path_status === "ok" && typeof chart.local_path === "string") {
        repositoryPath = resolve(chart.local_path);
      } else {
        chartsProblem = `Charts has no usable local path (${String(chart.local_path_status ?? "unknown")}).`;
      }
    } catch (error) {
      chartsProblem = error instanceof Error ? error.message : String(error);
    }
  } else {
    chartsProblem = `Charts was not found at ${modules.charts.path}.`;
  }

  if (!repositoryPath && options.repoPath) repositoryPath = options.repoPath;
  if (!repositoryPath) {
    return stop(`${chartsProblem ?? "Charts did not provide a local path."} Pass --repo-path <path> to set it.`, baseDetails);
  }
  if (!isDirectory(repositoryPath)) {
    return stop(`Repository path is not a folder: ${repositoryPath}.`, baseDetails);
  }
  const rootResult = runner.run("git", ["-C", repositoryPath, "rev-parse", "--show-toplevel"]);
  if (rootResult.code !== 0 || !rootResult.stdout.trim()) {
    return stop(`Repository path is not a Git worktree: ${repositoryPath}.`, baseDetails);
  }
  repositoryPath = resolve(rootResult.stdout.trim());
  const originResult = runner.run("git", ["-C", repositoryPath, "remote", "get-url", "origin"]);
  const origin = originResult.code === 0 && originResult.stdout.trim()
    ? withoutUserInfo(originResult.stdout.trim())
    : undefined;
  const trackable = !options.unrecorded && origin !== undefined && recordableRemote(origin);
  const warning = !options.unrecorded && origin !== undefined && !trackable
    ? ` The origin remote ${origin} has a form the Logbook cannot record, so no branch was recorded and bridge merge-request cannot find the merge request.`
    : "";

  let template: string;
  try {
    template = readFileSync(templatePath, "utf8");
  } catch (error) {
    return stop(`Could not read the delegation prompt template: ${String(error)}`, baseDetails);
  }
  let promptValues: Record<string, string>;
  try {
    // Without a recorded branch, bridge merge-request cannot find the merge
    // request, so the change owner marks the change done by hand.
    const nextStep = options.unrecorded
      ? NOTHING_TO_MARK_DONE
      : trackable ? refreshStep(options.changeId) : LOGBOOK_STATUS_STEP;
    const slug = options.changeId.split("/").at(-1)!;
    const title = specificationTitle(pathFor("spec"), options.unrecorded ? slug : options.changeId);
    promptValues = {
      change_path: changePath,
      spec_path: pathFor("spec"),
      plan_path: pathFor("plan"),
      tasks_path: pathFor("tasks"),
      branch: options.branch,
      base: options.base,
      documents: options.unrecorded ? "change documents" : "Logbook documents",
      finish: `. ${nextStep}`,
      done: `: "${nextStep}"`,
      title: options.unrecorded || title === options.changeId ? title : `${options.changeId}: ${title}`,
    };
    promptValues.merge_request = fillTemplate(mergeRequestSection(template, origin !== undefined), promptValues);
    // Check every prompt before Herdr is asked about the worktree: the mode and
    // a resume's agent are only known after that.
    for (const promptMode of ["delegate", "resume"] as const) {
      for (const name of AGENT_NAMES) {
        renderPrompt(template, promptMode, name, { ...promptValues, worktree_path: "<worktree>" });
      }
    }
  } catch (error) {
    return stop(error instanceof Error ? error.message : String(error), baseDetails);
  }

  // Record where the merge request will come from before any Herdr call, so a
  // mismatch or a failed check stops before a worktree exists. A later stop
  // keeps the commit.
  if (recordedChange && trackable) {
    const recordedRemote = typeof recordedChange.remote === "string" ? recordedChange.remote : undefined;
    const recordedBranch = typeof recordedChange.branch === "string" ? recordedChange.branch : undefined;
    if (recordedRemote === undefined && recordedBranch === undefined) {
      const problem = commitSpec(
        runner,
        modules.logbook.path,
        promptValues.spec_path,
        { remote: origin, branch: options.branch },
        `🔗 chore(logbook): record ${options.changeId} branch`,
      );
      if (problem) return stop(problem, baseDetails);
    } else if (recordedRemote !== origin || recordedBranch !== options.branch) {
      return stop(
        `spec.md records remote ${recordedRemote ?? "(none)"} and branch ${recordedBranch ?? "(none)"}, ` +
          `but this delegation uses remote ${origin} and branch ${options.branch}. No prompt was sent.`,
        baseDetails,
      );
    }
  }

  let worktrees: JsonRecord[];
  try {
    worktrees = worktreeList(runner, repositoryPath);
  } catch (error) {
    return stop(error instanceof Error ? error.message : String(error), baseDetails);
  }
  const existing = worktrees.filter((worktree) => worktree.branch === options.branch);
  if (existing.length > 1) {
    return stop(`More than one Herdr worktree uses branch ${options.branch}.`, baseDetails);
  }

  let paneId: string | undefined;
  let workspace: string | undefined;
  let worktreePath = "";
  let status: AgentStatus = "missing";
  let mode: "delegated" | "resumed" = "delegated";
  let needsReadyWait = false;
  let sendDeadline: number | undefined;
  let agent: string = options.agent;

  if (existing.length === 1) {
    const item = existing[0];
    if (typeof item.path !== "string") return stop("Herdr did not return the existing worktree path.", baseDetails);
    worktreePath = resolve(item.path);
    const pane = findPane(runner, item, worktreePath);
    if (pane.error) {
      return stop(pane.error, { ...baseDetails, workspace: pane.workspace, worktree: worktreePath, agent_status: pane.status });
    }
    paneId = pane.paneId;
    workspace = pane.workspace;
    status = pane.status;
    if (pane.agent) {
      if (options.agentGiven && pane.agent !== options.agent) {
        return stop(`The worktree's agent is '${pane.agent}'. Resume it without --agent or with --agent ${pane.agent}. No prompt was sent.`, {
          ...baseDetails, agent: pane.agent, workspace, worktree: worktreePath, agent_status: status,
        });
      }
      agent = pane.agent;
      baseDetails.agent = agent;
    }
    if (status === "working" || status === "blocked") {
      return stop(`The existing worktree has an agent with status '${status}'. No prompt was sent.`, {
        ...baseDetails, workspace, worktree: worktreePath, agent_status: status,
      });
    }
    if (!options.resume) {
      return stop(`The existing worktree has status '${status}'. Ask the owner before using --resume.`, {
        ...baseDetails, workspace, worktree: worktreePath, agent_status: status,
      });
    }
    // The prompt differs per agent, so do not guess an agent Herdr does not name.
    if (pane.hasAgent && !(pane.agent && isAgentName(pane.agent)) && !options.agentGiven) {
      return stop(`The worktree's agent is unknown. Resume it with --agent <${AGENT_NAMES.join("|")}>. No prompt was sent.`, {
        ...baseDetails, workspace, worktree: worktreePath, agent_status: status,
      });
    }
    mode = "resumed";
    if (paneId && !pane.hasAgent) needsReadyWait = true;
    if (!paneId || status === "missing") {
      const openResult = runner.run("herdr", ["worktree", "open", "--path", worktreePath, "--no-focus"]);
      if (openResult.code !== 0) {
        return stop(`Could not open the existing worktree: ${(openResult.stderr || openResult.stdout).trim()}`, {
          ...baseDetails, workspace, worktree: worktreePath, agent_status: "missing",
        });
      }
      try {
        const opened = herdrResult(openResult.stdout, "herdr worktree open");
        const rootPane = record(opened.root_pane);
        paneId = typeof rootPane?.pane_id === "string" ? rootPane.pane_id : undefined;
        const openedWorktree = record(opened.worktree);
        if (typeof openedWorktree?.path === "string") worktreePath = resolve(openedWorktree.path);
        const openedWorkspace = record(opened.workspace);
        workspace = typeof openedWorkspace?.id === "string"
          ? openedWorkspace.id
          : typeof rootPane?.workspace_id === "string" ? rootPane.workspace_id : workspace;
      } catch (error) {
        return stop(error instanceof Error ? error.message : String(error), {
          ...baseDetails, worktree: worktreePath, agent_status: "missing",
        });
      }
      if (!paneId) {
        return stop("Herdr opened the worktree but returned no root pane.", {
          ...baseDetails, workspace, worktree: worktreePath, agent_status: "missing",
        });
      }
      needsReadyWait = true;
    }
  } else {
    const createResult = runner.run("herdr", [
      "worktree", "create", "--cwd", repositoryPath, "--branch", options.branch,
      "--base", options.base, "--no-focus",
    ]);
    if (createResult.code !== 0) {
      return stop(`Could not create the Herdr worktree: ${(createResult.stderr || createResult.stdout).trim()}`, baseDetails);
    }
    try {
      const created = herdrResult(createResult.stdout, "herdr worktree create");
      const rootPane = record(created.root_pane);
      const worktree = record(created.worktree);
      paneId = typeof rootPane?.pane_id === "string" ? rootPane.pane_id : undefined;
      worktreePath = typeof worktree?.path === "string" ? resolve(worktree.path) : "";
      const createdWorkspace = record(created.workspace);
      workspace = typeof createdWorkspace?.id === "string"
        ? createdWorkspace.id
        : typeof rootPane?.workspace_id === "string" ? rootPane.workspace_id : undefined;
    } catch (error) {
      return stop(error instanceof Error ? error.message : String(error), baseDetails);
    }
    if (!paneId || !worktreePath) {
      return stop("Herdr created a worktree but returned no root pane or worktree path.", baseDetails);
    }
    mode = "delegated";
    needsReadyWait = true;
  }

  if (!paneId) {
    return stop("No Herdr pane is available for this worktree.", {
      ...baseDetails, workspace, worktree: worktreePath, agent_status: status,
    });
  }

  // The started agent and the prompt's review text must use the same agent.
  const promptAgent: AgentName = isAgentName(agent) ? agent : options.agent;

  if (needsReadyWait) {
    sendDeadline = runtime.now() + options.timeoutMs;
    const prepared = await prepareAgent(
      runner, paneId, promptAgent, herdrAgentName(options.changeId, options.unrecorded ?? false), options.timeoutMs, runtime,
    );
    if (prepared.error) {
      return stop(prepared.error, {
        ...baseDetails, workspace: prepared.workspace ?? workspace, worktree: worktreePath, agent_status: prepared.status,
      });
    }
    const ready = await waitForAgent(runner, paneId, Math.max(0, sendDeadline - runtime.now()), runtime);
    status = ready.status;
    workspace = ready.workspace ?? workspace;
    if (ready.timedOut) {
      return stop(`No ready agent appeared within ${options.timeoutMs / 1000} seconds. Check the Herdr workspace before continuing.`, {
        ...baseDetails, workspace, worktree: worktreePath, agent_status: status,
      });
    }
    if (status !== "idle") {
      return stop(`The Herdr agent became '${status}' before the prompt was sent. No prompt was sent.${blockedHint(status)}`, {
        ...baseDetails, workspace, worktree: worktreePath, agent_status: status,
      });
    }
  }

  let rendered: string;
  try {
    rendered = renderPrompt(template, mode === "resumed" ? "resume" : "delegate", promptAgent, {
      ...promptValues,
      worktree_path: worktreePath,
    });
  } catch (error) {
    return stop(error instanceof Error ? error.message : String(error), {
      ...baseDetails, workspace, worktree: worktreePath, agent_status: status,
    });
  }

  sendDeadline ??= runtime.now() + options.timeoutMs;
  const sent = await sendPrompt({
    runner,
    paneId,
    agent: promptAgent,
    prompt: oneLinePrompt(rendered),
    deadline: sendDeadline,
    workspace,
    runtime,
  });
  if (!sent.sent) {
    return stop(sent.message, {
      ...baseDetails,
      workspace: sent.workspace ?? workspace,
      worktree: worktreePath,
      agent_status: sent.status ?? status,
    });
  }
  const finalStatus = getPaneStatus(runner, paneId);
  status = finalStatus.status === "missing" ? status! : finalStatus.status;
  workspace = finalStatus.workspace ?? workspace;

  return reportStatus(true, mode, `${mode === "delegated" ? "Delegation prompt sent." : "Resume prompt sent."}${warning}`, {
    ...baseDetails,
    workspace,
    worktree: worktreePath,
    agent_status: status,
  });
}

function printText(report: Report): void {
  const lines = [report.message];
  if (report.change) lines.push(`change: ${report.change}`);
  if (report.workspace) lines.push(`workspace: ${report.workspace}`);
  if (report.worktree) lines.push(`worktree: ${report.worktree}`);
  if (report.branch) lines.push(`branch: ${report.branch}${report.base ? ` (base ${report.base})` : ""}`);
  if (report.agent) lines.push(`agent: ${report.agent}`);
  if (report.agent_status) lines.push(`agent status: ${report.agent_status}`);
  process.stdout.write(`${lines.join("\n")}\n`);
}

export async function main(
  argv = process.argv.slice(2),
  runner: Runner = systemRunner,
  environment: Environment = process.env,
): Promise<number> {
  const [command, ...args] = argv;
  if (command === "--help" || command === "-h" || command === "help") {
    process.stdout.write(`${helpText()}\n`);
    return 0;
  }
  if (command === "view") {
    if (args.length > 0) {
      process.stderr.write(`view takes no arguments\n${helpText()}\n`);
      return 2;
    }
    const { runViewer } = await import("./view.ts");
    return runViewer({ logbook: discoverModules(environment, homedir()).logbook, temporaryDirectory: tmpdir() });
  }
  if (command === "merge-request") {
    const { runMergeRequest } = await import("./merge-request.ts");
    return runMergeRequest(args, { runner, environment, homeDirectory: homedir() });
  }
  if (command !== "delegate") {
    process.stderr.write(`${helpText()}\n`);
    return command ? 2 : 0;
  }

  let options: DelegateOptions | "help";
  try {
    options = parseDelegateOptions(args);
  } catch (error) {
    const report: Report = {
      ok: false,
      outcome: "stopped",
      message: error instanceof Error ? error.message : String(error),
    };
    if (args.includes("--json")) process.stdout.write(`${JSON.stringify(report)}\n`);
    else process.stderr.write(`${report.message}\n${helpText()}\n`);
    return 2;
  }
  if (options === "help") {
    process.stdout.write(`${helpText()}\n`);
    return 0;
  }

  const report = await delegate(options, {
    runner,
    environment,
    homeDirectory: homedir(),
    templatePath: join(ROOT, "templates", "delegate-prompt.md"),
    runtime: realRuntime,
    temporaryDirectory: tmpdir(),
  });
  if (options.json) process.stdout.write(`${JSON.stringify(report)}\n`);
  else printText(report);
  return report.ok ? 0 : 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  void main().then((code) => {
    process.exitCode = code;
  });
}
