import { readFileSync } from "node:fs";
import type { CommandResult, Runner } from "../../../src/shared/types.ts";

// A runner that answers the Herdr commands the helm uses from a model of
// worktrees, workspaces, and panes, as Herdr would. Time comes from the test's
// fake clock. Every other command is an error. Every call is recorded.

// Herdr's limit on one line while the terminal is in canonical mode.
const LINE_LIMIT_BYTES = 1_024;
// Herdr's rule for agent names, from its invalid_agent_name error.
const AGENT_NAME = /^[a-z][a-z0-9_-]{0,31}$/;
const SHELL_PID = 100;
const PROGRAM_PID = 200;
// The harness picker's keys, as scripts/start-agent.sh offers them.
const PICKER_KEYS: Record<string, string> = { p: "pi", c: "claude", g: "copilot" };

export const PICKER_OUTPUT = readFileSync(new URL("../../fixtures/pane-read-picker.txt", import.meta.url), "utf8");

// What runs in a pane: an agent, the harness picker, a plain shell prompt, or
// another program.
export type PaneContent = "agent" | "picker" | "shell" | "busy";
type ForegroundProcess = { argv0?: string; name?: string };

export type HerdrPane = {
  id: string;
  workspaceId: string;
  cwd: string;
  // The foreground program's folder; the pane's own folder by default.
  foregroundCwd?: string;
  content: PaneContent;
  // The agent Herdr names on the pane, and its session.
  agent?: string | undefined;
  agentSession?: Record<string, unknown>;
  // The agent_status that `pane get` reports.
  status: string;
  // Status and agent changes that take effect once the clock reaches `at`.
  changes: Array<{ at: number; status?: string; agent?: string }>;
  // What `pane read` shows.
  screen: string;
  // Overrides the processes derived from the agent.
  foregroundProcesses?: ForegroundProcess[];
  // An agent started with exec runs in the shell's process group.
  foregroundIsShell?: boolean;
  // The terminal keeps the line limit until the clock reaches this time.
  canonicalUntil: number;
  // Lines `pane run` accepted and keys `pane send-text` typed.
  sent: string[];
  keys: string[];
};

// `linked` and `repoRoot` describe a linked worktree of the repository at
// `repoRoot`; `worktree list` and `workspace list` report them when set.
export type HerdrWorktree = {
  branch: string;
  path: string;
  workspaceId?: string | undefined;
  parentWorkspaceId?: string;
  linked?: boolean;
  repoRoot?: string | undefined;
};
type RepositoryWorkspace = { workspaceId: string; cwd: string };

export type NewPane = Partial<Omit<HerdrPane, "workspaceId" | "sent" | "keys">> & {
  workspaceId?: string | undefined;
};

export type HerdrCommand =
  | "worktree list"
  | "worktree create"
  | "worktree open"
  | "worktree remove"
  | "workspace list"
  | "workspace create"
  | "pane list"
  | "pane get"
  | "pane read"
  | "pane run"
  | "pane send-text"
  | "pane process-info"
  | "agent start"
  | "tab create";

// A refusal: Herdr's output, and how many calls it refuses (all by default).
export type HerdrFailure = { stdout?: string; stderr?: string; times?: number };

export function lineLimitRefusal(bytes: number): string {
  return JSON.stringify({
    error: {
      code: "pane_send_failed",
      message: `input contains a ${bytes}-byte line but the terminal is in canonical mode with a ${LINE_LIMIT_BYTES}-byte limit; wait for the shell prompt and retry`,
    },
    id: "cli:request",
  });
}

export class InMemoryHerdr implements Runner {
  readonly calls: Array<{ command: string; args: string[] }> = [];
  readonly worktrees: HerdrWorktree[] = [];
  readonly repositoryWorkspaces: RepositoryWorkspace[] = [];
  readonly panes: HerdrPane[] = [];
  readonly failures: Partial<Record<HerdrCommand, HerdrFailure>> = {};
  missingCli = false;
  // The root pane of the next created or opened worktree.
  newPane: NewPane = { content: "agent", agent: "pi" };
  // The root pane of the next created tab: a plain shell, as without a layout.
  newTabPane: NewPane = { content: "shell" };
  // Tabs that `tab create` opened, with their workspace and root pane.
  readonly tabs: Array<{ id: string; workspaceId: string; label?: string | undefined; paneId: string }> = [];
  private nextId = 1;
  private readonly now: () => number;
  // Where `worktree create` puts a new worktree.
  private readonly worktreePath: (branch: string) => string;
  version = "0.9.5";

