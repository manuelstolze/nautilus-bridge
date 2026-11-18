#!/usr/bin/env node

import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { readFrontmatter } from "../../shared/frontmatter.ts";
import { parseJson, record, successful } from "../../shared/json.ts";
import { discoverModules, isDirectory } from "../../shared/modules.ts";
import { createLogbook, logbookShellCommand, npmTransport, type Change, type Logbook } from "../../shared/logbook.ts";
import { blockedMessage, blockingPrerequisites, type BlockingPrerequisite } from "../../shared/prerequisites.ts";
import { machineName } from "../../shared/machine.ts";
import { pathIsWithin, unsafeUnrecordedPath } from "../../shared/paths.ts";
import { findRepository, originRemote, recordableRemote } from "./repository.ts";
export { recordableRemote, withoutUserInfo } from "./repository.ts";
import { CHANGE_ID, type CommandResult, type Environment, type JsonRecord, type Runner } from "../../shared/types.ts";

export type DelegateOptions = {
  changeId: string;
  branch: string;
  base: string;
  repoPath?: string;
  harnessType: HarnessType;
  harnessTypeGiven: boolean;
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
  warnings?: string[];
  blocked_by?: BlockingPrerequisite[];
};

export type DelegateReport = Report;
export type DelegateCommandResult =
  | { kind: "help"; code: 0 }
  | { kind: "report"; code: number; report: DelegateReport; json: boolean };
export type Runtime = { now(): number; sleep(milliseconds: number): Promise<void> };
export type Dependencies = {
  runner: Runner;
  environment: Environment;
  homeDirectory: string;
  templatePath: string;
  runtime: Runtime;
  logbook: Logbook;
  temporaryDirectory?: string;
  // The host name for the machine name; the system's by default.
  hostname?: () => string;
};

const TEMPLATE_PATH = join(dirname(fileURLToPath(import.meta.url)), "delegate-prompt.md");
const DEFAULT_TIMEOUT_MS = 120_000;
const POLL_INTERVAL_MS = 1_000;
const HERDR_LINE_LIMIT_BYTES = 1_024;
// Herdr Plus fills a new root pane within a second; wait longer before
// treating the pane as a plain shell.
const GRACE_PERIOD_MS = 10_000;
const PICKER_MARKER = "Nautilus harness type?";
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

// Harness types offered by the harness picker, with its keys. The first entry
// is the default. Keep in sync with HARNESS_TYPES in scripts/start-agent.sh.
export const HARNESS_TYPES = [
  { name: "pi", key: "p" },
  { name: "claude", key: "c" },
] as const;
export type HarnessType = typeof HARNESS_TYPES[number]["name"];
const DEFAULT_HARNESS_TYPE: HarnessType = HARNESS_TYPES[0].name;
const HARNESS_TYPE_NAMES = HARNESS_TYPES.map((agent) => agent.name);

function isHarnessType(value: string): value is HarnessType {
  return (HARNESS_TYPE_NAMES as string[]).includes(value);
}

const realRuntime: Runtime = {
  now: () => Date.now(),
  sleep: (milliseconds) => new Promise((resolveSleep) => setTimeout(resolveSleep, milliseconds)),
};

function parseDelegateOptions(args: string[]): DelegateOptions | "help" {
  if (args.includes("--help") || args.includes("-h")) return "help";
  const positional: string[] = [];
  const values: Record<string, string> = {};
  let resume = false;
  let json = false;
  let unrecorded = false;
  const flags = new Set(["--branch", "--base", "--repo-path", "--harness-type", "--timeout"]);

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
  const harnessType = values["--harness-type"] ?? DEFAULT_HARNESS_TYPE;
  if (!isHarnessType(harnessType)) throw new Error(`--harness-type must be one of: ${HARNESS_TYPE_NAMES.join(", ")}`);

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
    harnessType,
    harnessTypeGiven: values["--harness-type"] !== undefined,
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
  agent: HarnessType,
  values: Record<string, string>,
): string {
  const content = templateSection(template, mode === "delegate" ? "# Delegation prompt" : "# Resume prompt");
  if (!content) throw new Error(`prompt template has no content for '${mode}'`);
  const review = fillTemplate(reviewSection(template, agent), values);
  return fillTemplate(content, { ...values, review });
}

