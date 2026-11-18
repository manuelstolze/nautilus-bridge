import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { writeFile } from "node:fs/promises";
import { symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { main } from "../../../scripts/bridge.ts";
import {
  HARNESS_TYPES,
  checkForegroundAgent,
  delegate,
  HERDR_AGENT_NAME,
  herdrAgentName,
  isLineLimitRefusal,
  type DelegateOptions,
  type Dependencies,
  type Runtime,
} from "../../../src/stations/helm/helm.ts";
import { createInMemoryLogbook, type InMemoryLogbook } from "../../shared/in-memory-logbook.ts";
import { createLogbook, type Change, type LogbookDocument } from "../../../src/shared/logbook.ts";
import { discoverModules } from "../../../src/shared/modules.ts";
import type { CommandResult, Runner } from "../../../src/shared/types.ts";

type Fixture = {
  root: string;
  home: string;
  logbook: string;
  charts: string;
  library: string;
  repository: string;
  worktree: string;
};
type Environment = Record<string, string | undefined>;

const RECORDED_NEXT_STEP = "After the merge, run `npm run bridge -- merge-request NBR-0006` to record the merge request and mark the change done.";
const BLOCKED_BY = [
  { id: "NLO-0011", reason: "approved" },
  { id: "NCH-0009", reason: "abandoned" },
  { id: "NBR-0099", reason: "not in the Logbook" },
];
const BLOCKED_MESSAGE = "NBR-0006 is blocked by its prerequisites: NLO-0011 (approved), NCH-0009 (abandoned), NBR-0099 (not in the Logbook). Nothing was delegated.";
const TEMPLATE = fileURLToPath(new URL("../../../src/stations/helm/delegate-prompt.md", import.meta.url));
const BRIDGE_ROOT = resolve(fileURLToPath(new URL("../../..", import.meta.url)));
const PICKER = fileURLToPath(new URL("../../../scripts/start-agent.sh", import.meta.url));
const PICKER_OUTPUT = readFileSync(new URL("../../fixtures/pane-read-picker.txt", import.meta.url), "utf8");
const APPROVED: {
  path: string;
  id: string;
  key: string;
  repository: string | undefined;
  remote?: string;
  branch?: string;
  merge_request?: string | null;
  merge_request_status?: string | null;
  prerequisites?: unknown;
  queued?: boolean;
  claimed_by?: string | null;
  harness_type?: string | null;
  documents: Record<"spec" | "plan" | "tasks", { status: string }>;
} = {
  path: "../deprecated-path-must-not-be-read",
  id: "NBR-0006",
  key: "NBR",
  repository: "demo",
  prerequisites: [],
  documents: {
    spec: { status: "approved" },
    plan: { status: "approved" },
    tasks: { status: "approved" },
  },
};

class FakeRunner implements Runner {
  readonly calls: Array<{ command: string; args: string[] }> = [];
  readonly worktreePath: string;
  readonly repositoryPath: string;
  change = structuredClone(APPROVED);
  chartStatus = "ok";
  worktrees: Array<Record<string, unknown>> = [];
  panes: Array<Record<string, unknown>> = [];
  paneStatuses = new Map<string, string[]>();
  promptLines: string[] = [];
  sendError = false;
  sendResults: CommandResult[] = [];
  foregroundProcesses?: Array<{ argv0?: string; name?: string }>;
  foregroundProcessGroupMatchesShell = false;
  processInfoError = false;
  paneAgentChanges = new Map<string, string[]>();
  onWorktreeCreate?: () => void;
  worktreeListError = false;
  paneListError = false;
  paneGetError = false;
  openError = false;
  gitRootError = false;
  // The target repository's `origin` remote, or undefined when it has none.
  origin?: string;
  specBody = "# Specification: Sample change\n\nBody.\n";
  // What a new or reopened pane shows: an agent started by the layout, the
  // harness picker, a plain shell prompt, or another program.
  newPane: "agent" | "picker" | "shell" | "busy" = "agent";
  layoutAgent = "pi";
  agentStartError = "";
  paneOutput?: string;
  paneGetFailures = 0;
  sentKeys: string[] = [];
  startedKinds: string[] = [];

  constructor(fixture: Fixture) {
    this.worktreePath = fixture.worktree;
    this.repositoryPath = fixture.repository;
  }

  setPaneStatus(paneId: string, ...statuses: string[]): void {
    this.paneStatuses.set(paneId, statuses.length ? statuses : ["idle"]);
  }

  setPaneAgents(paneId: string, ...agents: string[]): void {
    this.paneAgentChanges.set(paneId, agents);
  }

  private openPane(paneId: string, workspaceId: string): void {
    const pane: Record<string, unknown> = {
      pane_id: paneId,
      workspace_id: workspaceId,
      cwd: this.worktreePath,
      foreground_cwd: this.worktreePath,
    };
    if (this.newPane === "agent") pane.agent = this.layoutAgent;
    this.panes = [pane];
    this.setPaneStatus(paneId, this.newPane === "agent" ? "idle" : "unknown");
  }

  private startAgent(paneId: string, agent: string): void {
    const pane = this.panes.find((candidate) => candidate.pane_id === paneId);
    if (pane) pane.agent = agent;
    this.newPane = "agent";
    this.setPaneStatus(paneId, "idle");
  }

  run(command: string, args: string[]) {
    this.calls.push({ command, args });
    if (command === "npm") {
      const script = args[args.indexOf("-s") + 1];
      const commandArgs = args.slice(args.indexOf("--") + 1);
      if (script === "charts" && commandArgs[0] === "show") {
        return this.result(0, JSON.stringify({
          local_path: this.repositoryPath,
          local_path_status: this.chartStatus,
        }));
      }
      return this.result(2, "unexpected npm script");
    }

    if (command === "git") {
      if (args.includes("remote")) {
        return this.origin === undefined
          ? this.result(2, "", "error: No such remote 'origin'")
          : this.result(0, `${this.origin}\n`);
      }
      if (args.includes("rev-parse")) {
        return this.gitRootError
          ? this.result(1, "", "not a Git worktree")
          : this.result(0, `${this.repositoryPath}\n`);
      }
      return this.result(2, "unexpected git command");
    }

    if (command !== "herdr") return this.result(2, "unexpected command");
    const [group, action, ...rest] = args;
    if (group === "worktree" && action === "list") {
      if (this.worktreeListError) return this.result(1, "list failed");
      return this.result(0, JSON.stringify({ result: { worktrees: this.worktrees } }));
    }
    if (group === "pane" && action === "list") {
      if (this.paneListError) return this.result(1, "", "pane list failed");
      return this.result(0, JSON.stringify({ result: { panes: this.panes } }));
    }
    if (group === "pane" && action === "get") {
      if (this.paneGetError) return this.result(1, "", "pane get failed");
      if (this.paneGetFailures > 0) {
        this.paneGetFailures -= 1;
        return this.result(1, "", "pane get failed");
      }
      const paneId = rest[0];
      const statuses = this.paneStatuses.get(paneId);
      if (!statuses?.length) return this.result(1, "pane not found");
      const status = statuses.length > 1 ? statuses.shift()! : statuses[0];
      const agents = this.paneAgentChanges.get(paneId);
      if (agents?.length) {
        const pane = this.panes.find((candidate) => candidate.pane_id === paneId);
        if (pane) pane.agent = agents.length > 1 ? agents.shift()! : agents[0];
      }
      const pane = this.panes.find((candidate) => candidate.pane_id === paneId);
      const workspaceId = typeof pane?.workspace_id === "string" ? pane.workspace_id : "workspace-new";
      return this.result(0, JSON.stringify({
        result: { pane: { pane_id: paneId, agent_status: status, workspace_id: workspaceId, agent: pane?.agent, agent_session: pane?.agent_session } },
      }));
    }
    if (group === "pane" && action === "read") {
      return this.result(0, this.paneOutput ?? (this.newPane === "picker" ? PICKER_OUTPUT : ""));
    }
    if (group === "pane" && action === "send-text") {
      const [paneId, key] = rest;
      this.sentKeys.push(key);
      if (this.newPane === "picker") this.startAgent(paneId, key === "c" ? "claude" : "pi");
      return this.result(0, "");
    }
    if (group === "pane" && action === "process-info") {
      if (this.processInfoError) return this.result(1, "", "process info failed");
      const paneId = rest[rest.indexOf("--pane") + 1];
      const pane = this.panes.find((candidate) => candidate.pane_id === paneId);
      const session = pane?.agent_session;
      const sessionAgent = session && typeof session === "object" && !Array.isArray(session)
        ? (session as Record<string, unknown>).agent
        : undefined;
      const agent = typeof pane?.agent === "string" ? pane.agent : typeof sessionAgent === "string" ? sessionAgent : undefined;
      const foregroundProcesses = this.foregroundProcesses ?? (agent === "pi"
        ? [{ argv0: "pi", name: "node" }]
        : agent === "claude" ? [{ argv0: "claude", name: "claude" }] : []);
      const shellPid = 100;
      return this.result(0, JSON.stringify({ result: { process_info: {
        shell_pid: shellPid,
        foreground_process_group_id: this.newPane === "shell" || this.foregroundProcessGroupMatchesShell ? shellPid : 200,
        foreground_processes: foregroundProcesses,
      } } }));
    }
    if (group === "agent" && action === "start") {
      const kind = rest[rest.indexOf("--kind") + 1];
      const paneId = rest[rest.indexOf("--pane") + 1];
      this.startedKinds.push(kind);
      if (this.agentStartError) {
        this.setPaneStatus(paneId, "blocked");
        return this.result(1, "", this.agentStartError);
      }
      this.startAgent(paneId, kind);
      return this.result(0, "{}");
    }
    if (group === "worktree" && action === "create") {
      const paneId = "pane-new";
      this.openPane(paneId, "workspace-new");
      this.onWorktreeCreate?.();
      return this.result(0, JSON.stringify({ result: {
        root_pane: { pane_id: paneId, workspace_id: "workspace-new" },
        worktree: { path: this.worktreePath },
      } }));
    }
    if (group === "worktree" && action === "open") {
      if (this.openError) return this.result(1, "open failed");
      const paneId = "pane-open";
      this.openPane(paneId, "workspace-open");
      return this.result(0, JSON.stringify({ result: {
        root_pane: { pane_id: paneId, workspace_id: "workspace-open" },
        workspace: { id: "workspace-open" },
        worktree: { path: this.worktreePath },
      } }));
    }
    if (group === "pane" && action === "run") {
      this.promptLines.push(rest[1] ?? "");
      const queuedResult = this.sendResults.shift();
      if (queuedResult) {
        if (queuedResult.code === 0) this.setPaneStatus(rest[0], "working");
        return queuedResult;
      }
      if (this.sendError) return this.result(1, "send failed");
      this.setPaneStatus(rest[0], "working");
      return this.result(0, "");
    }
    return this.result(2, `unexpected Herdr command: ${args.join(" ")}`);
  }

  private result(code: number, stdout: string, stderr = "") {
    return { code, stdout, stderr };
  }
}

async function makeFixture(): Promise<Fixture> {
  const root = await mkdtemp(join(tmpdir(), "bridge-test-"));
  const fixture: Fixture = {
    root,
    home: join(root, "nautilus-home"),
    logbook: join(root, "logbook"),
    charts: join(root, "charts"),
    library: join(root, "library"),
    repository: join(root, "repository"),
    worktree: join(root, "worktree"),
  };
  for (const path of [fixture.home, join(fixture.logbook, "changes"), fixture.charts, fixture.library, fixture.repository, fixture.worktree]) {
    await mkdir(path, { recursive: true });
  }
  return fixture;
}

function environment(fixture: Fixture): Environment {
  return {
    HERDR_ENV: "1",
    NAUTILUS_HOME: fixture.home,
    NAUTILUS_LOGBOOK: fixture.logbook,
    NAUTILUS_CHARTS: fixture.charts,
    NAUTILUS_LIBRARY: fixture.library,
    NAUTILUS_MACHINE: "laptop-1",
  };
}

function options(overrides: Partial<DelegateOptions> = {}): DelegateOptions {
  return {
    changeId: "NBR-0006",
    branch: "feat/NBR-0006-sample",
    base: "main",
    harnessType: "pi",
    harnessTypeGiven: false,
    resume: false,
    timeoutMs: 1_000,
    json: false,
    ...overrides,
  };
}

function fakeRuntime(): Runtime {
  let time = 0;
  return {
    now: () => time,
    sleep: async (milliseconds) => { time += milliseconds; },
  };
}

const logbooks = new WeakMap<FakeRunner, InMemoryLogbook>();

function logbookFor(runner: FakeRunner): InMemoryLogbook {
  const existing = logbooks.get(runner);
  if (existing) return existing;
  const source = runner.change;
  const status = (name: "spec" | "plan" | "tasks") => {
    const value = source.documents[name]?.status;
    return typeof value === "string" ? value : undefined;
  };
  const prerequisites = Array.isArray(source.prerequisites)
    ? source.prerequisites.flatMap((value) => {
      if (!value || typeof value !== "object" || Array.isArray(value)) return [];
      const item = value as Record<string, unknown>;
      if (typeof item.id !== "string") return [];
      return [{ id: item.id, status: typeof item.status === "string" || item.status === null ? item.status : "unknown status" }];
    })
    : [];
  const typed: Change = {
    id: source.id,
    repository: source.repository ?? "demo",
    slug: "sample",
    ticket: null,
    remote: source.remote ?? null,
    branch: source.branch ?? null,
    documents: { spec: status("spec"), plan: status("plan"), tasks: status("tasks") },
    mergeRequest: source.merge_request ?? null,
    mergeRequestStatus: source.merge_request_status ?? null,
    prerequisites,
    queued: source.queued === true,
    claimedBy: source.claimed_by ?? null,
    harnessType: source.harness_type ?? null,
  };
  const specStatus = status("spec") ?? "approved";
  const specDocument: LogbookDocument = {
    text: `---\nstatus: ${specStatus}\n---\n\n${runner.specBody}`,
    body: runner.specBody,
    status: specStatus,
    frontmatter: { status: specStatus },
  };
  const logbook = createInMemoryLogbook({
    changes: [typed],
    documents: { [typed.id]: { spec: specDocument } },
  });
  logbooks.set(runner, logbook);
  return logbook;
}

function assertClaimBeforeHerdr(logbook: InMemoryLogbook, runner: FakeRunner): void {
  const claim = logbook.claim.bind(logbook);
  logbook.claim = async (...args) => {
    assert.equal(runner.calls.some((call) => call.command === "herdr"), false);
    return claim(...args);
  };
}

function dependencies(fixture: Fixture, runner: FakeRunner, env = environment(fixture), runtime?: Runtime): Dependencies {
  return {
    runner,
    environment: env,
    homeDirectory: fixture.root,
    templatePath: TEMPLATE,
    runtime: runtime ?? fakeRuntime(),
    logbook: logbookFor(runner),
  };
}

function herdrCalls(runner: FakeRunner, group: string, action: string): number {
  return runner.calls.filter((call) => call.command === "herdr" && call.args[0] === group && call.args[1] === action).length;
}

function agentStartCall(runner: FakeRunner) {
  return runner.calls.find((call) => call.command === "herdr" && call.args[0] === "agent" && call.args[1] === "start");
}

function agentStartName(runner: FakeRunner): string | undefined {
  return agentStartCall(runner)?.args[2];
}

function assertWorktreePrompt(fixture: Fixture, prompt: string): void {
  assert.ok(prompt.includes(`in the worktree at \`${resolve(fixture.worktree)}\``));
  assert.equal(prompt.includes(resolve(fixture.repository)), false);
  assert.equal(prompt.split("Change files only inside this worktree.").length - 1, 1);
  const installInstruction = "Before running checks, install the worktree's dependencies as the target repository's instructions describe, for example `npm ci` or `mvn install`. If the instructions name no method, say so in your report.";
  assert.equal(prompt.split(installInstruction).length - 1, 1);
}

function assertPlanDeviationPrompt(prompt: string): void {
  assert.ok(prompt.includes("This delegation approves implementing the change, editing files in the worktree, running the listed checks, and committing locally. Do not ask for routine confirmation."));
  assert.ok(prompt.includes("plan deviation"));
  assert.ok(prompt.includes("specification's requirements and scope stay the same"));
  assert.ok(prompt.includes("add no dependency"));
  assert.ok(prompt.includes("rule or configuration that others rely on"));
  assert.ok(prompt.includes("compiler, lint, or CI settings"));
  assert.ok(prompt.includes("does not fit the repository"));
  assert.ok(prompt.includes("breaks one of these limits"));
  assert.ok(prompt.includes("precondition about the base or other changes"));
  assert.ok(prompt.includes("change this one depends on is not merged"));
  assert.ok(prompt.includes("check fails on the base before any change"));
  assert.ok(prompt.includes('Other "stop and ask" lines in the task list follow the plan deviation rule.'));
  assert.ok(prompt.includes("Deviations from the plan"));
  assert.ok(prompt.includes('or says "None"'));
  assert.doesNotMatch(prompt, /ask the owner/);
}

function assertClaudeReviewPrompt(prompt: string): void {
  assert.match(prompt, /After the last task/);
  assert.ok(prompt.includes("`/code-review` at effort `medium`"));
  assert.match(prompt, /sub-agent/);
  assert.match(prompt, /missing or partial requirements/);
  assert.match(prompt, /behavior that was not asked for/);
  assert.match(prompt, /implemented but wrong/);
  assert.match(prompt, /plan deviations you did not report/);
  assert.ok(prompt.includes("If `/code-review` or sub-agents are not available, stop and ask the change owner"));
  assert.match(prompt, /plan deviation limits/);
  assert.match(prompt, /commit the fixes as their own commits/);
  assert.match(prompt, /wait for the change owner's decision/);
  assert.match(prompt, /"Code review" section/);
  assert.ok(prompt.includes("If all tasks are committed and the code review has not run, run it now."));
  assert.equal(prompt.includes("Code review is not automated yet."), false);
  assert.equal(prompt.includes(BRIDGE_ROOT), false);
}

function assertPiWarningPrompt(prompt: string): void {
  assert.ok(prompt.includes("Code review is not automated yet."));
  assert.equal(prompt.includes("/code-review"), false);
}

function assertRecordedDocumentCommands(prompt: string, logbookPath: string, changeId: string): void {
  for (const document of ["spec", "plan", "tasks"]) {
    assert.ok(prompt.includes(`npm --prefix "${logbookPath}" run -s logbook -- show ${changeId} --document ${document} --json`), `${document} command missing`);
  }
  assert.match(prompt, /Check each result's `frontmatter\.status`\. Stop and ask the change owner if any status is not `approved`\./);
  assert.ok(prompt.includes("Never change these documents."));
  assert.equal(prompt.includes(join(logbookPath, "changes")), false);
  assert.doesNotMatch(prompt, /\{\{[^}]+\}\}/);
}

async function captureStdout(run: () => Promise<number>): Promise<{ code: number; output: string }> {
  let output = "";
  const originalWrite = process.stdout.write;
  process.stdout.write = ((chunk: string | Uint8Array) => {
    output += String(chunk);
    return true;
  }) as typeof process.stdout.write;
  try {
    const code = await run();
    return { code, output };
  } finally {
    process.stdout.write = originalWrite;
  }
}

async function withFixture(run: (fixture: Fixture) => Promise<void>): Promise<void> {
  const fixture = await makeFixture();
  try {
    await run(fixture);
  } finally {
    await rm(fixture.root, { recursive: true, force: true });
  }
}

function seedExisting(runner: FakeRunner, status: string): void {
  runner.worktrees = [{
    branch: "feat/NBR-0006-sample",
    path: runner.worktreePath,
    open_workspace_id: "workspace-old",
  }];
  if (status !== "missing") {
    runner.panes = [{
      pane_id: "pane-old",
      workspace_id: "workspace-old",
      cwd: runner.worktreePath,
      foreground_cwd: runner.worktreePath,
      agent: "pi",
      agent_status: status,
    }];
    runner.setPaneStatus("pane-old", status);
  }
}

test("discovers modules from NAUTILUS_HOME and accepts per-module overrides", async () => {
  await withFixture(async (fixture) => {
    const defaultLogbook = join(fixture.home, "nautilus-logbook");
    const defaultCharts = join(fixture.home, "nautilus-charts");
    const defaultLibrary = join(fixture.home, "nautilus-library");
    await Promise.all([defaultLogbook, defaultCharts, defaultLibrary].map((path) => mkdir(path)));
    const discovered = discoverModules({ NAUTILUS_HOME: fixture.home }, fixture.root);
    assert.equal(discovered.home, resolve(fixture.home));
    assert.equal(discovered.logbook.available, true);
    assert.equal(discovered.charts.available, true);
    assert.equal(discovered.library.available, true);

    const overrides = {
      NAUTILUS_LOGBOOK: join(fixture.root, "custom-logbook"),
      NAUTILUS_CHARTS: join(fixture.root, "custom-charts"),
      NAUTILUS_LIBRARY: join(fixture.root, "custom-library"),
    };
    await Promise.all(Object.values(overrides).map((path) => mkdir(path)));
    const overridden = discoverModules({ NAUTILUS_HOME: fixture.home, ...overrides }, fixture.root);
    assert.equal(overridden.logbook.path, resolve(overrides.NAUTILUS_LOGBOOK));
    assert.equal(overridden.logbook.overridden, true);
    assert.equal(overridden.charts.path, resolve(overrides.NAUTILUS_CHARTS));
    assert.equal(overridden.library.path, resolve(overrides.NAUTILUS_LIBRARY));
  });
});

test("uses ~/work/nautilus as the default module home", async () => {
  const found = discoverModules({}, "/tmp/bridge-home");
  assert.equal(found.home, "/tmp/bridge-home/work/nautilus");
  assert.equal(found.logbook.path, "/tmp/bridge-home/work/nautilus/nautilus-logbook");
  assert.equal(found.logbook.available, false);
});

test("stops with a clear error when the required Logbook is missing", async () => {
  await withFixture(async (fixture) => {
    const runner = new FakeRunner(fixture);
    const env = environment(fixture);
    env.NAUTILUS_LOGBOOK = join(fixture.root, "missing-logbook");
    const result = await delegate(options(), dependencies(fixture, runner, env));
    assert.equal(result.ok, false);
    assert.match(result.message, /Logbook is required but was not found/);
    assert.equal(runner.calls.length, 0);
  });
});

test("checks approval for spec, plan, and tasks before continuing", async () => {
  await withFixture(async (fixture) => {
    for (const name of ["spec", "plan", "tasks"] as const) {
      const runner = new FakeRunner(fixture);
      runner.change.documents[name].status = "draft";
      const result = await delegate(options(), dependencies(fixture, runner));
      assert.equal(result.ok, false);
      assert.match(result.message, new RegExp(`${name}\\.md must be approved`));
      assert.equal(runner.calls.some((call) => call.command === "git"), false);
    }
  });
});

test("stops a blocked delegation before reading the spec, recording, or calling Herdr", async () => {
  await withFixture(async (fixture) => {
    const runner = new FakeRunner(fixture);
    runner.change.prerequisites = [
      { id: "NLO-0011", status: "approved" },
      { id: "NCH-0009", status: "abandoned" },
      { id: "NBR-0099", status: null },
    ];
    runner.origin = "https://github.com/example/demo.git";

    const { code, output } = await captureStdout(() => main([
      "delegate", "NBR-0006", "--branch", "feat/NBR-0006-sample", "--base", "main",
    ], runner, environment(fixture), logbookFor(runner)));

    assert.equal(code, 1);
    assert.ok(output.startsWith(`${BLOCKED_MESSAGE}\n`), output);
    assert.deepEqual(logbookFor(runner).calls.map(({ operation }) => operation), ["show"]);
    assert.equal(logbookFor(runner).calls.some((call) => call.operation === "record"), false);
    assert.equal(runner.calls.some((call) => call.command === "herdr"), false);
  });
});

test("returns blocked_by in JSON and refuses a blocked resume before Logbook writes or Herdr", async () => {
  await withFixture(async (fixture) => {
    const runner = new FakeRunner(fixture);
    runner.change.prerequisites = [
      { id: "NLO-0011", status: "approved" },
      { id: "NCH-0009", status: "abandoned" },
      { id: "NBR-0099", status: null },
    ];
    seedExisting(runner, "idle");

    const { code, output } = await captureStdout(() => main([
      "delegate", "NBR-0006", "--branch", "feat/NBR-0006-sample", "--base", "main", "--resume", "--json",
    ], runner, environment(fixture), logbookFor(runner)));

    assert.equal(code, 1);
    const report = JSON.parse(output) as { ok: boolean; message: string; blocked_by: unknown[] };
    assert.equal(report.ok, false);
    assert.equal(report.message, BLOCKED_MESSAGE);
    assert.deepEqual(report.blocked_by, BLOCKED_BY);
    assert.equal(logbookFor(runner).calls.some((call) => call.operation === "record"), false);
    assert.equal(runner.calls.some((call) => call.command === "herdr"), false);
  });
});

test("delegates when prerequisites are all done or the field is missing", async () => {
  for (const prerequisites of [[{ id: "NLO-0011", status: "done" }], undefined]) {
    await withFixture(async (fixture) => {
      const runner = new FakeRunner(fixture);
      if (prerequisites === undefined) delete runner.change.prerequisites;
      else runner.change.prerequisites = prerequisites;

      const result = await delegate(options(), dependencies(fixture, runner));

      assert.equal(result.ok, true, result.message);
      assert.equal(herdrCalls(runner, "worktree", "create"), 1);
    });
  }
});

test("uses the change ID and Logbook repository for lookups and the Herdr name", async () => {
  await withFixture(async (fixture) => {
    const runner = new FakeRunner(fixture);
    runner.newPane = "shell";
    const result = await delegate(options({ timeoutMs: 120_000 }), dependencies(fixture, runner));
    assert.equal(result.ok, true, result.message);

    assert.deepEqual(logbookFor(runner).calls.map(({ operation }) => operation), ["show", "document", "claim"]);
    const chartsShow = runner.calls.find((call) => call.command === "npm" && call.args.includes("charts"));
    assert.deepEqual(chartsShow?.args, [
      "--prefix", fixture.charts, "run", "-s", "charts", "--", "show", "demo", "--json",
    ]);
    assert.equal(agentStartName(runner), "nbr-0006");
  });
});

test("stops when the Logbook record has no repository", async () => {
  await withFixture(async (fixture) => {
    const runner = new FakeRunner(fixture);
    const logbook = logbookFor(runner);
    logbook.failures.show = "Logbook show returned no repository";
    const result = await delegate(options(), dependencies(fixture, runner));
    assert.equal(result.ok, false);
    assert.equal(result.message, "Logbook show returned no repository");
    assert.equal(runner.calls.some((call) => call.command === "npm" && call.args.includes("charts")), false);
    assert.equal(runner.calls.some((call) => call.command === "herdr"), false);
  });
});

test("recorded delegation ignores Logbook paths and claims before Herdr", async () => {
  await withFixture(async (fixture) => {
    const runner = new FakeRunner(fixture);
    runner.origin = "https://github.com/example/demo.git";
    const logbook = logbookFor(runner);
    assertClaimBeforeHerdr(logbook, runner);
    const result = await delegate(options(), dependencies(fixture, runner));
    assert.equal(result.ok, true, result.message);
    const claim = logbook.calls.find((call) => call.operation === "claim");
    assert.deepEqual(claim?.claim, { machine: "laptop-1", remote: runner.origin, branch: "feat/NBR-0006-sample" });
    assert.equal(logbook.calls.some((call) => call.operation === "record"), false);
    assert.equal(runner.calls.some((call) => call.command === "git" && call.args[0] === "-C" && call.args[1] === join(fixture.logbook, "changes")), false);
  });
});

test("requires --repo-path when Charts is missing", async () => {
  await withFixture(async (fixture) => {
    const runner = new FakeRunner(fixture);
    const env = environment(fixture);
    env.NAUTILUS_CHARTS = join(fixture.root, "missing-charts");
    const result = await delegate(options(), dependencies(fixture, runner, env));
    assert.equal(result.ok, false);
    assert.match(result.message, /Charts was not found/);
    assert.match(result.message, /--repo-path/);
    assert.equal(runner.calls.some((call) => call.command === "herdr"), false);
  });
});

test("uses --repo-path when Charts is missing", async () => {
  await withFixture(async (fixture) => {
    const runner = new FakeRunner(fixture);
    const env = environment(fixture);
    env.NAUTILUS_CHARTS = join(fixture.root, "missing-charts");
    const result = await delegate(options({ repoPath: fixture.repository }), dependencies(fixture, runner, env));
    assert.equal(result.ok, true, result.message);
    assert.equal(runner.calls.some((call) => call.command === "npm" && call.args.includes("charts")), false);
  });
});

test("uses --repo-path when Charts has no usable local path", async () => {
  await withFixture(async (fixture) => {
    const runner = new FakeRunner(fixture);
    runner.chartStatus = "not configured";
    const result = await delegate(options({ repoPath: fixture.repository }), dependencies(fixture, runner));
    assert.equal(result.ok, true, result.message);
  });
});

test("stops when an explicit repository path is not a folder", async () => {
  await withFixture(async (fixture) => {
    const runner = new FakeRunner(fixture);
    runner.chartStatus = "not configured";
    const result = await delegate(options({ repoPath: join(fixture.root, "not-a-folder") }), dependencies(fixture, runner));
    assert.equal(result.ok, false);
    assert.match(result.message, /Repository path is not a folder/);
  });
});

test("stops when --repo-path is not a Git worktree", async () => {
  await withFixture(async (fixture) => {
    const runner = new FakeRunner(fixture);
    runner.chartStatus = "not configured";
    runner.gitRootError = true;
    const result = await delegate(options({ repoPath: fixture.repository }), dependencies(fixture, runner));
    assert.equal(result.ok, false);
    assert.match(result.message, /not a Git worktree/);
  });
});

test("stops when Charts and --repo-path cannot provide a repository", async () => {
  await withFixture(async (fixture) => {
    const runner = new FakeRunner(fixture);
    runner.chartStatus = "not configured";
    const result = await delegate(options(), dependencies(fixture, runner));
    assert.equal(result.ok, false);
    assert.match(result.message, /Pass --repo-path/);
  });
});

test("stops before delegation when not inside Herdr", async () => {
  await withFixture(async (fixture) => {
    const runner = new FakeRunner(fixture);
    const env = environment(fixture);
    delete env.HERDR_ENV;
    const result = await delegate(options(), dependencies(fixture, runner, env));
    assert.equal(result.ok, false);
    assert.match(result.message, /HERDR_ENV=1/);
    assert.equal(runner.calls.length, 0);
  });
});

test("stops when worktree listing fails", async () => {
  await withFixture(async (fixture) => {
    const runner = new FakeRunner(fixture);
    runner.worktreeListError = true;
    const result = await delegate(options(), dependencies(fixture, runner));
    assert.equal(result.ok, false);
    assert.match(result.message, /herdr worktree list failed/);
  });
});

test("stops when multiple worktrees use the requested branch", async () => {
  await withFixture(async (fixture) => {
    const runner = new FakeRunner(fixture);
    runner.worktrees = [
      { branch: "feat/NBR-0006-sample", path: fixture.worktree },
      { branch: "feat/NBR-0006-sample", path: join(fixture.root, "other-worktree") },
    ];
    const result = await delegate(options(), dependencies(fixture, runner));
    assert.equal(result.ok, false);
    assert.match(result.message, /More than one Herdr worktree/);
  });
});

test("stops on unknown prompt placeholders before creating or opening a worktree", async () => {
  await withFixture(async (fixture) => {
    const runner = new FakeRunner(fixture);
    const templatePath = join(fixture.root, "broken-template.md");
    const template = readFileSync(TEMPLATE, "utf8").replace("{{worktree_path}}", "{{unknown}}");
    await writeFile(templatePath, template);
    const result = await delegate(options(), {
      ...dependencies(fixture, runner),
      templatePath,
    });

    assert.equal(result.ok, false);
    assert.match(result.message, /unknown value/);
    assert.equal(herdrCalls(runner, "worktree", "create"), 0);
    assert.equal(herdrCalls(runner, "worktree", "open"), 0);
    assert.equal(herdrCalls(runner, "agent", "start"), 0);
    assert.equal(herdrCalls(runner, "pane", "send-text"), 0);
    assert.equal(herdrCalls(runner, "pane", "run"), 0);
  });
});

test("stops on a template without a Claude review section before any Herdr call", async () => {
  await withFixture(async (fixture) => {
    const runner = new FakeRunner(fixture);
    const templatePath = join(fixture.root, "broken-template.md");
    const template = readFileSync(TEMPLATE, "utf8").replace("# Review: claude", "# Review: other");
    await writeFile(templatePath, template);
    const result = await delegate(options(), {
      ...dependencies(fixture, runner),
      templatePath,
    });

    assert.equal(result.ok, false);
    assert.match(result.message, /prompt template is missing '# Review: claude'/);
    assert.equal(runner.calls.filter((call) => call.command === "herdr").length, 0);
  });
});

test("stops on a template without either commit section before any Herdr call", async () => {
  for (const heading of ["# Commits\n", "# Commits: unrecorded\n"]) {
    await withFixture(async (fixture) => {
      const runner = new FakeRunner(fixture);
      const templatePath = join(fixture.root, "broken-template.md");
      const template = readFileSync(TEMPLATE, "utf8").replace(heading, "# Other\n");
      await writeFile(templatePath, template);
      const result = await delegate(options(), { ...dependencies(fixture, runner), templatePath });

      assert.equal(result.ok, false);
      assert.ok(result.message.includes(`prompt template is missing '${heading.trim()}'`), result.message);
      assert.equal(runner.calls.filter((call) => call.command === "herdr").length, 0);
    });
  }
});

test("stops without sending to a working or blocked agent, even with --resume", async () => {
  await withFixture(async (fixture) => {
    for (const status of ["working", "blocked"]) {
      const runner = new FakeRunner(fixture);
      seedExisting(runner, status);
      const result = await delegate(options({ resume: true }), dependencies(fixture, runner));
      assert.equal(result.ok, false);
      assert.match(result.message, new RegExp(`status '${status}'`));
      assert.equal(runner.promptLines.length, 0);
    }
  });
});

test("stops if Herdr cannot list panes for an existing worktree", async () => {
  await withFixture(async (fixture) => {
    const runner = new FakeRunner(fixture);
    seedExisting(runner, "idle");
    runner.paneListError = true;
    const result = await delegate(options({ resume: true }), dependencies(fixture, runner));
    assert.equal(result.ok, false);
    assert.match(result.message, /could not list Herdr panes/);
    assert.equal(runner.promptLines.length, 0);
    assert.equal(runner.calls.some((call) => call.command === "herdr" && call.args[1] === "open"), false);
  });
});

test("stops if Herdr cannot read an existing pane status", async () => {
  await withFixture(async (fixture) => {
    const runner = new FakeRunner(fixture);
    seedExisting(runner, "unknown");
    runner.paneGetError = true;
    const result = await delegate(options({ resume: true }), dependencies(fixture, runner));
    assert.equal(result.ok, false);
    assert.match(result.message, /could not read the Herdr pane status/);
    assert.equal(runner.promptLines.length, 0);
    assert.equal(runner.calls.some((call) => call.command === "herdr" && call.args[1] === "open"), false);
  });
});

test("requires --resume for idle, done, missing, and unknown worktrees", async () => {
  await withFixture(async (fixture) => {
    for (const status of ["idle", "done", "missing", "unknown"]) {
      const runner = new FakeRunner(fixture);
      seedExisting(runner, status);
      const result = await delegate(options(), dependencies(fixture, runner));
      assert.equal(result.ok, false);
      assert.match(result.message, /Ask the owner before using --resume/);
      assert.equal(runner.promptLines.length, 0);
    }
  });
});

test("resumes an idle worktree after --resume and sends one prompt", async () => {
  await withFixture(async (fixture) => {
    const runner = new FakeRunner(fixture);
    seedExisting(runner, "idle");
    const result = await delegate(options({ resume: true }), dependencies(fixture, runner));
    assert.equal(result.ok, true, result.message);
    assert.equal(result.outcome, "resumed");
    assert.equal(result.agent_status, "working");
    assert.equal(runner.promptLines.length, 1);
    assert.match(runner.promptLines[0], /^Continue `tasks\.md`, and check `git log` for the tasks already started\. The `Task:` trailers name them when the commits have them; check that the last task named is finished before you move on\./);
    assert.match(runner.promptLines[0], /Continue the approved change/);
    assertWorktreePrompt(fixture, runner.promptLines[0]);
    assertPlanDeviationPrompt(runner.promptLines[0]);
    assertPiWarningPrompt(runner.promptLines[0]);
    assert.ok(runner.promptLines[0].includes(`npm --prefix "${fixture.logbook}" run -s logbook -- show NBR-0006 --document spec --json`));
    assert.equal(runner.promptLines[0].includes(join(fixture.logbook, "changes")), false);
  });
});

test("reopens a worktree with no pane only when --resume is set", async () => {
  await withFixture(async (fixture) => {
    const runner = new FakeRunner(fixture);
    seedExisting(runner, "missing");
    const result = await delegate(options({ resume: true }), dependencies(fixture, runner));
    assert.equal(result.ok, true, result.message);
    assert.equal(result.outcome, "resumed");
    assert.ok(runner.calls.some((call) => call.command === "herdr" && call.args[0] === "worktree" && call.args[1] === "open"));
    assert.equal(runner.promptLines.length, 1);
    assertWorktreePrompt(fixture, runner.promptLines[0]);
  });
});

test("stops a resume when --harness-type names a different agent than the pane's", async () => {
  await withFixture(async (fixture) => {
    const runner = new FakeRunner(fixture);
    seedExisting(runner, "idle");
    const result = await delegate(options({ resume: true, harnessType: "claude", harnessTypeGiven: true }), dependencies(fixture, runner));
    assert.equal(result.ok, false);
    assert.match(result.message, /The worktree's agent is 'pi'/);
    assert.equal(result.agent, "pi");
    assert.equal(runner.promptLines.length, 0);
    assert.equal(herdrCalls(runner, "pane", "send-text"), 0);
  });
});

test("resumes the pane's agent without --harness-type or with the same --harness-type", async () => {
  await withFixture(async (fixture) => {
    for (const overrides of [{}, { harnessType: "pi" as const, harnessTypeGiven: true }]) {
      const runner = new FakeRunner(fixture);
      seedExisting(runner, "idle");
      const result = await delegate(options({ resume: true, ...overrides }), dependencies(fixture, runner));
      assert.equal(result.ok, true, result.message);
      assert.equal(result.outcome, "resumed");
      assert.equal(result.agent, "pi");
      assert.equal(runner.promptLines.length, 1);
      assert.match(runner.promptLines[0], /^Continue `tasks\.md`/);
    }
  });
});

test("reports the pane's agent when resuming without --harness-type", async () => {
  await withFixture(async (fixture) => {
    const runner = new FakeRunner(fixture);
    seedExisting(runner, "idle");
    runner.panes[0].agent = "claude";
    const result = await delegate(options({ resume: true }), dependencies(fixture, runner));
    assert.equal(result.ok, true, result.message);
    assert.equal(result.agent, "claude");
  });
});

test("prepares the worktree's own agent when resuming a missing pane", async () => {
  await withFixture(async (fixture) => {
    const runner = new FakeRunner(fixture);
    seedExisting(runner, "idle");
    runner.panes[0].agent = "claude";
    runner.setPaneStatus("pane-old", "missing");
    runner.newPane = "picker";
    const result = await delegate(options({ resume: true }), dependencies(fixture, runner));
    assert.equal(result.ok, true, result.message);
    assert.equal(result.agent, "claude");
    assert.deepEqual(runner.sentKeys, ["c"]);
  });
});

test("resumes an agent that Herdr names only in its session", async () => {
  await withFixture(async (fixture) => {
    const runner = new FakeRunner(fixture);
    seedExisting(runner, "idle");
    delete runner.panes[0].agent;
    runner.panes[0].agent_session = { agent: "pi" };
    const result = await delegate(options({ resume: true }), dependencies(fixture, runner));
    assert.equal(result.ok, true, result.message);
    assert.equal(result.agent, "pi");
    assert.equal(runner.promptLines.length, 1);
    assert.equal(herdrCalls(runner, "pane", "read"), 0);
  });
});

test("stops a resume when the worktree's agent is unknown and --harness-type is not given", async () => {
  await withFixture(async (fixture) => {
    for (const seed of [
      (pane: Record<string, unknown>) => { delete pane.agent; pane.agent_session = {}; },
      (pane: Record<string, unknown>) => { pane.agent = "other"; },
    ]) {
      const runner = new FakeRunner(fixture);
      seedExisting(runner, "idle");
      seed(runner.panes[0]);
      const result = await delegate(options({ resume: true }), dependencies(fixture, runner));
      assert.equal(result.ok, false);
      assert.match(result.message, /The worktree's agent is unknown\. Resume it with --harness-type <pi\|claude>\. No prompt was sent\./);
      assert.equal(herdrCalls(runner, "pane", "run"), 0);
    }
  });
});

test("resumes a worktree with an unnamed agent as the --harness-type given", async () => {
  await withFixture(async (fixture) => {
    const runner = new FakeRunner(fixture);
    seedExisting(runner, "idle");
    delete runner.panes[0].agent;
    runner.panes[0].agent_session = {};
    runner.foregroundProcesses = [{ argv0: "claude", name: "claude" }];
    const result = await delegate(options({ resume: true, harnessType: "claude", harnessTypeGiven: true }), dependencies(fixture, runner));
    assert.equal(result.ok, true, result.message);
    assert.equal(result.agent, "claude");
    assertClaudeReviewPrompt(runner.promptLines[0]);
  });
});

test("names the worktree's agent when a resume stops", async () => {
  await withFixture(async (fixture) => {
    const runner = new FakeRunner(fixture);
    seedExisting(runner, "blocked");
    runner.panes[0].agent = "claude";
    const result = await delegate(options({ resume: true }), dependencies(fixture, runner));
    assert.equal(result.ok, false);
    assert.equal(result.agent, "claude");
  });
});

test("answers the harness picker in a reopened worktree", async () => {
  await withFixture(async (fixture) => {
    const runner = new FakeRunner(fixture);
    seedExisting(runner, "missing");
    runner.newPane = "picker";
    const result = await delegate(options({ resume: true, harnessType: "claude", harnessTypeGiven: true }), dependencies(fixture, runner));
    assert.equal(result.ok, true, result.message);
    assert.equal(result.outcome, "resumed");
    assert.equal(result.agent, "claude");
    assert.equal(herdrCalls(runner, "worktree", "open"), 1);
    assert.deepEqual(runner.sentKeys, ["c"]);
    assert.equal(runner.promptLines.length, 1);
  });
});

test("allows resume for unknown agent status only after --resume", async () => {
  await withFixture(async (fixture) => {
    const runner = new FakeRunner(fixture);
    seedExisting(runner, "unknown");
    const result = await delegate(options({ resume: true }), dependencies(fixture, runner));
    assert.equal(result.ok, true, result.message);
    assert.equal(runner.promptLines.length, 1);
  });
});

test("uses a delegation prompt when --resume is set but no worktree exists", async () => {
  await withFixture(async (fixture) => {
    const runner = new FakeRunner(fixture);
    const result = await delegate(options({ resume: true }), dependencies(fixture, runner));
    assert.equal(result.ok, true, result.message);
    assert.equal(result.outcome, "delegated");
    assert.match(runner.promptLines[0], /^Implement the approved change/);
  });
});

test("waits for a new idle agent before sending one delegation prompt", async () => {
  await withFixture(async (fixture) => {
    const runner = new FakeRunner(fixture);
    const result = await delegate(options(), dependencies(fixture, runner));
    assert.equal(result.ok, true, result.message);
    assert.equal(result.outcome, "delegated");
    assert.equal(result.workspace, "workspace-new");
    assert.equal(result.worktree, fixture.worktree);
    assertWorktreePrompt(fixture, runner.promptLines[0]);
    assertPlanDeviationPrompt(runner.promptLines[0]);
    assert.equal(result.branch, "feat/NBR-0006-sample");
    assert.equal(result.base, "main");
    assert.equal(runner.promptLines.length, 1);
    assert.match(runner.promptLines[0], /Implement the approved change/);
    assert.match(runner.promptLines[0], /Use branch `feat\/NBR-0006-sample` with base `main`/);
    assertRecordedDocumentCommands(runner.promptLines[0], fixture.logbook, "NBR-0006");
    assertPiWarningPrompt(runner.promptLines[0]);
  });
});

test("stops if a new agent is working or blocked before the prompt is sent", async () => {
  await withFixture(async (fixture) => {
    for (const status of ["working", "blocked"]) {
      const runner = new FakeRunner(fixture);
      const originalRun = runner.run.bind(runner);
      runner.run = (command, args) => {
        const result = originalRun(command, args);
        if (command === "herdr" && args[0] === "worktree" && args[1] === "create") {
          runner.setPaneStatus("pane-new", status);
        }
        return result;
      };
      const result = await delegate(options(), dependencies(fixture, runner));
      assert.equal(result.ok, false);
      assert.match(result.message, new RegExp(`became '${status}'`));
      assert.equal(runner.promptLines.length, 0);
    }
  });
});

test("stops after the configured wait timeout and does not send a prompt", async () => {
  await withFixture(async (fixture) => {
    const runner = new FakeRunner(fixture);
    runner.run = function (command, args) {
      if (command === "herdr" && args[0] === "worktree" && args[1] === "create") {
        const result = FakeRunner.prototype.run.call(this, command, args);
        this.setPaneStatus("pane-new", "unknown");
        return result;
      }
      if (command === "herdr" && args[0] === "pane" && args[1] === "get") {
        this.setPaneStatus(args[2], "unknown");
      }
      return FakeRunner.prototype.run.call(this, command, args);
    };
    let time = 0;
    const runtime: Runtime = {
      now: () => time,
      sleep: async (milliseconds) => { time += milliseconds; },
    };
    const result = await delegate(options({ timeoutMs: 2_000 }), dependencies(fixture, runner, environment(fixture), runtime));
    assert.equal(result.ok, false);
    assert.match(result.message, /No ready agent appeared within 2 seconds/);
    assert.equal(result.workspace, "workspace-new");
    assert.equal(result.worktree, fixture.worktree);
    assert.equal(result.agent_status, "unknown");
    assert.equal(runner.promptLines.length, 0);
  });
});

test("answers the harness picker with the requested agent's key", async () => {
  await withFixture(async (fixture) => {
    const runner = new FakeRunner(fixture);
    runner.newPane = "picker";
    const result = await delegate(options({ harnessType: "claude", harnessTypeGiven: true }), dependencies(fixture, runner));
    assert.equal(result.ok, true, result.message);
    assert.equal(result.agent, "claude");
    assert.deepEqual(runner.sentKeys, ["c"]);
    assert.equal(runner.promptLines.length, 1);
    assert.equal(herdrCalls(runner, "agent", "start"), 0);
  });
});

test("accepts an agent the layout started when it is the requested agent", async () => {
  await withFixture(async (fixture) => {
    for (const overrides of [{}, { harnessType: "pi" as const, harnessTypeGiven: true }]) {
      const runner = new FakeRunner(fixture);
      const result = await delegate(options(overrides), dependencies(fixture, runner));
      assert.equal(result.ok, true, result.message);
      assert.equal(result.agent, "pi");
      assert.equal(runner.promptLines.length, 1);
      assert.equal(runner.sentKeys.length, 0);
    }
  });
});

test("stops when the layout started a different agent", async () => {
  await withFixture(async (fixture) => {
    const runner = new FakeRunner(fixture);
    const result = await delegate(options({ harnessType: "claude", harnessTypeGiven: true }), dependencies(fixture, runner));
    assert.equal(result.ok, false);
    assert.match(result.message, /started 'pi' instead of 'claude'/);
    assert.match(result.message, /docs\/herdr-setup\.md/);
    assert.equal(runner.sentKeys.length, 0);
    assert.equal(runner.promptLines.length, 0);
    assert.equal(herdrCalls(runner, "pane", "send-text"), 0);
    assert.equal(herdrCalls(runner, "pane", "run"), 0);
  });
});

test("starts the requested agent in a plain shell after the grace period", async () => {
  await withFixture(async (fixture) => {
    for (const [overrides, kind] of [[{}, "pi"], [{ harnessType: "claude" as const, harnessTypeGiven: true }, "claude"]] as const) {
      const runner = new FakeRunner(fixture);
      runner.newPane = "shell";
      const runtime = fakeRuntime();
      const result = await delegate(options({ ...overrides, timeoutMs: 120_000 }), dependencies(fixture, runner, environment(fixture), runtime));
      assert.equal(result.ok, true, result.message);
      assert.equal(result.agent, kind);
      assert.deepEqual(runner.startedKinds, [kind]);
      assert.ok(runtime.now() >= 10_000, "started before the grace period ended");
      const start = agentStartCall(runner);
      assert.deepEqual(start?.args, ["agent", "start", "nbr-0006", "--kind", kind, "--pane", "pane-new"]);
      assert.equal(runner.promptLines.length, 1);
    }
  });
});

test("stops when the agent cannot be started, naming the setup guide when blocked", async () => {
  await withFixture(async (fixture) => {
    const runner = new FakeRunner(fixture);
    runner.newPane = "shell";
    runner.agentStartError = "agent implementation is blocked during startup and is not ready for prompts";
    const result = await delegate(options({ harnessType: "claude", harnessTypeGiven: true, timeoutMs: 120_000 }), dependencies(fixture, runner));
    assert.equal(result.ok, false);
    assert.match(result.message, /Could not start 'claude'/);
    assert.match(result.message, /docs\/herdr-setup\.md/);
    assert.equal(result.agent_status, "blocked");
    assert.equal(runner.promptLines.length, 0);
  });
});

test("does not start an agent when another program holds the pane", async () => {
  await withFixture(async (fixture) => {
    const runner = new FakeRunner(fixture);
    runner.newPane = "busy";
    const result = await delegate(options({ timeoutMs: 30_000 }), dependencies(fixture, runner));
    assert.equal(result.ok, false);
    assert.match(result.message, /No ready agent appeared within 30 seconds/);
    assert.equal(herdrCalls(runner, "agent", "start"), 0);
    assert.equal(runner.promptLines.length, 0);
  });
});

test("ignores an answered harness picker left in the pane's scrollback", async () => {
  await withFixture(async (fixture) => {
    const runner = new FakeRunner(fixture);
    runner.newPane = "shell";
    runner.paneOutput = `${PICKER_OUTPUT}\nran pi\n$ \n\n`;
    const result = await delegate(options({ timeoutMs: 120_000 }), dependencies(fixture, runner));
    assert.equal(result.ok, true, result.message);
    assert.equal(runner.sentKeys.length, 0);
    assert.deepEqual(runner.startedKinds, ["pi"]);
  });
});

test("continues after answering the picker when one status read fails", async () => {
  await withFixture(async (fixture) => {
    const runner = new FakeRunner(fixture);
    runner.newPane = "picker";
    runner.paneGetFailures = 1;
    const result = await delegate(options(), dependencies(fixture, runner));
    assert.equal(result.ok, true, result.message);
    assert.deepEqual(runner.sentKeys, ["p"]);
    assert.equal(runner.promptLines.length, 1);
  });
});

test("starts the agent in a plain shell when the timeout is shorter than the grace period", async () => {
  await withFixture(async (fixture) => {
    const runner = new FakeRunner(fixture);
    runner.newPane = "shell";
    const result = await delegate(options({ timeoutMs: 4_000 }), dependencies(fixture, runner));
    assert.equal(result.ok, true, result.message);
    assert.deepEqual(runner.startedKinds, ["pi"]);
  });
});

test("lists Pi by argv0 even when the shell and foreground process IDs match", async () => {
  await withFixture(async (fixture) => {
    const runner = new FakeRunner(fixture);
    runner.foregroundProcessGroupMatchesShell = true;
    runner.foregroundProcesses = [{ argv0: "pi", name: "node" }];
    assert.deepEqual(checkForegroundAgent(runner, "pane-test", "pi"), { inForeground: true });
  });
});

test("lists Claude by argv0 and name", async () => {
  await withFixture(async (fixture) => {
    const runner = new FakeRunner(fixture);
    runner.foregroundProcesses = [{ argv0: "claude", name: "claude" }];
    assert.deepEqual(checkForegroundAgent(runner, "pane-test", "claude"), { inForeground: true });
  });
});

test("does not list a shell as the expected foreground agent", async () => {
  await withFixture(async (fixture) => {
    const runner = new FakeRunner(fixture);
    runner.foregroundProcesses = [{ argv0: "/bin/zsh", name: "zsh" }];
    assert.equal(checkForegroundAgent(runner, "pane-test", "pi").inForeground, false);
  });
});

test("does not list an agent when pane process-info fails", async () => {
  await withFixture(async (fixture) => {
    const runner = new FakeRunner(fixture);
    runner.processInfoError = true;
    assert.equal(checkForegroundAgent(runner, "pane-test", "pi").inForeground, false);
  });
});

test("does not list an agent when foreground_processes is missing", () => {
  const runner: Runner = {
    run: () => ({ code: 0, stdout: JSON.stringify({ result: { process_info: {} } }), stderr: "" }),
  };
  assert.equal(checkForegroundAgent(runner, "pane-test", "pi").inForeground, false);
});

const lineLimitRefusal = (code = "pane_send_failed", message = "input contains a 1101-byte line but the terminal is in canonical mode with a 1024-byte limit; wait for the shell prompt and retry") => ({
  code: 1,
  stdout: "",
  stderr: JSON.stringify({ error: { code, message }, id: "cli:request" }),
});

test("recognises Herdr's recorded line-limit refusal", () => {
  assert.equal(isLineLimitRefusal(lineLimitRefusal()), true);
});

test("does not recognise pane_send_failed with another message", () => {
  assert.equal(isLineLimitRefusal(lineLimitRefusal("pane_send_failed", "pane is not ready")), false);
});

test("does not recognise another Herdr error code", () => {
  assert.equal(isLineLimitRefusal(lineLimitRefusal("pane_not_found")), false);
});

test("does not recognise unparsable Herdr error output", () => {
  assert.equal(isLineLimitRefusal({ code: 1, stdout: "", stderr: "not JSON" }), false);
});

test("retries line-limit refusals twice and sends once when Herdr accepts on the third attempt", async () => {
  await withFixture(async (fixture) => {
    const runner = new FakeRunner(fixture);
    runner.sendResults = [lineLimitRefusal(), lineLimitRefusal(), { code: 0, stdout: "", stderr: "" }];
    const runtime = fakeRuntime();
    const result = await delegate(options({ timeoutMs: 5_000 }), dependencies(fixture, runner, environment(fixture), runtime));
    assert.equal(result.ok, true, result.message);
    assert.equal(result.message, "Delegation prompt sent.");
    assert.equal(herdrCalls(runner, "pane", "run"), 3);
    assert.equal(runtime.now(), 2_000);
    assert.ok(runtime.now() <= 5_000);
  });
});

test("retries line-limit refusals on resume and reports a resume prompt", async () => {
  await withFixture(async (fixture) => {
    const runner = new FakeRunner(fixture);
    seedExisting(runner, "idle");
    runner.sendResults = [lineLimitRefusal(), lineLimitRefusal(), { code: 0, stdout: "", stderr: "" }];
    const runtime = fakeRuntime();
    const result = await delegate(options({ resume: true, timeoutMs: 5_000 }), dependencies(fixture, runner, environment(fixture), runtime));
    assert.equal(result.ok, true, result.message);
    assert.equal(result.message, "Resume prompt sent.");
    assert.equal(herdrCalls(runner, "pane", "run"), 3);
    assert.equal(runtime.now(), 2_000);
    assert.ok(runtime.now() <= 5_000);
  });
});

for (const [label, failure] of [
  ["pane_send_failed with another message", lineLimitRefusal("pane_send_failed", "pane is not ready")],
  ["another Herdr error code", lineLimitRefusal("pane_not_found")],
  ["unparsable Herdr error output", { code: 1, stdout: "", stderr: "not JSON" }],
] as const) {
  test(`does not retry ${label}`, async () => {
    await withFixture(async (fixture) => {
      const runner = new FakeRunner(fixture);
      runner.sendResults = [failure];
      const result = await delegate(options(), dependencies(fixture, runner));
      assert.equal(result.ok, false);
      assert.match(result.message, /failed send was not retried/);
      assert.ok(result.message.includes(failure.stderr || failure.stdout));
      assert.equal(herdrCalls(runner, "pane", "run"), 1);
    });
  });
}

test("stops after a line-limit refusal when the pane becomes blocked", async () => {
  await withFixture(async (fixture) => {
    const runner = new FakeRunner(fixture);
    runner.sendResults = [lineLimitRefusal()];
    const runtime = fakeRuntime();
    runner.onWorktreeCreate = () => runner.setPaneStatus("pane-new", "idle", "idle", "blocked");
    const result = await delegate(options({ timeoutMs: 5_000 }), dependencies(fixture, runner, environment(fixture), runtime));
    assert.equal(result.ok, false);
    assert.match(result.message, /No prompt was sent/);
    assert.match(result.message, /status 'blocked'/);
    assert.equal(result.agent_status, "blocked");
    assert.equal(herdrCalls(runner, "pane", "run"), 1);
    assert.equal(runtime.now(), 1_000);
  });
});

test("stops after a line-limit refusal when another agent takes the pane", async () => {
  await withFixture(async (fixture) => {
    const runner = new FakeRunner(fixture);
    runner.sendResults = [lineLimitRefusal()];
    runner.onWorktreeCreate = () => {
      runner.setPaneStatus("pane-new", "idle", "idle", "idle");
      runner.setPaneAgents("pane-new", "pi", "pi", "claude");
    };
    const result = await delegate(options({ timeoutMs: 5_000 }), dependencies(fixture, runner));
    assert.equal(result.ok, false);
    assert.match(result.message, /No prompt was sent/);
    assert.match(result.message, /did not show the same 'pi' agent/);
    assert.equal(herdrCalls(runner, "pane", "run"), 1);
  });
});

for (const resume of [false, true]) {
  for (const problem of ["agent absent", "process-info fails"] as const) {
    test(`${resume ? "resume" : "new delegation"} sends no prompt when the foreground check reports ${problem}`, async () => {
      await withFixture(async (fixture) => {
        const runner = new FakeRunner(fixture);
        if (resume) seedExisting(runner, "idle");
        if (problem === "agent absent") runner.foregroundProcesses = [{ argv0: "/bin/zsh", name: "zsh" }];
        else runner.processInfoError = true;
        const result = await delegate(options({ resume }), dependencies(fixture, runner));
        assert.equal(result.ok, false);
        assert.match(result.message, /No prompt was sent/);
        assert.equal(herdrCalls(runner, "pane", "run"), 0);
      });
    });
  }
}

test("sends to exec-started Pi when its process group matches the shell ID", async () => {
  await withFixture(async (fixture) => {
    const runner = new FakeRunner(fixture);
    runner.foregroundProcessGroupMatchesShell = true;
    runner.foregroundProcesses = [{ argv0: "pi", name: "node" }];
    const result = await delegate(options(), dependencies(fixture, runner));
    assert.equal(result.ok, true, result.message);
    assert.equal(herdrCalls(runner, "pane", "run"), 1);
  });
});

test("stops when line-limit refusals continue until the timeout", async () => {
  await withFixture(async (fixture) => {
    const runner = new FakeRunner(fixture);
    runner.sendResults = [lineLimitRefusal(), lineLimitRefusal()];
    const runtime = fakeRuntime();
    const result = await delegate(options({ timeoutMs: 2_000 }), dependencies(fixture, runner, environment(fixture), runtime));
    assert.equal(result.ok, false);
    assert.match(result.message, /No prompt was sent/);
    assert.match(result.message, /1024-byte line limit/);
    assert.match(result.message, /workspace 'workspace-new'/);
    assert.equal(result.workspace, "workspace-new");
    assert.equal(result.worktree, fixture.worktree);
    assert.equal(herdrCalls(runner, "pane", "run"), 2);
    assert.ok(runtime.now() <= 2_000);

    const { code, output } = await captureStdout(() => main(["delegate", "--help"], runner, environment(fixture)));
    assert.equal(code, 0);
    assert.doesNotMatch(output, /--retry/);
  });
});

test("does not retry a failed prompt send", async () => {
  await withFixture(async (fixture) => {
    const runner = new FakeRunner(fixture);
    runner.sendError = true;
    const result = await delegate(options(), dependencies(fixture, runner));
    assert.equal(result.ok, false);
    assert.match(result.message, /failed send was not retried/);
    assert.match(result.message, /send failed/);
    assert.equal(runner.calls.filter((call) => call.command === "herdr" && call.args[0] === "pane" && call.args[1] === "run").length, 1);
  });
});

test("returns a compact JSON report from --json", async () => {
  await withFixture(async (fixture) => {
    const runner = new FakeRunner(fixture);
    let output = "";
    const originalWrite = process.stdout.write;
    process.stdout.write = ((chunk: string | Uint8Array) => {
      output += String(chunk);
      return true;
    }) as typeof process.stdout.write;
    try {
      const code = await main([
        "delegate", "NBR-0006", "--branch", "feat/NBR-0006-sample", "--base", "main", "--json",
      ], runner, environment(fixture), logbookFor(runner));
      assert.equal(code, 0);
    } finally {
      process.stdout.write = originalWrite;
    }
    const report = JSON.parse(output) as {
      ok: boolean; outcome: string; worktree: string; agent: string; agent_status: string;
    };
    assert.equal(report.ok, true);
    assert.equal(report.outcome, "delegated");
    assert.equal(report.worktree, fixture.worktree);
    assert.equal(report.agent, "pi");
    assert.equal(report.agent_status, "working");
  });
});

test("names the implementation agent in the text report", async () => {
  await withFixture(async (fixture) => {
    const runner = new FakeRunner(fixture);
    const { code, output } = await captureStdout(() => main([
      "delegate", "NBR-0006", "--branch", "feat/NBR-0006-sample", "--base", "main",
    ], runner, environment(fixture), logbookFor(runner)));
    assert.equal(code, 0);
    assert.match(output, /^agent: pi$/m);
    assert.match(output, /^agent status: working$/m);
  });
});

test("rejects an unknown --harness-type before any command runs", async () => {
  const runner = new FakeRunner({ worktree: "", repository: "", logbook: "" } as Fixture);
  const { code, output } = await captureStdout(() => main([
    "delegate", "NBR-0006", "--branch", "feat/NBR-0006-sample", "--base", "main", "--harness-type", "codex", "--json",
  ], runner, { HERDR_ENV: "1" }));
  assert.equal(code, 2);
  const report = JSON.parse(output) as { ok: boolean; message: string };
  assert.equal(report.ok, false);
  assert.equal(report.message, "--harness-type must be one of: pi, claude");
  assert.equal(runner.calls.length, 0);
});

test("refuses --agent as an unknown option", async () => {
  const runner = new FakeRunner({ worktree: "", repository: "", logbook: "" } as Fixture);
  const { code, output } = await captureStdout(() => main([
    "delegate", "NBR-0006", "--branch", "feat/NBR-0006-sample", "--base", "main", "--agent", "claude", "--json",
  ], runner, { HERDR_ENV: "1" }));
  assert.equal(code, 2);
  assert.equal((JSON.parse(output) as { message: string }).message, "unknown option: --agent");
  assert.equal(runner.calls.length, 0);
});

test("--harness-type claude starts Claude through main, and Pi is the default", async () => {
  for (const [args, kind] of [[["--harness-type", "claude"], "claude"], [[], "pi"]] as const) {
    await withFixture(async (fixture) => {
      const runner = new FakeRunner(fixture);
      runner.newPane = "picker";
      const { code, output } = await captureStdout(() => main([
        "delegate", "NBR-0006", "--branch", "feat/NBR-0006-sample", "--base", "main", ...args, "--json",
      ], runner, environment(fixture), logbookFor(runner)));
      assert.equal(code, 0, output);
      assert.equal((JSON.parse(output) as { agent: string }).agent, kind);
      assert.deepEqual(runner.sentKeys, [kind === "claude" ? "c" : "p"]);
    });
  }
});

test("the Bridge offers the same agents as the picker script", async () => {
  const script = await readFile(PICKER, "utf8");
  const list = /^HARNESS_TYPES="([^"]*)"$/m.exec(script)?.[1];
  assert.ok(list, "start-agent.sh has no HARNESS_TYPES line");
  const picker = list.split(" ").map((entry) => {
    const [key, name] = entry.split(":");
    return { name, key };
  });
  assert.deepEqual(picker, HARNESS_TYPES.map(({ name, key }) => ({ name, key })));
  assert.equal(picker[0].name, "pi");
});

test("usage output describes the delegate options", async () => {
  let output = "";
  const originalWrite = process.stdout.write;
  process.stdout.write = ((chunk: string | Uint8Array) => {
    output += String(chunk);
    return true;
  }) as typeof process.stdout.write;
  try {
    const code = await main(["delegate", "--help"], new FakeRunner({ worktree: "", repository: "", logbook: "" } as Fixture));
    assert.equal(code, 0);
  } finally {
    process.stdout.write = originalWrite;
  }
  assert.match(output, /--branch <branch>/);
  assert.match(output, /--base <ref>/);
  assert.match(output, /--resume/);
  assert.match(output, /--repo-path <path>/);
  assert.match(output, /--harness-type <pi\|claude> +Harness that runs the implementation agent \(default: pi\)/);
  assert.doesNotMatch(output, /--agent/);
  assert.match(output, /--timeout <seconds>/);
  assert.match(output, /--json/);
});

async function parseFailure(args: string[]): Promise<{ code: number; message: string; calls: number }> {
  const runner = new FakeRunner({ worktree: "", repository: "", logbook: "" } as Fixture);
  const { code, output } = await captureStdout(() => main(["delegate", ...args, "--json"], runner, { HERDR_ENV: "1" }));
  const report = JSON.parse(output) as { message: string };
  return { code, message: report.message, calls: runner.calls.length };
}

test("rejects a four-digit slug for an unrecorded change", async () => {
  const result = await parseFailure(["demo/0001", "--unrecorded", "--branch", "b", "--base", "main"]);
  assert.equal(result.code, 2);
  assert.match(result.message, /<repository-id>\/<slug>/);
  assert.equal(result.calls, 0);
});

test("rejects an unrecorded change without a slug", async () => {
  const result = await parseFailure(["demo", "--unrecorded", "--branch", "b", "--base", "main"]);
  assert.equal(result.code, 2);
  assert.match(result.message, /<repository-id>\/<slug>/);
  assert.equal(result.calls, 0);
});

test("rejects old or malformed recorded change IDs before any command runs", async () => {
  for (const changeId of ["demo/0001", "nbr-0006", "NBR-6"]) {
    const result = await parseFailure([changeId, "--branch", "b", "--base", "main"]);
    assert.equal(result.code, 2);
    assert.match(result.message, /<KEY>-<NNNN>/);
    assert.equal(result.calls, 0);
  }
});

test("usage output describes --unrecorded and both change ID forms", async () => {
  const { code, output } = await captureStdout(() => main(["delegate", "--help"], new FakeRunner({ worktree: "", repository: "", logbook: "" } as Fixture)));
  assert.equal(code, 0);
  assert.match(output, /bridge delegate <change-id> --branch/);
  assert.match(output, /bridge delegate <repository-id>\/<slug> --unrecorded --branch/);
  assert.match(output, /--unrecorded +Read an unrecorded change/);
});

type UnrecordedDocuments = Partial<Record<"spec" | "plan" | "tasks", string>>;

function unrecordedFolder(fixture: Fixture, slug = "sample"): string {
  return join(fixture.root, "tmp", "nautilus-bridge", "demo", slug);
}

async function seedUnrecorded(fixture: Fixture, statuses: UnrecordedDocuments = {}, slug = "sample"): Promise<string> {
  const folder = unrecordedFolder(fixture, slug);
  await mkdir(folder, { recursive: true });
  const all = { spec: "approved", plan: "approved", tasks: "approved", ...statuses };
  for (const [name, status] of Object.entries(all)) {
    if (status === "missing") continue;
    await writeFile(join(folder, `${name}.md`), `---\nstatus: ${status}\n---\n\n# ${name}\n`);
  }
  return folder;
}

function unrecordedSetup(fixture: Fixture): { runner: FakeRunner; deps: Dependencies; logbook: InMemoryLogbook } {
  const runner = new FakeRunner(fixture);
  const env = environment(fixture);
  env.NAUTILUS_LOGBOOK = join(fixture.root, "missing-logbook");
  const logbook = logbookFor(runner);
  const deps = { ...dependencies(fixture, runner, env), temporaryDirectory: join(fixture.root, "tmp") };
  return { runner, deps, logbook };
}

function unrecordedOptions(overrides: Partial<DelegateOptions> = {}): DelegateOptions {
  return options({ changeId: "demo/sample", branch: "feat/sample", unrecorded: true, ...overrides });
}

function herdrWorktreeCalls(runner: FakeRunner): number {
  return herdrCalls(runner, "worktree", "create") + herdrCalls(runner, "worktree", "open") + herdrCalls(runner, "pane", "run");
}

test("delegates an unrecorded change without calling the Logbook", async () => {
  await withFixture(async (fixture) => {
    await seedUnrecorded(fixture);
    const { runner, deps, logbook } = unrecordedSetup(fixture);
    runner.change.prerequisites = [{ id: "NLO-0011", status: "approved" }];
    const result = await delegate(unrecordedOptions(), deps);
    assert.equal(result.ok, true, result.message);
    assert.equal(result.outcome, "delegated");
    assert.equal(runner.promptLines.length, 1);
    assert.deepEqual(logbook.calls, []);
  });
});

test("stops an unrecorded delegation when a document is a draft", async () => {
  await withFixture(async (fixture) => {
    await seedUnrecorded(fixture, { plan: "draft" });
    const { runner, deps } = unrecordedSetup(fixture);
    const result = await delegate(unrecordedOptions(), deps);
    assert.equal(result.ok, false);
    assert.equal(result.message, "plan.md must be approved before delegation.");
    assert.equal(herdrWorktreeCalls(runner), 0);
  });
});

test("stops an unrecorded delegation when tasks.md is missing", async () => {
  await withFixture(async (fixture) => {
    await seedUnrecorded(fixture, { tasks: "missing" });
    const { runner, deps } = unrecordedSetup(fixture);
    const result = await delegate(unrecordedOptions(), deps);
    assert.equal(result.ok, false);
    assert.equal(result.message, "tasks.md must be approved before delegation.");
    assert.equal(herdrWorktreeCalls(runner), 0);
  });
});

test("stops an unrecorded delegation or resume when its folder is gone", async () => {
  for (const resume of [false, true]) {
    await withFixture(async (fixture) => {
      const { runner, deps } = unrecordedSetup(fixture);
      seedExisting(runner, "idle");
      const result = await delegate(unrecordedOptions({ resume }), deps);
      assert.equal(result.ok, false);
      assert.ok(result.message.includes(unrecordedFolder(fixture)), result.message);
      assert.match(result.message, /do not survive a restart/);
      assert.equal(herdrCalls(runner, "worktree", "list"), 0);
      assert.equal(herdrWorktreeCalls(runner), 0);
    });
  }
});

test("points to --unrecorded when the Logbook is missing", async () => {
  await withFixture(async (fixture) => {
    const { runner, deps } = unrecordedSetup(fixture);
    const result = await delegate(options(), deps);
    assert.equal(result.ok, false);
    assert.match(result.message, /Logbook is required but was not found/);
    assert.match(result.message, /--unrecorded/);
    assert.equal(runner.calls.length, 0);
  });
});

test("the unrecorded prompt names the temporary documents and has nothing to mark done", async () => {
  for (const resume of [false, true]) {
    await withFixture(async (fixture) => {
      const folder = await seedUnrecorded(fixture);
      const { runner, deps } = unrecordedSetup(fixture);
      if (resume) {
        runner.worktrees = [{ branch: "feat/sample", path: runner.worktreePath, open_workspace_id: "workspace-old" }];
        runner.panes = [{ pane_id: "pane-old", workspace_id: "workspace-old", cwd: runner.worktreePath, agent: "pi" }];
        runner.setPaneStatus("pane-old", "idle");
      }
      const result = await delegate(unrecordedOptions({ resume }), deps);
      assert.equal(result.ok, true, result.message);
      assert.equal(result.outcome, resume ? "resumed" : "delegated");
      const prompt = runner.promptLines[0];
      for (const name of ["spec", "plan", "tasks"]) {
        assert.ok(prompt.includes(`\`${join(folder, `${name}.md`)}\``), `${name}.md path missing`);
      }
      assert.match(prompt, /Read these change documents at their absolute paths/);
      assert.match(prompt, /Never change these documents\./);
      if (resume) {
        assert.match(prompt, /^Continue `tasks\.md`, and check `git log` for the tasks already started\. The `Task:` trailers name them when the commits have them; check that the last task named is finished before you move on\./);
      }
      assert.ok(prompt.includes("follow the target repository's commit rules."));
      assert.doesNotMatch(prompt, /<emoji> <type>\([^)]*change-id/);
      assert.doesNotMatch(prompt, /Task: <task-id>/);
      assert.match(prompt, /This change is not in the Logbook, so there is nothing to mark done\./);
      assert.doesNotMatch(prompt, /logbook-status/);
    });
  }
});

test("recorded delegation and resume prompts name the Logbook documents and commit rules", async () => {
  for (const resume of [false, true]) {
    await withFixture(async (fixture) => {
      const runner = new FakeRunner(fixture);
      runner.origin = "https://github.com/example/demo.git";
      runner.change = { ...runner.change, remote: runner.origin, branch: "feat/NBR-0006-sample" } as typeof runner.change;
      if (resume) seedExisting(runner, "idle");
      const result = await delegate(options({ resume }), dependencies(fixture, runner));
      assert.equal(result.ok, true, result.message);
      const prompt = runner.promptLines[0];
      assertRecordedDocumentCommands(prompt, fixture.logbook, "NBR-0006");
      assert.ok(prompt.includes(`Check the result against the approved specification with \`npm --prefix "${fixture.logbook}" run -s logbook -- show NBR-0006 --document spec --json\`. ${RECORDED_NEXT_STEP}`));
      assert.ok(prompt.includes("`<emoji> <type>(NBR-0006): <subject>`"));
      assert.ok(prompt.includes("one `Task: <task-id>` trailer for each task the commit touches"));
      assert.ok(prompt.includes("for example `Task: T03`"));
      assert.ok(prompt.includes("A commit that touches several tasks has one trailer for each task."));
      assert.ok(prompt.includes("Every commit must name at least one task."));
      assert.ok(prompt.includes("A code review fix names the task whose code it fixes."));
      assert.ok(prompt.includes("A plan deviation names the task it belongs to."));
      assert.doesNotMatch(prompt, /\\{\\{[^}]+\\}\\}/);
      assert.doesNotMatch(prompt, /logbook-status/);
    });
  }
});

test("accepts a quoted or commented approved status in an unrecorded document", async () => {
  await withFixture(async (fixture) => {
    const folder = await seedUnrecorded(fixture);
    await writeFile(join(folder, "spec.md"), `---\nstatus: "approved"\n---\n`);
    await writeFile(join(folder, "plan.md"), `---\nstatus: 'approved'\n---\n`);
    await writeFile(join(folder, "tasks.md"), `---\nstatus: approved # by the owner\n---\n`);
    const { deps } = unrecordedSetup(fixture);
    const result = await delegate(unrecordedOptions(), deps);
    assert.equal(result.ok, true, result.message);
  });
});

test("stops when an unrecorded change folder is a link", async () => {
  await withFixture(async (fixture) => {
    const real = join(fixture.root, "elsewhere");
    await mkdir(real, { recursive: true });
    for (const name of ["spec", "plan", "tasks"]) {
      await writeFile(join(real, `${name}.md`), "---\nstatus: approved\n---\n");
    }
    const folder = unrecordedFolder(fixture);
    await mkdir(join(folder, ".."), { recursive: true });
    await symlink(real, folder);
    const { runner, deps } = unrecordedSetup(fixture);
    const result = await delegate(unrecordedOptions(), deps);
    assert.equal(result.ok, false);
    assert.equal(result.message, `The unrecorded change folder is not safe to read: ${folder} is a link.`);
    assert.equal(runner.calls.length, 0);
  });
});

test("the Claude prompts review the branch for a new delegation and a resume", async () => {
  for (const resume of [false, true]) {
    await withFixture(async (fixture) => {
      const runner = new FakeRunner(fixture);
      runner.layoutAgent = "claude";
      runner.origin = "https://github.com/example/demo.git";
      runner.change = { ...runner.change, remote: runner.origin, branch: "feat/NBR-0006-sample" } as typeof runner.change;
      if (resume) {
        seedExisting(runner, "idle");
        runner.panes[0].agent = "claude";
      }
      const result = await delegate(options(resume ? { resume } : { harnessType: "claude", harnessTypeGiven: true }), dependencies(fixture, runner));
      assert.equal(result.ok, true, result.message);
      assert.equal(result.outcome, resume ? "resumed" : "delegated");
      assert.equal(result.agent, "claude");
      const prompt = runner.promptLines[0];
      assertPlanDeviationPrompt(prompt);
      assertClaudeReviewPrompt(prompt);
      assert.ok(prompt.includes("the changes from `main` to `HEAD`"));
      assert.ok(prompt.includes(`npm --prefix "${fixture.logbook}" run -s logbook -- show NBR-0006 --document spec --json`));
      assert.ok(prompt.includes(`npm --prefix "${fixture.logbook}" run -s logbook -- show NBR-0006 --document plan --json`));
      assert.equal(prompt.includes(join(fixture.logbook, "changes")), false);
      assert.ok(prompt.includes(`End the report with the next step for the change owner: "${RECORDED_NEXT_STEP}"`));
      assert.doesNotMatch(prompt, /logbook-status/);
    });
  }
});

test("the unrecorded Claude prompts review the branch and have nothing to mark done", async () => {
  for (const resume of [false, true]) {
    await withFixture(async (fixture) => {
      await seedUnrecorded(fixture);
      const { runner, deps } = unrecordedSetup(fixture);
      runner.layoutAgent = "claude";
      if (resume) {
        runner.worktrees = [{ branch: "feat/sample", path: runner.worktreePath, open_workspace_id: "workspace-old" }];
        runner.panes = [{ pane_id: "pane-old", workspace_id: "workspace-old", cwd: runner.worktreePath, agent: "claude" }];
        runner.setPaneStatus("pane-old", "idle");
      }
      const result = await delegate(unrecordedOptions(resume ? { resume } : { harnessType: "claude", harnessTypeGiven: true }), deps);
      assert.equal(result.ok, true, result.message);
      assert.equal(result.outcome, resume ? "resumed" : "delegated");
      const prompt = runner.promptLines[0];
      assertClaudeReviewPrompt(prompt);
      assert.ok(prompt.includes('End the report with the next step for the change owner: "This change is not in the Logbook, so there is nothing to mark done."'));
      assert.doesNotMatch(prompt, /logbook-status/);
    });
  }
});

const SPEC_TITLE = "Sample change";

async function writeSpec(path: string, frontmatter = "status: approved"): Promise<void> {
  await mkdir(join(path, ".."), { recursive: true });
  await writeFile(path, `---\n${frontmatter}\n---\n\n# Specification: ${SPEC_TITLE}\n\nBody.\n`);
}

function assertMergeRequestPrompt(prompt: string, branch: string, base: string, title: string): void {
  assert.ok(prompt.includes("Do not merge."));
  assert.doesNotMatch(prompt, /Do not push/);
  assert.ok(prompt.includes("Push and open it only when every check passes and no code review finding is open. Otherwise stop and ask the change owner, and push nothing."));
  assert.ok(prompt.includes(`\`git push -u origin ${branch}\``));
  assert.ok(prompt.includes(`open a draft merge request from \`${branch}\` into \`${base}\``));
  assert.ok(prompt.includes("`gh pr create --draft"));
  assert.ok(prompt.includes("`origin` remote is `github.com`"));
  assert.ok(prompt.includes("`glab mr create --draft"));
  assert.ok(prompt.includes("for every other host"));
  assert.ok(prompt.includes("`.github/pull_request_template.md`"));
  assert.ok(prompt.includes("`.gitlab/merge_request_templates/Default.md`"));
  assert.ok(prompt.includes("and otherwise your report"));
  assert.ok(prompt.includes(`Title it "${title}".`));
  assert.ok(prompt.includes(`If a merge request for \`${branch}\` already exists, for example on a resume, only push.`));
  assert.ok(prompt.includes("If the push, the label creation, or the merge request creation fails, for example because `gh` or `glab` is missing or not logged in, stop and report the error. Do not retry."));
  assert.ok(prompt.includes("Add the merge request link to your report."));
}

test("the recorded prompts push and open a draft merge request for both agents", async () => {
  for (const agent of ["claude", "pi"] as const) {
    for (const resume of [false, true]) {
      await withFixture(async (fixture) => {
        const runner = new FakeRunner(fixture);
        runner.origin = "https://github.com/example/demo.git";
        runner.change = { ...runner.change, remote: runner.origin, branch: "feat/NBR-0006-sample" } as typeof runner.change;
        runner.layoutAgent = agent;
        if (resume) {
          seedExisting(runner, "idle");
          runner.panes[0].agent = agent;
        }
        const result = await delegate(options(resume ? { resume } : { harnessType: agent, harnessTypeGiven: true }), dependencies(fixture, runner));
        assert.equal(result.ok, true, result.message);
        const prompt = runner.promptLines[0];
        assertMergeRequestPrompt(prompt, "feat/NBR-0006-sample", "main", `NBR-0006: ${SPEC_TITLE}`);
        assert.ok(prompt.includes(RECORDED_NEXT_STEP));
        assertRecordedDocumentCommands(prompt, fixture.logbook, "NBR-0006");
        assert.doesNotMatch(prompt, /logbook-status/);
        const review = agent === "claude" ? "`/code-review`" : "Code review is not automated yet.";
        assert.ok(prompt.indexOf(review) < prompt.indexOf("git push -u origin"), `${agent}: review before the merge request step`);
      });
    }
  }
});

test("the merge request section names the label nautilus and how to create it for gh and glab", async () => {
  for (const origin of ["https://github.com/example/demo.git", "git@gitlab.example:group/demo.git"]) {
    for (const resume of [false, true]) {
      await withFixture(async (fixture) => {
        const runner = new FakeRunner(fixture);
        runner.origin = origin;
        runner.change = { ...runner.change, remote: origin, branch: "feat/NBR-0006-sample" } as typeof runner.change;
        runner.layoutAgent = "claude";
        if (resume) {
          seedExisting(runner, "idle");
          runner.panes[0].agent = "claude";
        }
        const result = await delegate(options(resume ? { resume } : { harnessType: "claude", harnessTypeGiven: true }), dependencies(fixture, runner));
        assert.equal(result.ok, true, result.message);
        const prompt = runner.promptLines[0];
        assert.ok(prompt.includes("open a draft merge request from `feat/NBR-0006-sample` into `main` with the label `nautilus`."));
        assert.ok(prompt.includes('`gh label create nautilus --description "Opened by a Nautilus agent" --force`'));
        assert.ok(prompt.includes("`gh pr create --draft --base main --head feat/NBR-0006-sample --label nautilus`"));
        assert.ok(prompt.includes("first run `glab label list`, create the label with `glab label create --name nautilus` when the list does not show it"));
        assert.ok(prompt.includes("`glab mr create --draft --target-branch main --source-branch feat/NBR-0006-sample --label nautilus`"));
        assert.ok(prompt.includes("If a merge request for `feat/NBR-0006-sample` already exists, for example on a resume, only push."));
        assert.doesNotMatch(prompt, /\{\{|\}\}/);
      });
    }
  }
});

test("the unrecorded prompts open a merge request titled with the specification title", async () => {
  for (const agent of ["claude", "pi"] as const) {
    for (const resume of [false, true]) {
      await withFixture(async (fixture) => {
        const folder = await seedUnrecorded(fixture);
        await writeSpec(join(folder, "spec.md"));
        const { runner, deps } = unrecordedSetup(fixture);
        runner.origin = "git@gitlab.example:group/demo.git";
        runner.layoutAgent = agent;
        if (resume) {
          runner.worktrees = [{ branch: "feat/sample", path: runner.worktreePath, open_workspace_id: "workspace-old" }];
          runner.panes = [{ pane_id: "pane-old", workspace_id: "workspace-old", cwd: runner.worktreePath, agent }];
          runner.setPaneStatus("pane-old", "idle");
        }
        const result = await delegate(unrecordedOptions(resume ? { resume } : { harnessType: agent, harnessTypeGiven: true }), deps);
        assert.equal(result.ok, true, result.message);
        const prompt = runner.promptLines[0];
        assertMergeRequestPrompt(prompt, "feat/sample", "main", SPEC_TITLE);
        assert.match(prompt, /This change is not in the Logbook, so there is nothing to mark done\./);
        assert.doesNotMatch(prompt, /merge-request demo|logbook-status/);
      });
    }
  }
});

test("without an origin remote, the prompt skips the push and the merge request", async () => {
  for (const agent of ["claude", "pi"] as const) {
    await withFixture(async (fixture) => {
      const runner = new FakeRunner(fixture);
      runner.layoutAgent = agent;
      const result = await delegate(options({ harnessType: agent, harnessTypeGiven: true }), dependencies(fixture, runner));
      assert.equal(result.ok, true, result.message);
      const prompt = runner.promptLines[0];
      assert.ok(prompt.includes("The target repository has no `origin` remote. Skip the push and the merge request, and say so in your report."));
      assert.doesNotMatch(prompt, /git push/);
      assert.doesNotMatch(prompt, /Do not push/);
      assert.ok(prompt.includes("Do not merge."));
      assert.ok(prompt.includes("After the merge, mark the change done with the `logbook-status` skill."));
      assert.doesNotMatch(prompt, /merge-request NBR-0006/);
    });
  }
});

test("stops on a template without a merge request section before any Herdr call", async () => {
  for (const heading of ["# Merge request\n", "# Merge request: no remote\n"]) {
    await withFixture(async (fixture) => {
      const runner = new FakeRunner(fixture);
      const templatePath = join(fixture.root, "broken-template.md");
      const template = readFileSync(TEMPLATE, "utf8").replace(heading, "# Other\n");
      assert.notEqual(template, readFileSync(TEMPLATE, "utf8"));
      await writeFile(templatePath, template);
      const result = await delegate(options(), { ...dependencies(fixture, runner), templatePath });
      assert.equal(result.ok, false);
      assert.ok(result.message.includes(`prompt template is missing '${heading.trim()}'`), result.message);
      assert.equal(herdrCalls(runner, "worktree", "list"), 0);
    });
  }
});

test("delegate claims with the sanitized remote and branch through logbook claim", async () => {
  await withFixture(async (fixture) => {
    const runner = new FakeRunner(fixture);
    runner.origin = "https://user:token@github.com/example/x.git";
    const logbook = logbookFor(runner);
    assertClaimBeforeHerdr(logbook, runner);
    const result = await delegate(options(), dependencies(fixture, runner));
    assert.equal(result.ok, true, result.message);
    const claim = logbook.calls.find((call) => call.operation === "claim");
    assert.deepEqual(claim?.claim, {
      machine: "laptop-1",
      remote: "https://github.com/example/x.git",
      branch: "feat/NBR-0006-sample",
    });
    assert.equal(runner.calls.some((call) => call.command === "git" && call.args[0] === "-C" && call.args[1] === join(fixture.logbook, "changes")), false);
    assert.doesNotMatch(result.message, /token/);
    assert.doesNotMatch(runner.promptLines[0], /token/);
  });
});

test("delegate reports Logbook sync warnings in text and JSON", async () => {
  await withFixture(async (fixture) => {
    const textRunner = new FakeRunner(fixture);
    textRunner.origin = "https://github.com/example/demo.git";
    logbookFor(textRunner).syncWarnings.claim = ["remote unreachable; saved locally"];
    const text = await captureStdout(() => main([
      "delegate", "NBR-0006", "--branch", "feat/NBR-0006-sample", "--base", "main",
    ], textRunner, environment(fixture), logbookFor(textRunner)));
    assert.equal(text.code, 0);
    assert.match(text.output, /warning: remote unreachable; saved locally/);

    const jsonRunner = new FakeRunner(fixture);
    jsonRunner.origin = "https://github.com/example/demo.git";
    logbookFor(jsonRunner).syncWarnings.claim = ["remote unreachable; saved locally"];
    const json = await captureStdout(() => main([
      "delegate", "NBR-0006", "--branch", "feat/NBR-0006-sample", "--base", "main", "--json",
    ], jsonRunner, environment(fixture), logbookFor(jsonRunner)));
    assert.equal(json.code, 0);
    assert.deepEqual(JSON.parse(json.output).warnings, ["remote unreachable; saved locally"]);
  });
});

test("a failing logbook claim stops before every Herdr call", async () => {
  await withFixture(async (fixture) => {
    const runner = new FakeRunner(fixture);
    runner.origin = "https://github.com/example/demo.git";
    const logbook = logbookFor(runner);
    logbook.failures.claim = "Logbook claim failed: write refused";
    const result = await delegate(options(), dependencies(fixture, runner));
    assert.equal(result.ok, false);
    assert.match(result.message, /write refused/);
    assert.ok(logbook.calls.some((call) => call.operation === "claim"));
    assert.equal(runner.calls.some((call) => call.command === "herdr"), false);
  });
});

test("delegate keeps credentials out of a mismatch message", async () => {
  const cases = [
    ["https://user:token@gitlab.example/group/x.git", "https://gitlab.example/group/x.git"],
    ["ssh://git:token@gitlab.example/group/x.git", "ssh://git@gitlab.example/group/x.git"],
  ] as const;
  for (const [origin, kept] of cases) {
    await withFixture(async (fixture) => {
      const runner = new FakeRunner(fixture);
      runner.origin = origin;
      runner.change.remote = "https://other.example/x.git";
      runner.change.branch = "feat/NBR-0006-sample";
      const result = await delegate(options(), dependencies(fixture, runner));
      assert.equal(result.ok, false);
      assert.ok(result.message.includes(kept), result.message);
      assert.doesNotMatch(result.message, /token/);
      assert.equal(logbookFor(runner).calls.some((call) => call.operation === "record"), false);
      assert.equal(runner.calls.some((call) => call.command === "herdr"), false);
    });
  }
});

test("the title comes from the Logbook document, not comments or code", async () => {
  await withFixture(async (fixture) => {
    const runner = new FakeRunner(fixture);
    runner.specBody = "<!-- # not a heading -->\n\n```sh\n# install deps\n```\n\n# Specification: Real title\n";
    runner.origin = "https://github.com/example/demo.git";
    const result = await delegate(options(), dependencies(fixture, runner));
    assert.equal(result.ok, true, result.message);
    assert.ok(runner.promptLines[0].includes('Title it "NBR-0006: Real title".'), runner.promptLines[0]);
  });
});

test("an unrecordable origin warns and delegation continues without recording", async () => {
  for (const origin of ["http://user:token@gitlab.example/group/x.git", "/srv/git/x.git", "gh-work:org/x.git"]) {
    await withFixture(async (fixture) => {
      const runner = new FakeRunner(fixture);
      runner.origin = origin;
      const result = await delegate(options(), dependencies(fixture, runner));
      assert.equal(result.ok, true, result.message);
      assert.match(result.message, /has a form the Logbook cannot record, so no branch was recorded/);
      assert.doesNotMatch(result.message, /token/);
      assert.equal(logbookFor(runner).calls.some((call) => call.operation === "record"), false);
      assert.ok(runner.promptLines[0].includes("`git push -u origin feat/NBR-0006-sample`"));
      assert.ok(runner.promptLines[0].includes("After the merge, mark the change done with the `logbook-status` skill."));
    });
  }
});

test("unchanged remote and branch are not recorded again", async () => {
  await withFixture(async (fixture) => {
    const runner = new FakeRunner(fixture);
    runner.origin = "git@gitlab.example:group/x.git";
    runner.change.remote = runner.origin;
    runner.change.branch = "feat/NBR-0006-sample";
    const result = await delegate(options(), dependencies(fixture, runner));
    assert.equal(result.ok, true, result.message);
    assert.equal(logbookFor(runner).calls.some((call) => call.operation === "record"), false);
  });
});

test("delegate stops without a prompt when the recorded remote or branch differs", async () => {
  for (const recorded of [
    { remote: "git@gitlab.example:group/other.git", branch: "feat/NBR-0006-sample" },
    { remote: "git@gitlab.example:group/x.git", branch: "feat/NBR-0006-other" },
  ]) {
    await withFixture(async (fixture) => {
      const runner = new FakeRunner(fixture);
      runner.origin = "git@gitlab.example:group/x.git";
      Object.assign(runner.change, recorded);
      const result = await delegate(options(), dependencies(fixture, runner));
      assert.equal(result.ok, false);
      assert.match(result.message, /^the Logbook records remote /);
      for (const value of [recorded.remote, recorded.branch, runner.origin, "feat/NBR-0006-sample"]) {
        assert.ok(result.message.includes(value), `${value} missing from: ${result.message}`);
      }
      assert.equal(herdrCalls(runner, "worktree", "create"), 0);
      assert.equal(herdrCalls(runner, "pane", "run"), 0);
    });
  }
});

test("delegate records nothing without an origin remote", async () => {
  await withFixture(async (fixture) => {
    const runner = new FakeRunner(fixture);
    const result = await delegate(options(), dependencies(fixture, runner));
    assert.equal(result.ok, true, result.message);
    assert.equal(logbookFor(runner).calls.some((call) => call.operation === "record"), false);
  });
});

test("delegate records nothing for an unrecorded change", async () => {
  await withFixture(async (fixture) => {
    const folder = await seedUnrecorded(fixture);
    const before = await readFile(join(folder, "spec.md"), "utf8");
    const { runner, deps } = unrecordedSetup(fixture);
    runner.origin = "https://github.com/example/x.git";
    const result = await delegate(unrecordedOptions(), deps);
    assert.equal(result.ok, true, result.message);
    assert.equal(await readFile(join(folder, "spec.md"), "utf8"), before);
    assert.deepEqual(logbookFor(runner).calls, []);
  });
});

test("a resume claims the change before it sends its prompt", async () => {
  await withFixture(async (fixture) => {
    const runner = new FakeRunner(fixture);
    runner.origin = "https://github.com/example/x.git";
    seedExisting(runner, "idle");
    const logbook = logbookFor(runner);
    assertClaimBeforeHerdr(logbook, runner);
    const result = await delegate(options({ resume: true }), dependencies(fixture, runner));
    assert.equal(result.ok, true, result.message);
    assert.equal(result.outcome, "resumed");
    assert.ok(logbook.calls.some((call) => call.operation === "claim"));
  });
});

test("a resume on the claiming machine claims again and changes nothing", async () => {
  await withFixture(async (fixture) => {
    const runner = new FakeRunner(fixture);
    runner.origin = "https://github.com/example/x.git";
    runner.change.remote = runner.origin;
    runner.change.branch = "feat/NBR-0006-sample";
    runner.change.claimed_by = "laptop-1";
    seedExisting(runner, "idle");
    const logbook = logbookFor(runner);
    const result = await delegate(options({ resume: true }), dependencies(fixture, runner));
    assert.equal(result.ok, true, result.message);
    assert.equal(result.outcome, "resumed");
    assert.deepEqual(logbook.changes[0].claimedBy, "laptop-1");
    assert.equal(logbook.calls.some((call) => call.operation === "record"), false);
  });
});

test("a claim held by another machine stops with exit code 1 before any Herdr call", async () => {
  await withFixture(async (fixture) => {
    const runner = new FakeRunner(fixture);
    runner.origin = "https://github.com/example/x.git";
    runner.change.claimed_by = "laptop-2";
    const { code, output } = await captureStdout(() => main([
      "delegate", "NBR-0006", "--branch", "feat/NBR-0006-sample", "--base", "main",
    ], runner, environment(fixture), logbookFor(runner)));
    assert.equal(code, 1);
    assert.ok(output.startsWith("cannot claim NBR-0006: it is claimed by laptop-2. Nothing was delegated.\n"), output);
    assert.equal(runner.calls.some((call) => call.command === "herdr"), false);
    assert.equal(logbookFor(runner).changes[0].claimedBy, "laptop-2");
  });
});

test("an invalid machine name stops with exit code 1 before any Logbook write", async () => {
  await withFixture(async (fixture) => {
    const runner = new FakeRunner(fixture);
    runner.origin = "https://github.com/example/x.git";
    const { code, output } = await captureStdout(() => main([
      "delegate", "NBR-0006", "--branch", "feat/NBR-0006-sample", "--base", "main",
    ], runner, { ...environment(fixture), NAUTILUS_MACHINE: "My_Box" }, logbookFor(runner)));
    assert.equal(code, 1);
    assert.match(output, /'My_Box'.*NAUTILUS_MACHINE/s);
    assert.deepEqual(logbookFor(runner).calls.map(({ operation }) => operation), ["show"]);
    assert.equal(runner.calls.some((call) => call.command === "herdr"), false);
  });
});

test("the watcher's claim without a remote keeps its fields and records the remote after it", async () => {
  await withFixture(async (fixture) => {
    const runner = new FakeRunner(fixture);
    runner.origin = "https://github.com/example/x.git";
    runner.change.branch = "feat/NBR-0006-sample";
    runner.change.claimed_by = "laptop-1";
    const logbook = logbookFor(runner);
    const result = await delegate(options(), dependencies(fixture, runner));
    assert.equal(result.ok, true, result.message);
    const writes = logbook.calls.filter((call) => call.operation === "claim" || call.operation === "record");
    assert.deepEqual(writes.map((call) => call.claim ?? call.fields), [
      { machine: "laptop-1" },
      { remote: "https://github.com/example/x.git" },
    ]);
  });
});

async function captureStderr(run: () => Promise<number>): Promise<{ code: number; output: string }> {
  let output = "";
  const originalWrite = process.stderr.write;
  process.stderr.write = ((chunk: string | Uint8Array) => {
    output += String(chunk);
    return true;
  }) as typeof process.stderr.write;
  try {
    const code = await run();
    return { code, output };
  } finally {
    process.stderr.write = originalWrite;
  }
}

test("view without an interactive terminal exits with code 2", async () => {
  const inputTTY = process.stdin.isTTY;
  process.stdin.isTTY = false;
  try {
    const { code, output } = await captureStderr(() => main(["view"]));
    assert.equal(code, 2);
    assert.equal(output, "view needs an interactive terminal\n");
  } finally {
    process.stdin.isTTY = inputTTY;
  }
});

test("view rejects arguments with exit code 2", async () => {
  const { code, output } = await captureStderr(() => main(["view", "extra"]));
  assert.equal(code, 2);
  assert.match(output, /^view takes no arguments\n/);
});

test("usage output lists the view command", async () => {
  const { code, output } = await captureStdout(() => main(["--help"]));
  assert.equal(code, 0);
  assert.match(output, /Usage: bridge view\n/);
  assert.match(output, /view shows recorded and unrecorded changes/);
});

test("herdrAgentName lowercases a recorded ID and joins an unrecorded one with '_'", () => {
  assert.equal(herdrAgentName("NBR-0014", false), "nbr-0014");
  assert.equal(herdrAgentName("nautilus-bridge/fix-agent-name", true), "nautilus-bridge_fix-agent-name");
});

test("herdrAgentName gives different names to IDs that differ only around '/'", () => {
  assert.equal(herdrAgentName("a-b/c", true), "a-b_c");
  assert.equal(herdrAgentName("a/b-c", true), "a_b-c");
});

test("herdrAgentName prefixes a name that starts with a digit", () => {
  assert.equal(herdrAgentName("1x/fix", true), "u_1x_fix");
});

test("herdrAgentName keeps a 32-character name as it is", () => {
  const changeId = `demo/${"a".repeat(27)}`;
  assert.equal(herdrAgentName(changeId, true), `demo_${"a".repeat(27)}`);
  assert.equal(herdrAgentName(changeId, true).length, 32);
});

test("herdrAgentName cuts a longer name and ends it in a stable hash of the change ID", () => {
  const changeId = "my-service/add-retry-to-webhook-sender";
  const name = herdrAgentName(changeId, true);
  assert.equal(name.length, 32);
  assert.equal(name.slice(0, 26), "my-service_add-retry-to-w_");
  assert.equal(name.slice(26), createHash("sha256").update(changeId).digest("hex").slice(0, 6));
  assert.equal(herdrAgentName(changeId, true), name);
  assert.notEqual(herdrAgentName("my-service/add-retry-to-webhook-receiver", true), name);
});

test("every name herdrAgentName builds matches Herdr's rule", () => {
  const samples: Array<[string, boolean]> = [
    ["NBR-0006", false], ["AB-0001", false], ["ABCDE-9999", false], ["N2-0001", false],
    ["demo/sample", true], ["a/b", true], ["1x/fix", true], ["3d-viewer/fix-camera", true],
    ["9/9-9", true], [`${"9".repeat(40)}/${"1".repeat(40)}`, true],
    [`demo/${"a".repeat(27)}`, true], [`demo/${"a".repeat(28)}`, true],
    ["my-service/add-retry-to-webhook-sender", true], [`a/${"b-".repeat(30)}c`, true],
  ];
  for (const [changeId, unrecorded] of samples) {
    const name = herdrAgentName(changeId, unrecorded);
    assert.match(name, HERDR_AGENT_NAME, `${changeId} gave ${name}`);
  }
});

test("starts the agent of a reopened worktree with the lowercase name", async () => {
  await withFixture(async (fixture) => {
    const runner = new FakeRunner(fixture);
    seedExisting(runner, "missing");
    runner.newPane = "shell";
    const result = await delegate(options({ resume: true, timeoutMs: 120_000 }), dependencies(fixture, runner));
    assert.equal(result.ok, true, result.message);
    assert.equal(result.outcome, "resumed");
    assert.equal(agentStartName(runner), "nbr-0006");
  });
});

test("starts an unrecorded change's agent with the '_'-joined name", async () => {
  await withFixture(async (fixture) => {
    await seedUnrecorded(fixture);
    const { runner, deps } = unrecordedSetup(fixture);
    runner.newPane = "shell";
    const result = await delegate(unrecordedOptions({ timeoutMs: 120_000 }), deps);
    assert.equal(result.ok, true, result.message);
    assert.equal(agentStartName(runner), "demo_sample");
  });
});

test("starts an unrecorded change with a long ID under the cut, hashed name", async () => {
  await withFixture(async (fixture) => {
    const slug = "a".repeat(28);
    await seedUnrecorded(fixture, {}, slug);
    const { runner, deps } = unrecordedSetup(fixture);
    runner.newPane = "shell";
    const result = await delegate(unrecordedOptions({ changeId: `demo/${slug}`, timeoutMs: 120_000 }), deps);
    assert.equal(result.ok, true, result.message);
    assert.equal(result.outcome, "delegated");
    const name = agentStartName(runner);
    assert.equal(name, herdrAgentName(`demo/${slug}`, true));
    assert.equal(name?.length, 32);
    assert.match(name ?? "", HERDR_AGENT_NAME);
    assert.equal(runner.promptLines.length, 1);
  });
});

test("the prompt tells the agent to adapt or wait only when the target repository has a constitution", async () => {
  const instruction = "The target repository has a `CONSTITUTION.md`. Follow it. When the change conflicts with it, adapt the change within the plan deviation limits below and report the adaptation as a plan deviation. When the change cannot fit within those limits, stop and wait for the change owner: push nothing and open no merge request.";
  for (const [where, resume] of [["checkout", false], ["base", false], ["none", false], ["checkout", true], ["none", true]] as const) {
    await withFixture(async (fixture) => {
      const runner = new FakeRunner(fixture);
      runner.origin = "https://github.com/example/demo.git";
      if (where === "checkout") await writeFile(join(fixture.repository, "CONSTITUTION.md"), "# Constitution\n");
      const run = runner.run.bind(runner);
      runner.run = (command, args) => command === "git" && args[2] === "cat-file"
        ? { code: where === "base" && args[4] === "main:CONSTITUTION.md" ? 0 : 128, stdout: "", stderr: "" }
        : run(command, args);
      if (resume) seedExisting(runner, "idle");
      const result = await delegate(options({ resume }), dependencies(fixture, runner));
      assert.equal(result.ok, true, result.message);
      const prompt = runner.promptLines[0];
      assert.equal(prompt.includes(instruction), where !== "none", `${where} ${resume}`);
      assert.doesNotMatch(prompt, /CONSTITUTION\.md`, follow it, and stop and ask/);
      assert.doesNotMatch(prompt, /\{\{[a-z_]+\}\}/);
      assert.doesNotMatch(prompt, /# Constitution/);
    });
  }
});

test("stops on a template without a constitution section before any Herdr call", async () => {
  await withFixture(async (fixture) => {
    const runner = new FakeRunner(fixture);
    const templatePath = join(fixture.root, "broken-template.md");
    const template = readFileSync(TEMPLATE, "utf8").replace("# Constitution\n", "# Other\n");
    assert.notEqual(template, readFileSync(TEMPLATE, "utf8"));
    await writeFile(templatePath, template);
    const result = await delegate(options(), { ...dependencies(fixture, runner), templatePath });
    assert.equal(result.ok, false);
    assert.ok(result.message.includes("prompt template is missing '# Constitution'"), result.message);
    assert.equal(herdrCalls(runner, "worktree", "list"), 0);
  });
});