  constructor(
    now: () => number,
    worktreePath: (branch: string) => string = (branch) => `/worktrees/${branch.replaceAll("/", "-")}`,
  ) {
    this.now = now;
    this.worktreePath = worktreePath;
  }

  addWorktree(branch: string, path: string, workspaceId?: string): HerdrWorktree {
    const worktree = { branch, path, workspaceId };
    this.worktrees.push(worktree);
    return worktree;
  }

  addRepositoryWorkspace(workspaceId: string, cwd: string): RepositoryWorkspace {
    const workspace = { workspaceId, cwd };
    this.repositoryWorkspaces.push(workspace);
    return workspace;
  }

  addPane(worktree: HerdrWorktree, pane: NewPane = {}): HerdrPane {
    worktree.workspaceId ??= pane.workspaceId ?? `workspace-${this.nextId++}`;
    const content = pane.content ?? "agent";
    const created: HerdrPane = {
      id: `pane-${this.nextId++}`,
      status: content === "agent" ? "idle" : "unknown",
      changes: [],
      screen: content === "picker" ? PICKER_OUTPUT : "",
      canonicalUntil: 0,
      cwd: worktree.path,
      ...pane,
      content,
      workspaceId: worktree.workspaceId,
      sent: [],
      keys: [],
    };
    this.panes.push(created);
    return created;
  }

  herdrCalls(): string[][] {
    return this.calls.filter((call) => call.command === "herdr").map((call) => call.args);
  }