const REVIEW_HEADING = "# Review: ";
const COMMITS_HEADING = "# Commits";
const UNRECORDED_COMMITS_HEADING = "# Commits: unrecorded";
const MERGE_REQUEST_HEADING = "# Merge request";
const CONSTITUTION_HEADING = "# Constitution";
const NO_REMOTE_HEADING = "# Merge request: no remote";
const NOTHING_TO_MARK_DONE = "This change is not in the Logbook, so there is nothing to mark done.";

const LOGBOOK_STATUS_STEP = "After the merge, mark the change done with the `logbook-status` skill.";

function recordedDocumentInstructions(logbookPath: string, changeId: string): string {
  return [
    "Read the specification, plan, and task list with these Logbook commands.",
    "Check each result's `frontmatter.status`. Stop and ask the change owner if any status is not `approved`.",
    "",
    "```sh",
    ...(["spec", "plan", "tasks"] as const).map((document) =>
      logbookShellCommand(logbookPath, ["show", changeId, "--document", document]),
    ),
    "```",
  ].join("\n");
}

function reviewDocumentInstructions(
  logbookPath: string,
  changeId: string,
  unrecordedPaths?: { spec: string; plan: string },
): string {
  if (unrecordedPaths) {
    return `Read the approved specification at \`${unrecordedPaths.spec}\` and plan at \`${unrecordedPaths.plan}\`.`;
  }
  return [
    "Read the approved specification and plan with these Logbook commands:",
    "",
    "```sh",
    logbookShellCommand(logbookPath, ["show", changeId, "--document", "spec"]),
    logbookShellCommand(logbookPath, ["show", changeId, "--document", "plan"]),
    "```",
  ].join("\n");
}

function refreshStep(changeId: string): string {
  return `After the merge, run \`npm run bridge -- merge-request ${changeId}\` to record the merge request and mark the change done.`;
}

// The review step differs per agent. The review sections follow the prompts and
// are never sent as prompts themselves.
function reviewSection(template: string, agent: HarnessType): string {
  const content = templateSection(template, `${REVIEW_HEADING}${agent}`);
  if (!content) throw new Error(`prompt template has no content for '${REVIEW_HEADING}${agent}'`);
  return content;
}