  run(command: string, args: string[]): CommandResult {
    this.calls.push({ command, args });
    if (command === "herdr" && this.missingCli) {
      throw Object.assign(new Error("spawn herdr ENOENT"), { code: "ENOENT" });
    }
    if (command !== "herdr") return result(2, "", `unexpected command: ${command}`);
    if (args[0] === "--version") return result(0, `herdr ${this.version}\n`);
    const [group, action, ...rest] = args;
    const name = `${group} ${action}` as HerdrCommand;
    this.applyChanges();
    const failure = this.failures[name];
    if (failure && failure.times !== 0) {
      if (failure.times !== undefined) failure.times -= 1;
      // Herdr refuses a start when the agent blocks during startup.
      const pane = name === "agent start" ? this.pane(rest[rest.indexOf("--pane") + 1]) : undefined;
      if (pane) pane.status = "blocked";
      return result(1, failure.stdout ?? "", failure.stderr ?? "");
    }
    switch (name) {
      case "worktree list": {
        const workspaceId = rest.includes("--workspace") ? rest[rest.indexOf("--workspace") + 1] : undefined;
        if (workspaceId) {
          const parent = this.repositoryWorkspaces.find((candidate) => candidate.workspaceId === workspaceId);
          const child = this.worktrees.find((candidate) => candidate.workspaceId === workspaceId);
          const repoRoot = parent?.cwd ?? child?.repoRoot ?? child?.path;
          if (!repoRoot)
            return result(
              1,
              "",
              JSON.stringify({ error: { code: "not_git_worktree", message: "not a Git worktree" } }),
            );
          // Like Herdr 0.9.5, a linked child lists its repository with the parent as source.
          const sourceWorkspaceId = child?.linked
            ? (this.repositoryWorkspaces.find((candidate) => candidate.cwd === repoRoot)?.workspaceId ?? null)
            : workspaceId;
          return json({
            source: { repo_root: repoRoot, source_workspace_id: sourceWorkspaceId },
            worktrees: this.worktrees
              .filter((worktree) => (worktree.repoRoot ?? worktree.path) === repoRoot)
              .map(({ branch, path, workspaceId: openWorkspaceId, linked }) => ({
                branch,
                path,
                open_workspace_id: openWorkspaceId,
                is_linked_worktree: linked,
              })),
          });
        }
        return json({
          worktrees: this.worktrees.map(({ branch, path, workspaceId, linked }) => ({
            branch,
            path,
            open_workspace_id: workspaceId,
            is_linked_worktree: linked,
          })),
        });
      }
      case "workspace list":
        return json({
          workspaces: [
            ...this.repositoryWorkspaces.map(({ workspaceId }) => ({ workspace_id: workspaceId })),
            ...this.worktrees
              .filter((worktree) => worktree.workspaceId)
              .map((worktree) => ({
                workspace_id: worktree.workspaceId,
                worktree: { is_linked_worktree: worktree.linked === true, repo_root: worktree.repoRoot },
              })),
          ],
        });
      case "workspace create": {
        const cwd = rest[rest.indexOf("--cwd") + 1];
        if (!cwd) return result(1, "", "workspace create needs --cwd");
        const workspaceId = `workspace-${this.nextId++}`;
        this.addRepositoryWorkspace(workspaceId, cwd);
        return json({ workspace: { workspace_id: workspaceId } });
      }
      case "worktree remove": {
        const workspaceId = rest[rest.indexOf("--workspace") + 1];
        const index = this.worktrees.findIndex((candidate) => candidate.workspaceId === workspaceId);
        if (index < 0) return result(1, "", `no workspace ${workspaceId}`);
        this.worktrees.splice(index, 1);
        for (let pane = this.panes.length - 1; pane >= 0; pane -= 1) {
          if (this.panes[pane].workspaceId === workspaceId) this.panes.splice(pane, 1);
        }
        return json({});
      }
      case "worktree create": {
        const branch = rest[rest.indexOf("--branch") + 1];
        const parentWorkspaceId = rest.includes("--workspace") ? rest[rest.indexOf("--workspace") + 1] : undefined;
        const parent = this.repositoryWorkspaces.find((candidate) => candidate.workspaceId === parentWorkspaceId);
        const path = rest.includes("--path") ? rest[rest.indexOf("--path") + 1] : this.worktreePath(branch);
        const worktree = this.addWorktree(branch, path);
        if (parentWorkspaceId) {
          worktree.parentWorkspaceId = parentWorkspaceId;
          worktree.repoRoot = parent?.cwd ?? rest[rest.indexOf("--cwd") + 1];
          worktree.linked = true;
        }
        const pane = this.openRootPane(worktree);
        return json({
          root_pane: { pane_id: pane.id, workspace_id: pane.workspaceId },
          worktree: { path: worktree.path },
        });
      }
      case "worktree open": {
        const path = rest[rest.indexOf("--path") + 1];
        const worktree = this.worktrees.find((candidate) => candidate.path === path);
        if (!worktree) return result(1, "", `no worktree at ${path}`);
        if (rest.includes("--workspace")) {
          worktree.parentWorkspaceId = rest[rest.indexOf("--workspace") + 1];
          worktree.repoRoot = this.repositoryWorkspaces.find(
            (candidate) => candidate.workspaceId === worktree.parentWorkspaceId,
          )?.cwd;
          worktree.linked = true;
        }
        const pane = this.openRootPane(worktree);
        return json({
          root_pane: { pane_id: pane.id, workspace_id: pane.workspaceId },
          workspace: { id: pane.workspaceId },
          worktree: { path: worktree.path },
        });
      }
      case "tab create": {
        const workspaceId = rest[rest.indexOf("--workspace") + 1];
        const cwd = rest[rest.indexOf("--cwd") + 1];
        const label = rest.includes("--label") ? rest[rest.indexOf("--label") + 1] : undefined;
        // A tab opens in a worktree's workspace or in a repository workspace.
        const repositoryWorkspace = this.repositoryWorkspaces.find(
          (candidate) => candidate.workspaceId === workspaceId,
        );
        const worktree =
          this.worktrees.find((candidate) => candidate.workspaceId === workspaceId) ??
          (repositoryWorkspace ? { branch: "", path: repositoryWorkspace.cwd, workspaceId } : undefined);
        if (!worktree) return result(1, "", `no workspace ${workspaceId}`);
        const tabId = `${workspaceId}:t${this.nextId++}`;
        const pane = this.addPane(worktree, { cwd, ...this.newTabPane, changes: [...(this.newTabPane.changes ?? [])] });
        this.tabs.push({ id: tabId, workspaceId, label, paneId: pane.id });
        return json({
          root_pane: { pane_id: pane.id, workspace_id: workspaceId, tab_id: tabId },
          tab: { tab_id: tabId, workspace_id: workspaceId, label },
        });
      }
      case "pane list":
        return json({
          panes: this.panes.map((pane) => ({
            pane_id: pane.id,
            workspace_id: pane.workspaceId,
            cwd: pane.cwd,
            foreground_cwd: pane.foregroundCwd ?? pane.cwd,
            agent: pane.agent,
            agent_session: pane.agentSession,
          })),
        });
      case "pane get": {
        const pane = this.pane(rest[0]);
        if (!pane) return result(1, "", "pane not found");
        return json({
          pane: {
            pane_id: pane.id,
            agent_status: pane.status,
            workspace_id: pane.workspaceId,
            agent: pane.agent,
            agent_session: pane.agentSession,
          },
        });
      }
      case "pane read": {
        const pane = this.pane(rest[0]);
        return pane ? result(0, pane.screen) : result(1, "", "pane not found");
      }
      case "pane send-text": {
        const [paneId, key] = rest;
        const pane = this.pane(paneId);
        if (!pane) return result(1, "", "pane not found");
        pane.keys.push(key);
        const agent = PICKER_KEYS[key];
        if (pane.content === "picker" && agent) {
          pane.screen += `\nstarting ${agent}\n`;
          this.startAgent(pane, agent);
        }
        return result(0, "");
      }
      case "pane process-info": {
        const pane = this.pane(rest[rest.indexOf("--pane") + 1]);
        if (!pane) return result(1, "", "pane not found");
        const agent =
          pane.agent ?? (typeof pane.agentSession?.agent === "string" ? pane.agentSession.agent : undefined);
        const derived =
          agent === "pi"
            ? [{ argv0: "pi", name: "node" }]
            : agent === "claude"
              ? [{ argv0: "claude", name: "claude" }]
              : agent === "copilot"
                ? [{ argv0: "copilot", name: "copilot" }]
                : [];
        const shellGroup = pane.foregroundIsShell ?? pane.content === "shell";
        return json({
          process_info: {
            shell_pid: SHELL_PID,
            foreground_process_group_id: shellGroup ? SHELL_PID : PROGRAM_PID,
            foreground_processes: pane.foregroundProcesses ?? derived,
          },
        });
      }
      case "agent start": {
        const agentName = rest[0];
        const kind = rest[rest.indexOf("--kind") + 1];
        const pane = this.pane(rest[rest.indexOf("--pane") + 1]);
        if (!pane) return result(1, "", "pane not found");
        if (!AGENT_NAME.test(agentName))
          return result(1, "", JSON.stringify({ error: { code: "invalid_agent_name" } }));
        this.startAgent(pane, kind);
        return result(0, "{}");
      }
      case "pane run": {
        const [paneId, line] = rest;
        const pane = this.pane(paneId);
        if (!pane) return result(1, "", "pane not found");
        const bytes = Buffer.byteLength(line ?? "");
        if (this.now() < pane.canonicalUntil && bytes > LINE_LIMIT_BYTES) return result(1, "", lineLimitRefusal(bytes));
        pane.sent.push(line ?? "");
        // The harness picker started at a shell prompt.
        if (pane.content === "shell" && /start-agent\.sh'?$/.test(line ?? "")) {
          pane.content = "picker";
          pane.screen = PICKER_OUTPUT;
          return result(0, "");
        }
        pane.status = "working";
        return result(0, "");
      }
      default:
        return result(2, "", `unexpected Herdr command: ${args.join(" ")}`);
    }
  }