function commitSection(template: string, recorded: boolean): string {
  const sections = [COMMITS_HEADING, UNRECORDED_COMMITS_HEADING].map((heading) => {
    const content = templateSection(template, heading);
    if (!content) throw new Error(`prompt template has no content for '${heading}'`);
    return content;
  });
  return recorded ? sections[0] : sections[1];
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

// The constitution instruction applies only when the target repository has a
// CONSTITUTION.md, in its checkout or at the base. The section must exist
// either way.
function constitutionSection(template: string, hasConstitution: boolean): string {
  const content = templateSection(template, CONSTITUTION_HEADING);
  if (!content) throw new Error(`prompt template has no content for '${CONSTITUTION_HEADING}'`);
  return hasConstitution ? content : "";
}

function hasConstitution(runner: Runner, repositoryPath: string, base: string): boolean {
  if (existsSync(join(repositoryPath, "CONSTITUTION.md"))) return true;
  return runner.run("git", ["-C", repositoryPath, "cat-file", "-e", `${base}:CONSTITUTION.md`]).code === 0;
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
function specificationTitle(text: string, fallback: string): string {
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
  agent: HarnessType;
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
  agent: HarnessType,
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

// Gets the requested agent going in a new pane: answers the harness picker, accepts
// an agent the layout started directly, or starts the agent in a plain shell.
async function prepareAgent(
  runner: Runner,
  paneId: string,
  agent: HarnessType,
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
    agent: options.harnessType,
  };

  if (environment.HERDR_ENV !== "1") {
    return stop("Run this command inside a Herdr-managed pane (HERDR_ENV=1 is required).", baseDetails);
  }

  const modules = discoverModules(environment, homeDirectory);
  let repositoryId: string;
  let recordedChange: Change | undefined;
  let machine = "";
  let recordedSpecBody: string | undefined;
  let unrecordedPaths: { spec: string; plan: string; tasks: string } | undefined;
  if (options.unrecorded) {
    const temporaryRoot = resolve(dependencies.temporaryDirectory ?? tmpdir(), "nautilus-bridge");
    repositoryId = options.changeId.split("/")[0];
    const changePath = resolve(temporaryRoot, options.changeId);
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
    unrecordedPaths = {
      spec: join(changePath, "spec.md"),
      plan: join(changePath, "plan.md"),
      tasks: join(changePath, "tasks.md"),
    };
    for (const name of ["spec", "plan", "tasks"] as const) {
      if (readFrontmatter(unrecordedPaths[name])?.status !== "approved") {
        return stop(`${name}.md must be approved before delegation.`, baseDetails);
      }
    }
  } else {
    if (!modules.logbook.available) {
      return stop(`Logbook is required but was not found at ${modules.logbook.path}. For an unrecorded change, pass --unrecorded.`, baseDetails);
    }

    const showResult = await dependencies.logbook.show(options.changeId);
    if (!showResult.ok) return stop(showResult.error, baseDetails);
    const change = showResult.value;
    repositoryId = change.repository.trim();
    for (const name of ["spec", "plan", "tasks"] as const) {
      if (change.documents[name] !== "approved") {
        return stop(`${name}.md must be approved before delegation.`, baseDetails);
      }
    }
    const blockedBy = blockingPrerequisites(change.prerequisites);
    if (blockedBy.length > 0) {
      return stop(blockedMessage(options.changeId, blockedBy), { ...baseDetails, blocked_by: blockedBy });
    }
    const name = machineName(environment, dependencies.hostname);
    if (!name.ok) return stop(name.error, baseDetails);
    machine = name.name;
    const specification = await dependencies.logbook.document(options.changeId, "spec");
    if (!specification.ok) return stop(specification.error, baseDetails);
    if (specification.value.status !== "approved") {
      return stop("spec.md must be approved before delegation.", baseDetails);
    }
    recordedSpecBody = specification.value.body;
    recordedChange = change;
  }

  const repository = findRepository(runner, modules, repositoryId, options.repoPath);
  if (!repository.ok) return stop(repository.error, baseDetails);
  const repositoryPath = repository.path;
  const origin = originRemote(runner, repositoryPath);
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
    const specText = options.unrecorded
      ? readFileSync(unrecordedPaths!.spec, "utf8")
      : recordedSpecBody!;
    const title = specificationTitle(specText, options.unrecorded ? slug : options.changeId);
    const reviewPaths = options.unrecorded
      ? { spec: unrecordedPaths!.spec, plan: unrecordedPaths!.plan }
      : undefined;
    promptValues = {
      branch: options.branch,
      base: options.base,
      change_id: options.unrecorded ? "" : options.changeId,
      logbook_path: modules.logbook.path,
      document_reading: options.unrecorded
        ? `Read these change documents at their absolute paths:\n\n- Specification: \`${unrecordedPaths!.spec}\`\n- Plan: \`${unrecordedPaths!.plan}\`\n- Tasks: \`${unrecordedPaths!.tasks}\``
        : recordedDocumentInstructions(modules.logbook.path, options.changeId),
      review_documents: reviewDocumentInstructions(modules.logbook.path, options.changeId, reviewPaths),
      spec_reference: options.unrecorded
        ? `at \`${unrecordedPaths!.spec}\``
        : `with \`${logbookShellCommand(modules.logbook.path, ["show", options.changeId, "--document", "spec"])}\``,
      finish: `. ${nextStep}`,
      done: `: "${nextStep}"`,
      title: options.unrecorded || title === options.changeId ? title : `${options.changeId}: ${title}`,
    };
    promptValues.commits = fillTemplate(commitSection(template, !options.unrecorded), promptValues);
    promptValues.merge_request = fillTemplate(mergeRequestSection(template, origin !== undefined), promptValues);
    promptValues.constitution = constitutionSection(template, hasConstitution(runner, repositoryPath, options.base));
    // Check every prompt before Herdr is asked about the worktree: the mode and
    // a resume's agent are only known after that.
    for (const promptMode of ["delegate", "resume"] as const) {
      for (const name of HARNESS_TYPE_NAMES) {
        renderPrompt(template, promptMode, name, { ...promptValues, worktree_path: "<worktree>" });
      }
    }
  } catch (error) {
    return stop(error instanceof Error ? error.message : String(error), baseDetails);
  }

  // Claim the change for this machine, with where the merge request will come
  // from, before any Herdr call (ADR 0009). Another machine's claim, a
  // mismatch, or a failed claim stops before a worktree exists. A later stop
  // keeps the claim; a resume on this machine claims again, which changes
  // nothing.
  if (recordedChange) {
    const recordedRemote = recordedChange.remote ?? undefined;
    const recordedBranch = recordedChange.branch ?? undefined;
    if (trackable && (
      (recordedRemote !== undefined && recordedRemote !== origin) ||
      (recordedBranch !== undefined && recordedBranch !== options.branch)
    )) {
      return stop(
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
    const claimed = await dependencies.logbook.claim(options.changeId, trackable && !addRemote
      ? { machine, remote: origin, branch: options.branch }
      : { machine });
    if (!claimed.ok) return stop(`${claimed.error.replace(/\.$/, "")}. Nothing was delegated.`, baseDetails);
    const warnings = [...claimed.warnings];
    if (addRemote) {
      const recorded = await dependencies.logbook.record(options.changeId, {
        remote: origin,
        ...(recordedBranch === undefined ? { branch: options.branch } : {}),
      });
      if (!recorded.ok) return stop(recorded.error, baseDetails);
      warnings.push(...recorded.warnings);
    }
    if (warnings.length) baseDetails.warnings = warnings;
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
  let agent: string = options.harnessType;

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
      if (options.harnessTypeGiven && pane.agent !== options.harnessType) {
        return stop(`The worktree's agent is '${pane.agent}'. Resume it without --harness-type or with --harness-type ${pane.agent}. No prompt was sent.`, {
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
    if (pane.hasAgent && !(pane.agent && isHarnessType(pane.agent)) && !options.harnessTypeGiven) {
      return stop(`The worktree's agent is unknown. Resume it with --harness-type <${HARNESS_TYPE_NAMES.join("|")}>. No prompt was sent.`, {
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
  const promptAgent: HarnessType = isHarnessType(agent) ? agent : options.harnessType;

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

export type QueuedRequest = { changeId: string; branch: string; base: string; harnessType: string; repoPath: string };
export type QueuedContext = {
  runner: Runner;
  environment: Environment;
  homeDirectory: string;
  runtime?: Runtime;
  templatePath?: string;
  hostname?: () => string;
};

// Delegates a change the watcher has claimed, as `bridge delegate` would with
// the recorded branch and harness type. It never resumes.
export async function delegateQueued(request: QueuedRequest, logbook: Logbook, context: QueuedContext): Promise<Report> {
  if (!isHarnessType(request.harnessType)) {
    return stop(`the recorded harness type '${request.harnessType}' is not one of: ${HARNESS_TYPE_NAMES.join(", ")}.`, {
      change: request.changeId,
    });
  }
  return delegate({
    changeId: request.changeId,
    branch: request.branch,
    base: request.base,
    repoPath: request.repoPath,
    harnessType: request.harnessType,
    harnessTypeGiven: true,
    resume: false,
    timeoutMs: DEFAULT_TIMEOUT_MS,
    json: false,
  }, {
    runner: context.runner,
    environment: context.environment,
    homeDirectory: context.homeDirectory,
    templatePath: context.templatePath ?? TEMPLATE_PATH,
    runtime: context.runtime ?? realRuntime,
    temporaryDirectory: tmpdir(),
    logbook,
    hostname: context.hostname,
  });
}

export async function runDelegateCommand(
  args: string[],
  runner: Runner,
  environment: Environment,
  logbookOverride?: Logbook,
): Promise<DelegateCommandResult> {
  let options: DelegateOptions | "help";
  try {
    options = parseDelegateOptions(args);
  } catch (error) {
    const report: Report = {
      ok: false,
      outcome: "stopped",
      message: error instanceof Error ? error.message : String(error),
    };
    return { kind: "report", code: 2, report, json: args.includes("--json") };
  }
  if (options === "help") return { kind: "help", code: 0 };

  const modules = discoverModules(environment, homedir());
  const asyncRunner = (command: string, commandArgs: string[]) => Promise.resolve(runner.run(command, commandArgs));
  const logbook = logbookOverride ?? createLogbook(modules.logbook.path, npmTransport(asyncRunner));
  const report = await delegate(options, {
    runner,
    environment,
    homeDirectory: homedir(),
    templatePath: TEMPLATE_PATH,
    runtime: realRuntime,
    temporaryDirectory: tmpdir(),
    logbook,
  });
  return { kind: "report", code: report.ok ? 0 : 1, report, json: options.json };
}