  pane(paneId: string): HerdrPane | undefined {
    return this.panes.find((pane) => pane.id === paneId);
  }

  // Opening a worktree replaces its panes with one new root pane.
  private openRootPane(worktree: HerdrWorktree): HerdrPane {
    const { workspaceId, ...pane } = this.newPane;
    for (let index = this.panes.length - 1; index >= 0; index -= 1) {
      if (this.panes[index].workspaceId === worktree.workspaceId) this.panes.splice(index, 1);
    }
    worktree.workspaceId = workspaceId ?? worktree.workspaceId ?? `workspace-${this.nextId++}`;
    return this.addPane(worktree, { ...pane, changes: [...(pane.changes ?? [])], workspaceId: worktree.workspaceId });
  }

  private startAgent(pane: HerdrPane, agent: string): void {
    pane.content = "agent";
    pane.agent = agent;
    pane.status = "idle";
  }

  private applyChanges(): void {
    const now = this.now();
    for (const pane of this.panes) {
      while (pane.changes.length > 0 && pane.changes[0].at <= now) {
        const change = pane.changes.shift()!;
        if (change.status !== undefined) pane.status = change.status;
        if (change.agent !== undefined) pane.agent = change.agent;
      }
    }
  }
}

function result(code: number, stdout: string, stderr = ""): CommandResult {
  return { code, stdout, stderr };
}

function json(value: unknown): CommandResult {
  return result(0, JSON.stringify({ result: value }));
}
