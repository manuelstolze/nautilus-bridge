import assert from "node:assert/strict";
import "../../shared/temporary-state.ts";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { writeFile } from "node:fs/promises";
import { symlink } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { main, printText, watcherLaunch } from "../../../scripts/bridge.ts";
import {
  HARNESS_TYPES,
  delegate,
  type DelegateOptions,
  type Dependencies,
  type Runtime,
} from "../../../src/stations/helm/helm.ts";
import { runDelegateCommand } from "../../../src/stations/helm/delegate-command.ts";
import { claudeTrustFor } from "../../../src/stations/helm/claude-trust.ts";
import { delegateQueued } from "../../../src/stations/helm/delegate-queued.ts";
import type { AgentPane, PaneFailure, PrepareOptions, ReadyPane } from "../../../src/stations/helm/agent-pane.ts";
import { HERDR_AGENT_NAME } from "../../../src/stations/helm/harness-types.ts";
import { createInMemoryLogbook, type InMemoryLogbook } from "../../shared/in-memory-logbook.ts";
import type { Change, LogbookDocument } from "../../../src/shared/logbook.ts";
import type { CommandResult, Runner } from "../../../src/shared/types.ts";
import { axisFile, prepareReviewFolder } from "../../../src/shared/review-report.ts";
import { herdrStylePath } from "../../../src/stations/helm/git-worktree.ts";
import { HerdrSpy } from "./herdr-spy.ts";
import { InMemoryHc } from "./in-memory-hc.ts";
import { InMemoryHerdr } from "./in-memory-herdr.ts";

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

const RECORDED_NEXT_STEP =
  "After the merge, a running watcher marks the change done; without one, run `bridge watch --once`.";
const UNRECORDED_NEXT_STEP = "Nothing to mark done: the change is unrecorded.";
// The start of the merge request step and of its no-remote form.
const MERGE_REQUEST_STEP = "Before the report, and only when every check passes";
const NO_REMOTE_STEP = "No `origin` remote:";
const BLOCKED_BY = [
  { id: "NLO-0011", reason: "approved" },
  { id: "NCH-0009", reason: "abandoned" },
  { id: "NBR-0099", reason: "not in the Logbook" },
];
const BLOCKED_MESSAGE =
  "NBR-0006 is blocked by its prerequisites: NLO-0011 (approved), NCH-0009 (abandoned), NBR-0099 (not in the Logbook). Nothing was delegated.";
const TEMPLATE = fileURLToPath(new URL("../../../templates/delegate-prompt.md", import.meta.url));
const BRIDGE_ROOT = resolve(fileURLToPath(new URL("../../..", import.meta.url)));
const PICKER = fileURLToPath(new URL("../../../scripts/start-agent.sh", import.meta.url));
const APPROVED: {
  path: string;
  id: string;
  key: string;
  repository: string | undefined;
  remote?: string;
  branch?: string;
  merge_request?: string | null;
  merge_request_status?: string | null;
  ticket?: string | null;
  prerequisites?: unknown;
  queued?: boolean;
  claimed_by?: string | null;
  target_machine?: string | null;
  harness_type?: string | null;
  harness_model?: string | null;
  review_request?: "yes" | "no";
  documents: Record<"spec" | "plan" | "tasks", { status: string }>;
} = {
  path: "../deprecated-path-must-not-be-read",
  id: "NBR-0006",
  key: "NBR",
  repository: "demo",
  ticket: null,
  prerequisites: [],
  target_machine: null,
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
  logbookVersion = "0.1.0";
  chartsVersion = "0.1.0";
  resolvedTicketKey: string | null = null;
  gitRootError = false;
  // The target repository's `origin` remote, or undefined when it has none.
  origin?: string;
  remoteBranchCode = 0;
  remoteBranchError = "";
  fetchResult?: CommandResult;
  defaultBranch?: string;
  localDefaultSha = "same-default-branch";
  remoteDefaultSha = "same-default-branch";
  checkedOutBranch = "refs/heads/feature-x";
  mergeBaseCode = 0;
  worktreeListResult?: CommandResult;
  specBody = "# Specification: Sample change\n\nBody.\n";
  // Branches `check-ref-format` refuses, and refs `rev-parse --verify` cannot
  // resolve to a commit. Both are empty by default.
  invalidBranches = new Set<string>();
  missingRefs = new Set<string>();
  // Whether `rev-list --all` lists a commit, and its exit code.
  hasCommits = true;
  revListCode = 0;
  // The answers of the harness check's status commands; both pass by default.
  piModels: CommandResult = { code: 0, stdout: "provider  model\nopencode  big-pickle\n", stderr: "" };
  claudeStatus: CommandResult = { code: 0, stdout: JSON.stringify({ loggedIn: true }), stderr: "" };
  // Harnesses that `command -v` does not find; the others are in /opt/bin.
  missingHarnesses = new Set<string>();

  constructor(fixture: Fixture) {
    this.worktreePath = fixture.worktree;
    this.repositoryPath = fixture.repository;
  }

  run(command: string, args: string[]) {
    this.calls.push({ command, args });
    if (command === "hc" && args[0] === "--version") return this.result(0, "hc 0.1.22\n");
    const scriptModule =
      command === process.execPath && args[0]?.endsWith("/logbook.js")
        ? "logbook"
        : command === process.execPath && args[0]?.endsWith("/charts.js")
          ? "charts"
          : undefined;
    const moduleArgs = scriptModule ? args.slice(1) : args;
    if (scriptModule && moduleArgs[0] === "--version") {
      const version = scriptModule === "logbook" ? this.logbookVersion : this.chartsVersion;
      return this.result(0, JSON.stringify({ module: scriptModule, version }));
    }
    const chartArgs = command === process.execPath && args[0]?.endsWith("/charts.js") ? args.slice(1) : args;
    if (
      (command === "charts" || (command === process.execPath && args[0]?.endsWith("/charts.js"))) &&
      chartArgs[0] === "show"
    ) {
      return this.result(
        0,
        JSON.stringify({
          local_path: this.repositoryPath,
          local_path_status: this.chartStatus,
          resolved_ticket_key: this.resolvedTicketKey,
          ...(this.defaultBranch ? { default_branch: this.defaultBranch } : {}),
        }),
      );
    }

    if (command === "git") {
      if (args[0] === "check-ref-format") {
        return this.invalidBranches.has(args[1].replace(/^refs\/heads\//, ""))
          ? this.result(1, "")
          : this.result(0, `${args[1]}\n`);
      }
      if (args[2] === "ls-remote") {
        const ref = args.at(-1) ?? "refs/heads/main";
        return this.result(
          this.remoteBranchCode,
          this.remoteBranchCode === 0 ? `abc123\t${ref}\n` : "",
          this.remoteBranchError,
        );
      }
      if (args[2] === "fetch") return this.fetchResult ?? this.result(0, "");
      if (args[2] === "rev-list") {
        if (this.revListCode !== 0) return this.result(this.revListCode, "", "fatal: rev-list failed");
        return this.result(0, this.hasCommits ? "abc123\n" : "");
      }
      if (args[2] === "cat-file") return this.result(1, "", "missing");
      if (args[2] === "symbolic-ref") return this.result(1, "", "no origin/HEAD");
      if (args[2] === "merge-base")
        return this.result(this.mergeBaseCode, "", this.mergeBaseCode > 1 ? "merge-base failed" : "");
      if (args[2] === "worktree")
        return (
          this.worktreeListResult ??
          this.result(0, `worktree ${this.repositoryPath}\nHEAD abc123\nbranch ${this.checkedOutBranch}\n\n`)
        );
      if (args[2] === "status") return this.result(0, "");
      if (args[2] === "merge" || args[2] === "update-ref") return this.result(0, "");
      if (args.includes("remote")) {
        return this.origin === undefined
          ? this.result(2, "", "error: No such remote 'origin'")
          : this.result(0, `${this.origin}\n`);
      }
      if (args.includes("rev-parse")) {
        if (this.gitRootError) return this.result(1, "", "not a Git worktree");
        if (args[3] === "--verify" && args[5]?.endsWith("^{commit}")) {
          const ref = args[5].slice(0, -"^{commit}".length);
          return this.missingRefs.has(ref) ? this.result(1, "") : this.result(0, "abc123\n");
        }
        if (args[5] === "refs/heads/main") return this.result(0, `${this.localDefaultSha}\n`);
        if (args[5] === "refs/remotes/origin/main") return this.result(0, `${this.remoteDefaultSha}\n`);
        return this.result(0, `${this.repositoryPath}\n`);
      }
      return this.result(2, "unexpected git command");
    }
    if (command === "sh" && args[1] === 'command -v "$1"') {
      return this.missingHarnesses.has(args[3]) ? this.result(1, "") : this.result(0, `/opt/bin/${args[3]}\n`);
    }
    if (command === "/opt/bin/pi" && args[0] === "--list-models") return this.piModels;
    if (command === "/opt/bin/claude" && args[0] === "auth" && args[1] === "status") return this.claudeStatus;
    if (command === "/opt/bin/copilot" && args[0] === "--version")
      return this.result(0, "GitHub Copilot CLI 1.0.128.\n");

    return this.result(2, "unexpected command");
  }

  private result(code: number, stdout: string, stderr = ""): CommandResult {
    return { code, stdout, stderr };
  }
}

type SendResult = Awaited<ReturnType<ReadyPane["send"]>>;

// An agent pane with fixed results. It records what delegate() asks of it.
class FakeAgentPane implements AgentPane {
  readonly worktreeLookups: Array<{ repositoryPath: string; branch: string }> = [];
  readonly harnessLookups: Array<{ repositoryPath: string; branch: string; changeId?: string | undefined }> = [];
  // The harness the existing worktree's agent names, read before a resume's claim.
  existingAgent?: ReadyPane["harnessType"];
  readonly prepared: PrepareOptions[] = [];
  readonly prompts: string[] = [];
  existingWorktreePath?: string;
  mode: ReadyPane["mode"] = "delegated";
  // The pane's agent; the requested harness type when unset.
  harnessType?: ReadyPane["harnessType"];
  workspace = "workspace-new";
  status: ReadyPane["status"] = "idle";
  prepareFailure?: PaneFailure;
  sendResult: SendResult = { ok: true, status: "working", workspace: "workspace-new" };

  private readonly worktreePath: string;

  constructor(worktreePath: string) {
    this.worktreePath = worktreePath;
  }

  async existingWorktree(repositoryPath: string, branch: string): ReturnType<AgentPane["existingWorktree"]> {
    this.worktreeLookups.push({ repositoryPath, branch });
    return this.existingWorktreePath === undefined ? { ok: true } : { ok: true, path: this.existingWorktreePath };
  }

  async existingHarness(
    repositoryPath: string,
    branch: string,
    changeId?: string,
  ): ReturnType<AgentPane["existingHarness"]> {
    this.harnessLookups.push({ repositoryPath, branch, changeId });
    return this.existingAgent;
  }

  async prepare(options: PrepareOptions): ReturnType<AgentPane["prepare"]> {
    this.prepared.push(options);
    if (this.prepareFailure) return this.prepareFailure;
    return {
      ok: true,
      ready: {
        mode: this.mode,
        harnessType: this.harnessType ?? options.harnessType,
        worktreePath: this.worktreePath,
        workspace: this.workspace,
        status: this.status,
        send: async (prompt) => {
          this.prompts.push(prompt);
          return this.sendResult;
        },
      },
    };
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
  for (const path of [
    fixture.home,
    join(fixture.logbook, "changes"),
    fixture.charts,
    fixture.library,
    fixture.repository,
    fixture.worktree,
  ]) {
    await mkdir(path, { recursive: true });
  }
  for (const [module, name] of [
    [fixture.logbook, "logbook"],
    [fixture.charts, "charts"],
  ]) {
    const bin = join(module, "bin");
    await mkdir(bin, { recursive: true });
    await writeFile(join(bin, `${name}.js`), "process.exit(0);\n");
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
    sleep: async (milliseconds) => {
      time += milliseconds;
    },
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
        return [
          {
            id: item.id,
            status: typeof item.status === "string" || item.status === null ? item.status : "unknown status",
          },
        ];
      })
    : [];
  const typed: Change = {
    id: source.id,
    volume: null,
    repository: source.repository ?? "demo",
    slug: "sample",
    ticket: source.ticket ?? null,
    remote: source.remote ?? null,
    branch: source.branch ?? null,
    documents: { spec: status("spec"), plan: status("plan"), tasks: status("tasks") },
    mergeRequest: source.merge_request ?? null,
    mergeRequestStatus: source.merge_request_status ?? null,
    prerequisites,
    queued: source.queued === true,
    claimedBy: source.claimed_by ?? null,
    harnessType: source.harness_type ?? null,
    harnessModel: source.harness_model ?? null,
    reviewRequest: source.review_request === "yes",
    targetMachine: source.target_machine ?? null,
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
    assert.equal(preparedPane(runner), false);
    return claim(...args);
  };
}

// The runner's calls after delegate()'s branch check, which runs before
// anything else reads or writes.
function callsAfterBranchCheck(runner: FakeRunner): FakeRunner["calls"] {
  return runner.calls.filter(({ command, args }) => !(command === "git" && args[0] === "check-ref-format"));
}

const panes = new WeakMap<FakeRunner, FakeAgentPane>();

function paneFor(runner: FakeRunner): FakeAgentPane {
  const existing = panes.get(runner);
  if (existing) return existing;
  const pane = new FakeAgentPane(runner.worktreePath);
  panes.set(runner, pane);
  return pane;
}

// Whether delegate() reached the agent pane, which makes every Herdr call.
function preparedPane(runner: FakeRunner): boolean {
  return paneFor(runner).prepared.length > 0;
}

function sentPrompts(runner: FakeRunner): string[] {
  return paneFor(runner).prompts;
}

function dependencies(
  fixture: Fixture,
  runner: FakeRunner,
  env = environment(fixture),
  runtime?: Runtime,
): Dependencies {
  return {
    runner,
    environment: env,
    homeDirectory: fixture.root,
    templatePath: TEMPLATE,
    runtime: runtime ?? fakeRuntime(),
    logbook: logbookFor(runner),
    agentPane: paneFor(runner),
  };
}

function assertWorktreePrompt(fixture: Fixture, prompt: string): void {
  assert.ok(prompt.includes(`in the worktree at \`${resolve(fixture.worktree)}\``));
  assert.equal(prompt.includes(resolve(fixture.repository)), false);
  assert.equal(prompt.split("only in this worktree").length - 1, 1);
  assert.equal(prompt.split("Install dependencies").length - 1, 1);
  assert.match(prompt, /Install dependencies[^.]*report that it names none/);
}

// The approval scope, the plan deviation limits and their stop conditions,
// and the report sections, whatever their wording.
function assertPlanDeviationPrompt(prompt: string): void {
  assert.match(
    prompt,
    /Without asking, edit files only in this worktree, run checks, and commit locally; never merge\./,
  );
  const limits = prompt.slice(prompt.indexOf("Deviate from the plan"), prompt.indexOf("Before pushing"));
  for (const limit of [
    "requirements and scope stay",
    "no dependency",
    "shared rule or configuration",
    "compiler, lint, CI",
  ]) {
    assert.ok(limits.includes(limit), limit);
  }
  for (const stop of [
    "does not fit the repository",
    "precondition fails",
    "unmerged prerequisite",
    "a check failing on the base",
    "stop and ask the change owner",
  ]) {
    assert.ok(limits.includes(stop), stop);
  }
  assert.match(limits, /"stop and ask" lines follow this rule/);
  assert.match(prompt, /"Deviations from the plan" with reasons and commits, or "None"/);
  assert.doesNotMatch(prompt, /ask the owner/);
}

// The acceptance trace (R4): every criterion paired with evidence before the
// push, a manual check marked without stopping, and missing evidence stopping
// like a failed check, before the merge request step.
function assertAcceptanceTracePrompt(prompt: string): void {
  const trace = prompt.indexOf("Before pushing, pair each acceptance criterion with evidence");
  assert.ok(trace >= 0, "the prompt asks for the acceptance trace");
  const text = prompt.slice(trace, prompt.indexOf("Report changed files"));
  assert.match(text, /a check, test, or commit/);
  assert.match(text, /`needs change owner` for a manual check you cannot run/);
  assert.match(
    text,
    /Missing evidence fails like a check: push nothing, open no merge request, ask the change owner\./,
  );
  assert.match(
    prompt,
    /Report changed files, marking each that no task's `Files:` line names with one reason, checks passed, failed, or skipped, this acceptance trace/,
  );
  const step = [MERGE_REQUEST_STEP, NO_REMOTE_STEP].map((marker) => prompt.indexOf(marker)).find((index) => index >= 0);
  assert.ok(step !== undefined && trace < step, "the trace comes before the merge request step");
}

// The reading rule (R2, R3): the documents once, then per task its `Files:`
// first and other files only after a search, and no status check. Changing
// another file within scope is not a plan deviation (NBR-0121).
function assertReadingPrompt(prompt: string): void {
  assert.match(
    prompt,
    /Read the specification(?:, plan, and task list| `[^`]+`, plan `[^`]+`, and task list `[^`]+`) once\b/,
  );
  assert.match(
    prompt,
    /in order\. Before each, read the files its `Files:` line names first, and read another file only after a search shows the task needs it; never read the documents again\./,
  );
  assert.match(
    prompt,
    /Changing another file within the specification's scope, such as a test, a caller, or an entry point, is not a plan deviation\./,
  );
  assert.doesNotMatch(prompt, /only the files its `Files:` line names/);
  assert.match(prompt, /Never change the documents\./);
  assert.doesNotMatch(prompt, /Covers:|requirements, acceptance criteria, plan sections/);
  assert.equal(prompt.includes("frontmatter.status"), false);
}

// No prompt asks the agent to review its own branch (ADR 0022); every prompt
// warns that the review runs only on request, before the merge request step.
function assertReviewWarningPrompt(prompt: string): void {
  assert.ok(prompt.includes("Code review runs only on request."));
  for (const text of ["/code-review", "sub-agent", '"Code review" section', "code review finding"]) {
    assert.equal(prompt.includes(text), false, text);
  }
  const step = [MERGE_REQUEST_STEP, NO_REMOTE_STEP].map((text) => prompt.indexOf(text)).find((index) => index >= 0);
  assert.ok(step !== undefined, "the prompt has a merge request step");
  assert.ok(prompt.indexOf("Code review runs only on request.") < step);
}

function assertRecordedDocumentCommands(prompt: string, logbookPath: string, changeId: string): void {
  const command = `${process.execPath} ${join(logbookPath, "bin", "logbook.js")}`;
  for (const document of ["spec", "plan", "tasks"]) {
    assert.ok(
      prompt.includes(`${command} show ${changeId} --document ${document} --json`),
      `${document} command missing`,
    );
  }
  assertReadingPrompt(prompt);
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

// The agent pane resumes the existing worktree's agent.
function resumeExisting(runner: FakeRunner, harnessType: ReadyPane["harnessType"] = "pi"): void {
  const pane = paneFor(runner);
  pane.mode = "resumed";
  pane.harnessType = harnessType;
  pane.workspace = "workspace-old";
  pane.sendResult = { ok: true, status: "working", workspace: "workspace-old" };
}

test("delegate checks the Logbook version before its first Logbook call", async () => {
  await withFixture(async (fixture) => {
    const runner = new FakeRunner(fixture);
    runner.logbookVersion = "1.3.0";
    const result = await runDelegateCommand(
      ["NBR-0006", "--branch", "feat/NBR-0006-sample", "--base", "main"],
      runner,
      environment(fixture),
    );

    assert.equal(result.kind, "report");
    if (result.kind !== "report") return;
    assert.equal(result.code, 4);
    assert.equal(result.report.error?.code, "module-version-unsupported");
    assert.deepEqual(result.report.error?.details, {
      change: "NBR-0006",
      branch: "feat/NBR-0006-sample",
      base: "main",
      agent: "pi",
      claimed: false,
      module: "logbook",
      version: "1.3.0",
      supported_range: "^0.1",
    });
    assert.match(result.report.message, /1\.3\.0/);
    assert.match(result.report.message, /\^0\.1/);
    assert.match(result.report.message, /git pull && npm ci/);
    const calls = runner.calls.filter(
      (call) => call.command === process.execPath && call.args[0]?.endsWith("/logbook.js"),
    );
    assert.equal(calls.length, 1);
    assert.deepEqual(calls[0].args.slice(1), ["--version", "--json"]);
  });
});

test("preserves Logbook change-not-found errors and their exit code", async () => {
  await withFixture(async (fixture) => {
    const runner = new FakeRunner(fixture);
    runner.change.id = "NBR-0007";
    const result = await runDelegateCommand(
      ["NBR-0006", "--branch", "feat/NBR-0006-sample", "--base", "main"],
      runner,
      environment(fixture),
      logbookFor(runner),
      paneFor(runner),
    );
    assert.equal(result.kind, "report");
    if (result.kind !== "report") return;
    assert.equal(result.code, 2);
    assert.equal(result.report.error?.code, "change-not-found");
    assert.equal(result.report.error?.category, "not-found");
    assert.equal(result.report.error?.details.change, "NBR-0006");
  });
});

test("delegate errors keep their specific codes, details, and category exit codes", async () => {
  const missingSlug = `missing-${process.pid}-${Math.random().toString(36).slice(2)}`;
  const cases: Array<{
    name: string;
    args: string[];
    code: number;
    errorCode: string;
    configure?: (runner: FakeRunner, env: Environment) => void;
    details: Record<string, unknown>;
  }> = [
    {
      name: "not-approved",
      args: ["NBR-0006", "--branch", "feat/NBR-0006-sample", "--base", "main"],
      code: 3,
      errorCode: "not-approved",
      configure: (runner) => {
        runner.change.documents.plan.status = "draft";
      },
      details: { documents: ["plan"] },
    },
    {
      name: "prerequisites-open",
      args: ["NBR-0006", "--branch", "feat/NBR-0006-sample", "--base", "main"],
      code: 3,
      errorCode: "prerequisites-open",
      configure: (runner) => {
        runner.change.prerequisites = [{ id: "NLO-0011", status: "approved" }];
      },
      details: { blocked_by: [{ id: "NLO-0011", reason: "approved" }] },
    },
    {
      name: "branch-mismatch",
      args: ["NBR-0006", "--branch", "feat/NBR-0006-sample", "--base", "main"],
      code: 3,
      errorCode: "branch-mismatch",
      configure: (runner) => {
        runner.origin = "https://github.com/example/demo.git";
        runner.change.remote = runner.origin;
        runner.change.branch = "feat/other";
      },
      details: { branch: "feat/NBR-0006-sample" },
    },
    {
      name: "ticket-mismatch",
      args: ["ABC-0049", "--branch", "feat/ABC-0049-sample", "--base", "main"],
      code: 3,
      errorCode: "ticket-mismatch",
      configure: (runner) => {
        runner.change.id = "ABC-0049";
        runner.change.ticket = "XYZ-77";
        runner.resolvedTicketKey = "ABC";
      },
      details: { change: "ABC-0049", branch: "feat/ABC-0049-sample" },
    },
    {
      name: "logbook-unavailable",
      args: ["NBR-0006", "--branch", "feat/NBR-0006-sample", "--base", "main"],
      code: 4,
      errorCode: "logbook-unavailable",
      configure: (_runner, env) => {
        env.NAUTILUS_LOGBOOK = "/missing/logbook";
      },
      details: { change: "NBR-0006" },
    },
    {
      name: "module-version-unsupported",
      args: ["NBR-0006", "--branch", "feat/NBR-0006-sample", "--base", "main"],
      code: 4,
      errorCode: "module-version-unsupported",
      configure: (runner) => {
        runner.logbookVersion = "1.3.0";
      },
      details: { module: "logbook", version: "1.3.0", supported_range: "^0.1" },
    },
    {
      name: "repository-unavailable",
      args: ["NBR-0006", "--branch", "feat/NBR-0006-sample", "--base", "main"],
      code: 4,
      errorCode: "repository-unavailable",
      configure: (_runner, env) => {
        env.NAUTILUS_CHARTS = "/missing/charts";
      },
      details: { change: "NBR-0006" },
    },
    {
      name: "not-found",
      args: ["NBR-0006", "--branch", "feat/NBR-0006-sample", "--base", "main"],
      code: 2,
      errorCode: "not-found",
      configure: (runner) => {
        const run = runner.run.bind(runner);
        runner.run = (command, args) =>
          command === process.execPath && args[0]?.endsWith("/charts.js") && args[1] === "show"
            ? {
                code: 2,
                stdout: JSON.stringify({
                  error: { code: "not-found", message: "entry lookup failed", details: { repository: "demo" } },
                }),
                stderr: "",
              }
            : run(command, args);
      },
      details: { repository: "demo" },
    },
    {
      name: "not-in-herdr",
      args: ["NBR-0006", "--branch", "feat/NBR-0006-sample", "--base", "main"],
      code: 4,
      errorCode: "not-in-herdr",
      configure: (_runner, env) => {
        delete env.HERDR_ENV;
      },
      details: { change: "NBR-0006" },
    },
    {
      name: "change-not-found",
      args: ["NBR-0006", "--branch", "feat/NBR-0006-sample", "--base", "main"],
      code: 2,
      errorCode: "change-not-found",
      configure: (runner) => {
        runner.change.id = "NBR-0007";
      },
      details: { change: "NBR-0006" },
    },
    {
      name: "unrecorded-change-not-found",
      args: [`demo/${missingSlug}`, "--unrecorded", "--branch", "feat/missing", "--base", "main"],
      code: 2,
      errorCode: "unrecorded-change-not-found",
      details: { change: `demo/${missingSlug}` },
    },
  ];
  for (const item of cases) {
    await withFixture(async (fixture) => {
      const runner = new FakeRunner(fixture);
      const env = environment(fixture);
      item.configure?.(runner, env);
      const result = await runDelegateCommand(item.args, runner, env, logbookFor(runner), paneFor(runner));
      assert.equal(result.kind, "report", item.name);
      if (result.kind !== "report") return;
      assert.equal(result.code, item.code, item.name);
      assert.equal(result.report.error?.code, item.errorCode, item.name);
      for (const [key, value] of Object.entries(item.details)) {
        assert.deepEqual(result.report.error?.details[key], value, `${item.name}: ${key}`);
      }
    });
  }
});

test("stops with a clear error when the required Logbook is missing", async () => {
  await withFixture(async (fixture) => {
    const runner = new FakeRunner(fixture);
    const env = environment(fixture);
    env.NAUTILUS_LOGBOOK = join(fixture.root, "missing-logbook");
    const result = await delegate(options(), dependencies(fixture, runner, env));
    assert.equal(result.ok, false);
    assert.equal(result.error?.code, "logbook-unavailable");
    assert.equal(result.error?.category, "external");
    assert.match(result.message, /Logbook is required but was not found/);
    assert.equal(callsAfterBranchCheck(runner).length, 0);
  });
});

test("checks approval for spec, plan, and tasks before continuing", async () => {
  await withFixture(async (fixture) => {
    for (const name of ["spec", "plan", "tasks"] as const) {
      const runner = new FakeRunner(fixture);
      runner.change.documents[name].status = "draft";
      const result = await delegate(options(), dependencies(fixture, runner));
      assert.equal(result.ok, false);
      assert.equal(result.error?.code, "not-approved");
      assert.deepEqual(result.error?.details.documents, [name]);
      assert.match(result.message, new RegExp(`${name}\\.md must be approved`));
      assert.equal(
        callsAfterBranchCheck(runner).some((call) => call.command === "git"),
        false,
      );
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

    const { code, output } = await captureStderr(() =>
      main(
        ["delegate", "NBR-0006", "--branch", "feat/NBR-0006-sample", "--base", "main"],
        runner,
        environment(fixture),
        logbookFor(runner),
        paneFor(runner),
      ),
    );

    assert.equal(code, 3);
    assert.ok(output.startsWith(`${BLOCKED_MESSAGE}\n`), output);
    assert.deepEqual(
      logbookFor(runner).calls.map(({ operation }) => operation),
      ["show"],
    );
    assert.equal(
      logbookFor(runner).calls.some((call) => call.operation === "record"),
      false,
    );
    assert.equal(preparedPane(runner), false);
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
    resumeExisting(runner);

    const { code, output } = await captureStdout(() =>
      main(
        ["delegate", "NBR-0006", "--branch", "feat/NBR-0006-sample", "--base", "main", "--resume", "--json"],
        runner,
        environment(fixture),
        logbookFor(runner),
        paneFor(runner),
      ),
    );

    assert.equal(code, 3);
    const report = JSON.parse(output) as {
      error: { code: string; message: string; details: { blocked_by: unknown[]; change: string; branch: string } };
    };
    assert.deepEqual(Object.keys(report), ["error"]);
    assert.equal(report.error.code, "prerequisites-open");
    assert.equal(report.error.message, BLOCKED_MESSAGE);
    assert.equal(report.error.details.change, "NBR-0006");
    assert.equal(report.error.details.branch, "feat/NBR-0006-sample");
    assert.deepEqual(report.error.details.blocked_by, BLOCKED_BY);
    assert.equal(
      logbookFor(runner).calls.some((call) => call.operation === "record"),
      false,
    );
    assert.equal(preparedPane(runner), false);
  });
});

test("refuses a ticket mismatch before claiming or calling Herdr", async () => {
  await withFixture(async (fixture) => {
    const runner = new FakeRunner(fixture);
    const changeId = "ABC-0049";
    runner.change.id = changeId;
    runner.change.ticket = "XYZ-77";
    runner.resolvedTicketKey = "ABC";

    const result = await delegate(options({ changeId, branch: "feat/ABC-0049-sample" }), dependencies(fixture, runner));

    assert.equal(result.ok, false);
    assert.equal(result.error?.code, "ticket-mismatch");
    assert.equal(result.message, "ticket XYZ-77 does not match ticket key ABC; expected ABC-<number>");
    assert.deepEqual(
      logbookFor(runner).calls.map(({ operation }) => operation),
      ["show", "document"],
    );
    assert.equal(
      logbookFor(runner).calls.some((call) => call.operation === "claim" || call.operation === "record"),
      false,
    );
    assert.equal(
      runner.calls.some((call) => call.command === "git" && call.args.includes("remote")),
      false,
    );
    assert.equal(preparedPane(runner), false);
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
      assert.equal(preparedPane(runner), true);
    });
  }
});

test("uses the change ID and Logbook repository for lookups and the Herdr name", async () => {
  await withFixture(async (fixture) => {
    const runner = new FakeRunner(fixture);
    const result = await delegate(options({ timeoutMs: 120_000 }), dependencies(fixture, runner));
    assert.equal(result.ok, true, result.message);

    assert.deepEqual(
      logbookFor(runner).calls.map(({ operation }) => operation),
      ["show", "document", "claim"],
    );
    const chartsShow = runner.calls.find(
      (call) => call.command === process.execPath && call.args[0]?.endsWith("/charts.js"),
    );
    assert.deepEqual(chartsShow?.args, [join(fixture.charts, "bin", "charts.js"), "show", "demo", "--json"]);
    assert.equal(paneFor(runner).prepared[0].herdrName, "nbr-0006");
  });
});

test("stops when the Logbook record has no repository", async () => {
  await withFixture(async (fixture) => {
    const runner = new FakeRunner(fixture);
    const logbook = logbookFor(runner);
    logbook.failures.show = "Logbook show returned no repository";
    const result = await delegate(options(), dependencies(fixture, runner));
    assert.equal(result.ok, false);
    assert.equal(result.error?.code, "external");
    assert.equal(result.message, "Logbook show returned no repository. Nothing was delegated.");
    assert.equal(
      runner.calls.some((call) => call.command === process.execPath && call.args[0]?.endsWith("/charts.js")),
      false,
    );
    assert.equal(preparedPane(runner), false);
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
    assert.equal(
      logbook.calls.some((call) => call.operation === "record"),
      false,
    );
    assert.equal(
      runner.calls.some(
        (call) => call.command === "git" && call.args[0] === "-C" && call.args[1] === join(fixture.logbook, "changes"),
      ),
      false,
    );
  });
});

test("delegate accepts copilot on Herdr TUI and refuses a Copilot model before the claim", async () => {
  await withFixture(async (fixture) => {
    const runner = new FakeRunner(fixture);
    const accepted = await runDelegateCommand(
      ["NBR-0006", "--branch", "feat/NBR-0006-sample", "--base", "main", "--harness-type", "copilot"],
      runner,
      environment(fixture),
      logbookFor(runner),
      paneFor(runner),
    );
    assert.equal(accepted.kind, "report");
    if (accepted.kind !== "report") return;
    assert.equal(accepted.code, 0, accepted.report.message);
    assert.equal(accepted.report.agent, "copilot");
    assert.equal(paneFor(runner).prepared[0]?.harnessType, "copilot");
  });
  await withFixture(async (fixture) => {
    const configHome = join(fixture.root, "config");
    await mkdir(join(configHome, "nautilus-bridge"), { recursive: true });
    await writeFile(
      join(configHome, "nautilus-bridge", "harness-models.json"),
      JSON.stringify({ pi: [], copilot: ["gpt-x"] }),
    );
    const runner = new FakeRunner(fixture);
    const refused = await runDelegateCommand(
      [
        "NBR-0006",
        "--branch",
        "feat/NBR-0006-sample",
        "--base",
        "main",
        "--harness-type",
        "copilot",
        "--model",
        "gpt-x",
      ],
      runner,
      { ...environment(fixture), XDG_CONFIG_HOME: configHome },
      logbookFor(runner),
      paneFor(runner),
    );
    assert.equal(refused.kind, "report");
    if (refused.kind !== "report") return;
    assert.equal(refused.code, 3);
    assert.match(refused.report.message, /Harness models need herdr-core/);
    assert.equal(refused.report.claimed, false);
    assert.equal(
      logbookFor(runner).calls.some((call) => call.operation === "claim"),
      false,
    );
  });
});

function harnessCheckCalls(runner: FakeRunner): FakeRunner["calls"] {
  return runner.calls
    .filter(
      ({ command }) => command === "/opt/bin/pi" || command === "/opt/bin/claude" || command === "/opt/bin/copilot",
    )
    .map(({ command, args }) => ({ command: basename(command), args }));
}

test("a harness that is not on PATH stops a delegation before the claim", async () => {
  await withFixture(async (fixture) => {
    const runner = new FakeRunner(fixture);
    runner.missingHarnesses.add("claude");

    const { code, output } = await captureStdout(() =>
      main(
        [
          "delegate",
          "NBR-0006",
          "--branch",
          "feat/NBR-0006-sample",
          "--base",
          "main",
          "--harness-type",
          "claude",
          "--json",
        ],
        runner,
        environment(fixture),
        logbookFor(runner),
        paneFor(runner),
      ),
    );

    assert.equal(code, 4);
    const error = JSON.parse(output).error;
    assert.equal(error.code, "external");
    assert.equal(error.details.claimed, false);
    assert.equal(
      error.message,
      "Claude is not on this machine's PATH (command -v claude finds nothing). Install it or add it to PATH, then try again. Nothing was delegated.",
    );
    const result = await delegate(
      options({ harnessType: "claude", harnessTypeGiven: true }),
      dependencies(fixture, runner),
    );
    assert.equal(result.claimed, false);
    assert.equal(
      result.message,
      "Claude is not on this machine's PATH (command -v claude finds nothing). Install it or add it to PATH, then try again. Nothing was delegated.",
    );
    assert.equal(
      logbookFor(runner).calls.some((call) => call.operation === "claim"),
      false,
    );
    assert.equal(preparedPane(runner), false);
    assert.deepEqual(harnessCheckCalls(runner), []);
  });
});

test("delegate rejects unknown recorded models and refuses models on Herdr TUI before claim", async () => {
  await withFixture(async (fixture) => {
    const runner = new FakeRunner(fixture);
    runner.change.harness_type = "pi";
    runner.change.harness_model = "x/y";
    const result = await runDelegateCommand(
      ["NBR-0006", "--branch", "feat/NBR-0006-sample", "--base", "main"],
      runner,
      environment(fixture),
      logbookFor(runner),
      paneFor(runner),
    );

    assert.equal(result.kind, "report");
    if (result.kind !== "report") return;
    assert.equal(result.code, 1);
    assert.equal(result.report.error?.code, "usage");
    assert.match(result.report.message, /unknown harness model x\/y for pi.*Valid models: default/);
    assert.equal(result.report.claimed, false);
    assert.equal(
      logbookFor(runner).calls.some((call) => call.operation === "claim"),
      false,
    );
  });
  await withFixture(async (fixture) => {
    const runner = new FakeRunner(fixture);
    const result = await runDelegateCommand(
      ["NBR-0006", "--branch", "feat/NBR-0006-sample", "--base", "main", "--harness-type", "claude", "--model", "opus"],
      runner,
      environment(fixture),
      logbookFor(runner),
      paneFor(runner),
    );

    assert.equal(result.kind, "report");
    if (result.kind !== "report") return;
    assert.equal(result.code, 3);
    assert.equal(result.report.error?.code, "refused");
    assert.match(result.report.message, /Harness models need herdr-core/);
    assert.equal(result.report.claimed, false);
    assert.equal(
      logbookFor(runner).calls.some((call) => call.operation === "claim"),
      false,
    );
  });
});

test("delegate accepts the default model on Herdr TUI", async () => {
  await withFixture(async (fixture) => {
    const runner = new FakeRunner(fixture);
    const result = await runDelegateCommand(
      ["NBR-0006", "--branch", "feat/NBR-0006-sample", "--base", "main", "--model", "default"],
      runner,
      environment(fixture),
      logbookFor(runner),
      paneFor(runner),
    );

    assert.equal(result.kind, "report");
    if (result.kind !== "report") return;
    assert.equal(result.code, 0, result.report.message);
    assert.equal(result.report.ok, true);
    assert.equal(preparedPane(runner), true);
  });
});

test("recorded model and --model override reach the herdr-core pane", async () => {
  for (const [given, expected] of [
    [undefined, "opus"],
    ["sonnet", "sonnet"],
  ] as const) {
    await withFixture(async (fixture) => {
      const runner = new FakeRunner(fixture);
      runner.change.harness_type = "claude";
      runner.change.harness_model = "opus";
      const deps = dependencies(fixture, runner);
      deps.backend = "hc";

      const result = await delegate(options({ model: given }), deps);

      assert.equal(result.ok, true, result.message);
      assert.equal(result.agent, "claude");
      assert.equal((paneFor(runner).prepared[0] as PrepareOptions & { model?: string }).model, expected);
    });
  }
});

test("a Pi without a model stops a delegation and a resume before the claim", async () => {
  for (const resume of [false, true]) {
    await withFixture(async (fixture) => {
      const runner = new FakeRunner(fixture);
      runner.piModels = { code: 0, stdout: "No models available\n", stderr: "" };
      if (resume) resumeExisting(runner, "pi");

      const result = await delegate(options({ resume }), dependencies(fixture, runner));

      assert.equal(result.ok, false);
      assert.equal(result.claimed, false);
      assert.equal(result.error?.code, "external");
      assert.match(result.message, /^Pi has no model on this machine .*\/login.* Nothing was delegated\.$/);
      assert.equal(
        logbookFor(runner).calls.some((call) => call.operation === "claim"),
        false,
      );
      assert.equal(preparedPane(runner), false);
      assert.deepEqual(
        harnessCheckCalls(runner).map(({ args }) => args),
        [["--list-models"]],
      );
    });
  }
});

test("a Claude that is not logged in stops a delegation before the claim", async () => {
  const answers = [
    { code: 0, stdout: JSON.stringify({ loggedIn: false }), stderr: "" },
    { code: 1, stdout: "", stderr: "Not logged in" },
  ];
  for (const answer of answers) {
    await withFixture(async (fixture) => {
      const runner = new FakeRunner(fixture);
      runner.claudeStatus = answer;

      const result = await delegate(
        options({ harnessType: "claude", harnessTypeGiven: true }),
        dependencies(fixture, runner),
      );

      assert.equal(result.ok, false);
      assert.equal(result.claimed, false);
      assert.equal(result.agent, "claude");
      assert.match(
        result.message,
        /^Claude is not logged in on this machine .*claude auth login.* Nothing was delegated\.$/,
      );
      assert.equal(
        logbookFor(runner).calls.some((call) => call.operation === "claim"),
        false,
      );
      assert.equal(preparedPane(runner), false);
    });
  }
});

test("a resume checks the harness its existing agent names, unless --harness-type is given", async () => {
  await withFixture(async (fixture) => {
    const runner = new FakeRunner(fixture);
    runner.piModels = { code: 0, stdout: "No models available\n", stderr: "" };
    resumeExisting(runner, "claude");
    paneFor(runner).existingAgent = "claude";

    const result = await delegate(options({ resume: true }), dependencies(fixture, runner));

    assert.equal(result.ok, true, result.message);
    assert.deepEqual(paneFor(runner).harnessLookups, [
      { repositoryPath: resolve(fixture.repository), branch: "feat/NBR-0006-sample", changeId: "NBR-0006" },
    ]);
    assert.deepEqual(
      harnessCheckCalls(runner).map(({ command }) => command),
      ["claude"],
    );
  });
  await withFixture(async (fixture) => {
    const runner = new FakeRunner(fixture);
    runner.claudeStatus = { code: 0, stdout: JSON.stringify({ loggedIn: false }), stderr: "" };
    resumeExisting(runner, "pi");
    paneFor(runner).existingAgent = "claude";

    const result = await delegate(options({ resume: true, harnessTypeGiven: true }), dependencies(fixture, runner));

    assert.equal(result.ok, true, result.message);
    assert.deepEqual(paneFor(runner).harnessLookups, [
      {
        repositoryPath: resolve(fixture.repository),
        branch: "feat/NBR-0006-sample",
        changeId: "NBR-0006",
      },
    ]);
    assert.deepEqual(
      harnessCheckCalls(runner).map(({ command }) => command),
      ["pi"],
    );
  });
});

test("a resume without --harness-type and without a live agent uses the recorded harness type", async () => {
  await withFixture(async (fixture) => {
    const runner = new FakeRunner(fixture);
    runner.change.harness_type = "claude";
    runner.piModels = { code: 0, stdout: "No models available\n", stderr: "" };
    paneFor(runner).mode = "resumed";

    const result = await delegate(options({ resume: true }), dependencies(fixture, runner));

    assert.equal(result.ok, true, result.message);
    assert.equal(result.agent, "claude");
    assert.deepEqual(
      harnessCheckCalls(runner).map(({ command }) => command),
      ["claude"],
    );
    assert.equal(paneFor(runner).prepared[0].harnessType, "claude");
    assert.equal(paneFor(runner).prepared[0].harnessTypeGiven, false);
  });
});

test("a live agent wins over the recorded harness type, and Pi stays the default without either", async () => {
  await withFixture(async (fixture) => {
    const runner = new FakeRunner(fixture);
    runner.change.harness_type = "claude";
    resumeExisting(runner, "pi");
    paneFor(runner).existingAgent = "pi";

    const result = await delegate(options({ resume: true }), dependencies(fixture, runner));

    assert.equal(result.ok, true, result.message);
    assert.equal(result.agent, "pi");
    assert.deepEqual(
      harnessCheckCalls(runner).map(({ command }) => command),
      ["pi"],
    );
    assert.equal(paneFor(runner).prepared[0].harnessType, "pi");
  });
  await withFixture(async (fixture) => {
    const runner = new FakeRunner(fixture);
    runner.change.harness_type = null;
    paneFor(runner).mode = "resumed";

    const result = await delegate(options({ resume: true }), dependencies(fixture, runner));

    assert.equal(result.ok, true, result.message);
    assert.deepEqual(
      harnessCheckCalls(runner).map(({ command }) => command),
      ["pi"],
    );
    assert.equal(paneFor(runner).prepared[0].harnessType, "pi");
  });
  await withFixture(async (fixture) => {
    await seedUnrecorded(fixture);
    const { runner, deps } = unrecordedSetup(fixture);
    runner.change.harness_type = "claude";
    paneFor(runner).mode = "resumed";

    const result = await delegate(unrecordedOptions({ resume: true }), deps);

    assert.equal(result.ok, true, result.message);
    assert.deepEqual(
      harnessCheckCalls(runner).map(({ command }) => command),
      ["pi"],
    );
    assert.equal(paneFor(runner).prepared[0].harnessType, "pi");
  });
});

test("--harness-type wins over the recorded harness type on a resume", async () => {
  await withFixture(async (fixture) => {
    const runner = new FakeRunner(fixture);
    runner.change.harness_type = "claude";
    paneFor(runner).mode = "resumed";

    const result = await delegate(
      options({ resume: true, harnessType: "pi", harnessTypeGiven: true }),
      dependencies(fixture, runner),
    );

    assert.equal(result.ok, true, result.message);
    assert.deepEqual(paneFor(runner).harnessLookups, [
      {
        repositoryPath: resolve(fixture.repository),
        branch: "feat/NBR-0006-sample",
        changeId: "NBR-0006",
      },
    ]);
    assert.deepEqual(
      harnessCheckCalls(runner).map(({ command }) => command),
      ["pi"],
    );
    assert.equal(paneFor(runner).prepared[0].harnessType, "pi");
  });
});

test("a resume stops before the claim when the Logbook cannot be read or records an unknown harness type", async () => {
  await withFixture(async (fixture) => {
    const runner = new FakeRunner(fixture);
    logbookFor(runner).failures.show = "Logbook show failed: volume unreachable";

    const result = await delegate(options({ resume: true }), dependencies(fixture, runner));

    assert.equal(result.ok, false);
    assert.equal(result.claimed, false);
    assert.equal(result.message, "Logbook show failed: volume unreachable. Nothing was delegated.");
    assert.deepEqual(harnessCheckCalls(runner), []);
    assert.equal(preparedPane(runner), false);
  });
  await withFixture(async (fixture) => {
    const runner = new FakeRunner(fixture);
    runner.change.harness_type = "codex";

    const result = await delegate(options({ resume: true }), dependencies(fixture, runner));

    assert.equal(result.ok, false);
    assert.equal(result.error?.code, "usage");
    assert.equal(
      result.message,
      "The recorded harness type 'codex' is not one of: pi, claude, copilot. Pass --harness-type. Nothing was delegated.",
    );
    assert.deepEqual(harnessCheckCalls(runner), []);
    assert.equal(
      logbookFor(runner).calls.some((call) => call.operation === "claim"),
      false,
    );
  });
});

test("a passing harness check runs once, before the claim, and delegation proceeds", async () => {
  await withFixture(async (fixture) => {
    const runner = new FakeRunner(fixture);
    const logbook = logbookFor(runner);
    assertClaimBeforeHerdr(logbook, runner);
    const claim = logbook.claim.bind(logbook);
    logbook.claim = async (...args) => {
      assert.equal(harnessCheckCalls(runner).length, 1);
      return claim(...args);
    };

    const result = await delegate(options(), dependencies(fixture, runner));

    assert.equal(result.ok, true, result.message);
    assert.equal(result.outcome, "delegated");
    assert.equal(sentPrompts(runner).length, 1);
    assert.equal(harnessCheckCalls(runner).length, 1);
  });
});

test("fetches the remote base before the claim and uses it only for the worktree and constitution check", async () => {
  await withFixture(async (fixture) => {
    const runner = new FakeRunner(fixture);
    runner.origin = "https://github.com/example/demo.git";
    runner.remoteBranchCode = 0;
    const logbook = logbookFor(runner);
    const claim = logbook.claim.bind(logbook);
    let callsAtClaim = -1;
    logbook.claim = async (...args) => {
      callsAtClaim = runner.calls.length;
      return claim(...args);
    };

    const result = await delegate(options(), dependencies(fixture, runner));

    assert.equal(result.ok, true, result.message);
    assert.equal(result.base, "main");
    const lsRemoteIndex = runner.calls.findIndex(({ command, args }) => command === "git" && args[2] === "ls-remote");
    const fetchIndex = runner.calls.findIndex(({ command, args }) => command === "git" && args[2] === "fetch");
    const constitution = runner.calls.find(({ command, args }) => command === "git" && args[2] === "cat-file");
    assert.ok(lsRemoteIndex >= 0 && lsRemoteIndex < fetchIndex);
    assert.ok(fetchIndex < callsAtClaim, "fetch must finish before the Logbook claim");
    assert.deepEqual(constitution?.args, ["-C", fixture.repository, "cat-file", "-e", "origin/main:CONSTITUTION.md"]);
    assert.equal(paneFor(runner).prepared[0].base, "origin/main");
    assert.ok(
      sentPrompts(runner)[0].includes(
        "`gh pr create --draft --base main --head feat/NBR-0006-sample --label nautilus --assignee @me`",
      ),
    );
  });
});

test("fast-forwards the default branch after the claim and before preparing a worktree", async () => {
  await withFixture(async (fixture) => {
    const runner = new FakeRunner(fixture);
    runner.origin = "https://github.com/example/demo.git";
    runner.defaultBranch = "main";
    runner.remoteBranchCode = 0;
    runner.localDefaultSha = "old-main";
    runner.remoteDefaultSha = "new-main";
    const logbook = logbookFor(runner);
    const claim = logbook.claim.bind(logbook);
    let callsAtClaim = -1;
    logbook.claim = async (...args) => {
      callsAtClaim = runner.calls.length;
      return claim(...args);
    };
    const pane = paneFor(runner);
    const prepare = pane.prepare.bind(pane);
    let callsAtPrepare = -1;
    pane.prepare = async (request) => {
      callsAtPrepare = runner.calls.length;
      return prepare(request);
    };

    const result = await delegate(options(), dependencies(fixture, runner));

    assert.equal(result.ok, true, result.message);
    const updateIndex = runner.calls.findIndex(({ command, args }) => command === "git" && args[2] === "update-ref");
    assert.ok(updateIndex > callsAtClaim && updateIndex < callsAtPrepare);
    assert.equal(result.default_branch_warning, undefined);
    assert.equal(result.warnings?.some((warning) => warning.startsWith("kept local main:")) ?? false, false);
  });
});

test("fetches the default branch once when the base differs, and does not fetch it twice when equal", async () => {
  for (const [base, expectedMainFetches] of [
    ["feature-x", 1],
    ["main", 1],
  ] as const) {
    await withFixture(async (fixture) => {
      const runner = new FakeRunner(fixture);
      runner.origin = "https://github.com/example/demo.git";
      runner.defaultBranch = "main";
      runner.remoteBranchCode = 0;
      const logbook = logbookFor(runner);
      const claim = logbook.claim.bind(logbook);
      let callsAtClaim = -1;
      logbook.claim = async (...args) => {
        callsAtClaim = runner.calls.length;
        return claim(...args);
      };
      const pane = paneFor(runner);
      const prepare = pane.prepare.bind(pane);
      let callsAtPrepare = -1;
      pane.prepare = async (request) => {
        callsAtPrepare = runner.calls.length;
        return prepare(request);
      };

      const result = await delegate(options({ base }), dependencies(fixture, runner));

      assert.equal(result.ok, true, result.message);
      const mainLookups = runner.calls.filter(
        ({ command, args }) => command === "git" && args[2] === "ls-remote" && args.at(-1) === "refs/heads/main",
      );
      const mainFetches = runner.calls.filter(
        ({ command, args }) =>
          command === "git" && args[2] === "fetch" && args.at(-1) === "refs/heads/main:refs/remotes/origin/main",
      );
      assert.equal(mainLookups.length, expectedMainFetches);
      assert.equal(mainFetches.length, expectedMainFetches);
      if (base === "feature-x") {
        assert.ok(mainLookups[0].args && runner.calls.indexOf(mainLookups[0]) > callsAtClaim);
        assert.ok(runner.calls.indexOf(mainFetches[0]) < callsAtPrepare);
      } else {
        assert.ok(runner.calls.indexOf(mainFetches[0]) < callsAtClaim);
        assert.equal(
          runner.calls
            .slice(callsAtClaim, callsAtPrepare)
            .some(({ args }) => args[2] === "fetch" || args[2] === "ls-remote"),
          false,
        );
      }
    });
  }
});

test("a resume does not update or fetch the default branch after its claim", async () => {
  await withFixture(async (fixture) => {
    const runner = new FakeRunner(fixture);
    runner.origin = "https://github.com/example/demo.git";
    runner.defaultBranch = "main";
    runner.remoteBranchCode = 0;
    resumeExisting(runner);
    const logbook = logbookFor(runner);
    const claim = logbook.claim.bind(logbook);
    let callsAtClaim = -1;
    logbook.claim = async (...args) => {
      callsAtClaim = runner.calls.length;
      return claim(...args);
    };

    const result = await delegate(options({ resume: true }), dependencies(fixture, runner));

    assert.equal(result.ok, true, result.message);
    const afterClaim = runner.calls.slice(callsAtClaim);
    assert.equal(
      afterClaim.some(
        ({ command, args }) =>
          command === "git" && ["ls-remote", "fetch", "merge-base", "worktree", "update-ref"].includes(args[2]),
      ),
      false,
    );
  });
});

test("reports a default-branch warning in text and JSON on every delegation", async () => {
  await withFixture(async (fixture) => {
    const runner = new FakeRunner(fixture);
    runner.origin = "https://github.com/example/demo.git";
    runner.defaultBranch = "main";
    runner.remoteBranchCode = 2;
    const args = ["NBR-0006", "--branch", "feat/NBR-0006-sample", "--base", "feature-x"];
    const json = await captureStdout(() =>
      main(["delegate", ...args, "--json"], runner, environment(fixture), logbookFor(runner), paneFor(runner)),
    );
    assert.equal(json.code, 0);
    const report = JSON.parse(json.output) as { default_branch_warning?: string; warnings?: string[] };
    assert.equal(report.default_branch_warning, "kept local main: origin has no branch main");
    assert.equal(report.warnings?.filter((warning) => warning === report.default_branch_warning).length, 1);

    const text = await captureStdout(() =>
      main(["delegate", ...args], runner, environment(fixture), logbookFor(runner), paneFor(runner)),
    );
    assert.equal(text.code, 0);
    assert.equal((text.output.match(/^warning: kept local main: origin has no branch main$/gm) ?? []).length, 1);
  });
});

test("does not fetch without origin and uses the given base", async () => {
  await withFixture(async (fixture) => {
    const runner = new FakeRunner(fixture);
    const result = await delegate(options(), dependencies(fixture, runner));

    assert.equal(result.ok, true, result.message);
    assert.equal(
      runner.calls.some(({ command, args }) => command === "git" && ["ls-remote", "fetch"].includes(args[2])),
      false,
    );
    const constitution = runner.calls.find(({ command, args }) => command === "git" && args[2] === "cat-file");
    assert.deepEqual(constitution?.args, ["-C", fixture.repository, "cat-file", "-e", "main:CONSTITUTION.md"]);
    assert.equal(paneFor(runner).prepared[0].base, "main");
  });
});

test("keeps the given base when origin has no matching branch", async () => {
  await withFixture(async (fixture) => {
    const runner = new FakeRunner(fixture);
    runner.origin = "https://github.com/example/demo.git";
    runner.remoteBranchCode = 2;
    const result = await delegate(options(), dependencies(fixture, runner));

    assert.equal(result.ok, true, result.message);
    assert.equal(
      runner.calls.some(({ command, args }) => command === "git" && args[2] === "fetch"),
      false,
    );
    assert.equal(paneFor(runner).prepared[0].base, "main");
    assert.doesNotMatch(result.message, /Could not fetch/);
  });
});

test("a failed base lookup uses the external exit code before claiming or preparing the agent", async () => {
  const failures = [
    { lookup: "ls-remote", code: 128, stderr: "fatal: remote unavailable" },
    { lookup: "fetch", code: 128, stderr: "fatal: fetch refused" },
  ] as const;
  for (const failure of failures) {
    await withFixture(async (fixture) => {
      const runner = new FakeRunner(fixture);
      runner.origin = "https://github.com/example/demo.git";
      runner.remoteBranchCode = 0;
      if (failure.lookup === "ls-remote") {
        runner.remoteBranchCode = failure.code;
        runner.remoteBranchError = failure.stderr;
      } else {
        runner.fetchResult = { code: failure.code, stdout: "", stderr: failure.stderr };
      }
      const logbook = logbookFor(runner);
      const { code, output } = await captureStderr(() =>
        main(
          ["delegate", "NBR-0006", "--branch", "feat/NBR-0006-sample", "--base", "main"],
          runner,
          environment(fixture),
          logbook,
          paneFor(runner),
        ),
      );

      assert.equal(code, 4);
      assert.ok(
        output.includes(`Could not fetch main from origin in ${fixture.repository}: ${failure.stderr}`),
        output,
      );
      assert.equal(
        logbook.calls.some(({ operation }) => operation === "claim"),
        false,
      );
      assert.equal(preparedPane(runner), false);
    });
  }
});

test("refuses an existing worktree before claiming or preparing a new delegation", async () => {
  await withFixture(async (fixture) => {
    const runner = new FakeRunner(fixture);
    const logbook = logbookFor(runner);
    const pane = paneFor(runner);
    pane.existingWorktreePath = fixture.worktree;

    const { code, output } = await captureStdout(() =>
      main(
        ["delegate", "NBR-0006", "--branch", "feat/NBR-0006-sample", "--base", "main", "--json"],
        runner,
        environment(fixture),
        logbook,
        pane,
      ),
    );

    assert.equal(code, 3);
    const report = JSON.parse(output) as { error: { code: string; message: string; details: Record<string, unknown> } };
    const resumeCommand = "bridge delegate NBR-0006 --resume --branch feat/NBR-0006-sample --base main";
    assert.equal(report.error.code, "worktree-exists");
    assert.equal(
      report.error.message,
      `A worktree for feat/NBR-0006-sample exists at ${fixture.worktree}. Resume with ${resumeCommand}.`,
    );
    assert.equal(report.error.details.worktree, fixture.worktree);
    assert.equal(report.error.details.resume_command, resumeCommand);
    assert.equal(report.error.details.claimed, false);
    assert.deepEqual(pane.worktreeLookups, [{ repositoryPath: fixture.repository, branch: "feat/NBR-0006-sample" }]);
    assert.equal(
      logbook.calls.some(({ operation }) => operation === "claim" || operation === "record"),
      false,
    );
    assert.equal(
      runner.calls.some(({ command }) => command === "herdr" || command === "hc"),
      false,
    );
    assert.equal(preparedPane(runner), false);
    assert.deepEqual(sentPrompts(runner), []);
  });
});

test("the worktree-exists resume command names the harness type when it is known", async () => {
  const cases: Array<{ args: string[]; recorded: string | null; suffix: string }> = [
    { args: ["--harness-type", "claude"], recorded: null, suffix: " --harness-type claude" },
    { args: [], recorded: "claude", suffix: " --harness-type claude" },
    { args: ["--harness-type", "pi"], recorded: "claude", suffix: " --harness-type pi" },
    { args: [], recorded: null, suffix: "" },
  ];
  for (const { args, recorded, suffix } of cases) {
    await withFixture(async (fixture) => {
      const runner = new FakeRunner(fixture);
      runner.change.harness_type = recorded;
      const pane = paneFor(runner);
      pane.existingWorktreePath = fixture.worktree;

      const { code, output } = await captureStdout(() =>
        main(
          ["delegate", "NBR-0006", "--branch", "feat/NBR-0006-sample", "--base", "main", ...args, "--json"],
          runner,
          environment(fixture),
          logbookFor(runner),
          pane,
        ),
      );

      assert.equal(code, 3);
      const report = JSON.parse(output) as { error: { code: string; details: Record<string, unknown> } };
      assert.equal(report.error.code, "worktree-exists");
      assert.equal(
        report.error.details.resume_command,
        `bridge delegate NBR-0006 --resume --branch feat/NBR-0006-sample --base main${suffix}`,
      );
    });
  }
});

test("does not stop with worktree-exists when resuming the same branch", async () => {
  await withFixture(async (fixture) => {
    const runner = new FakeRunner(fixture);
    const pane = paneFor(runner);
    pane.existingWorktreePath = fixture.worktree;

    const { code, output } = await captureStdout(() =>
      main(
        ["delegate", "NBR-0006", "--branch", "feat/NBR-0006-sample", "--base", "main", "--resume", "--json"],
        runner,
        environment(fixture),
        logbookFor(runner),
        pane,
      ),
    );

    assert.equal(code, 0, output);
    assert.equal(pane.worktreeLookups.length, 0);
    assert.equal(pane.prepared[0].resume, true);
  });
});

test("JSON failure details report whether the claim succeeded", async () => {
  await withFixture(async (fixture) => {
    const baseRunner = new FakeRunner(fixture);
    baseRunner.origin = "https://github.com/example/demo.git";
    baseRunner.fetchResult = { code: 128, stdout: "", stderr: "fatal: fetch refused" };
    const baseFailure = await captureStdout(() =>
      main(
        ["delegate", "NBR-0006", "--branch", "feat/NBR-0006-sample", "--base", "main", "--json"],
        baseRunner,
        environment(fixture),
        logbookFor(baseRunner),
        paneFor(baseRunner),
      ),
    );
    assert.equal(baseFailure.code, 4);
    assert.equal(JSON.parse(baseFailure.output).error.details.claimed, false);

    const claimRunner = new FakeRunner(fixture);
    claimRunner.change.claimed_by = "laptop-2";
    const claimFailure = await captureStdout(() =>
      main(
        ["delegate", "NBR-0006", "--branch", "feat/NBR-0006-sample", "--base", "main", "--json"],
        claimRunner,
        environment(fixture),
        logbookFor(claimRunner),
        paneFor(claimRunner),
      ),
    );
    assert.equal(claimFailure.code, 3);
    const refused = JSON.parse(claimFailure.output).error;
    assert.equal(refused.code, "claim-held");
    assert.equal(refused.details.claimed, false);

    const paneRunner = new FakeRunner(fixture);
    const pane = paneFor(paneRunner);
    pane.prepareFailure = { ok: false, message: "Could not create the worktree", details: {} };
    const paneFailure = await captureStdout(() =>
      main(
        ["delegate", "NBR-0006", "--branch", "feat/NBR-0006-sample", "--base", "main", "--json"],
        paneRunner,
        environment(fixture),
        logbookFor(paneRunner),
        pane,
      ),
    );
    assert.equal(paneFailure.code, 4);
    assert.equal(JSON.parse(paneFailure.output).error.details.claimed, true);
    assert.ok(logbookFor(paneRunner).calls.some(({ operation }) => operation === "claim"));
  });
});

test("a resume fetches the base before its claim", async () => {
  await withFixture(async (fixture) => {
    const runner = new FakeRunner(fixture);
    runner.origin = "https://github.com/example/demo.git";
    runner.remoteBranchCode = 0;
    resumeExisting(runner);
    const logbook = logbookFor(runner);
    const claim = logbook.claim.bind(logbook);
    let callsAtClaim = -1;
    logbook.claim = async (...args) => {
      callsAtClaim = runner.calls.length;
      return claim(...args);
    };

    const result = await delegate(options({ resume: true }), dependencies(fixture, runner));

    assert.equal(result.ok, true, result.message);
    const fetchIndex = runner.calls.findIndex(({ command, args }) => command === "git" && args[2] === "fetch");
    assert.ok(fetchIndex >= 0 && fetchIndex < callsAtClaim);
  });
});

test("delegate uses Charts 4.0.0", async () => {
  await withFixture(async (fixture) => {
    const runner = new FakeRunner(fixture);
    runner.chartsVersion = "0.1.0";
    const result = await runDelegateCommand(
      ["NBR-0006", "--branch", "feat/NBR-0006-sample", "--base", "main"],
      runner,
      environment(fixture),
      logbookFor(runner),
      paneFor(runner),
    );

    assert.equal(result.kind, "report");
    if (result.kind !== "report") return;
    assert.equal(result.code, 0, result.report.message);
    assert.ok(!result.report.warnings?.some((warning) => /Charts was skipped/.test(warning)));
    assert.ok(
      runner.calls.some(
        (call) => call.command === process.execPath && call.args[0]?.endsWith("/charts.js") && call.args[1] === "show",
      ),
    );
  });
});

test("requires --repo-path when Charts is missing", async () => {
  await withFixture(async (fixture) => {
    const runner = new FakeRunner(fixture);
    const env = environment(fixture);
    env.NAUTILUS_CHARTS = join(fixture.root, "missing-charts");
    const result = await delegate(options(), dependencies(fixture, runner, env));
    assert.equal(result.ok, false);
    assert.equal(result.error?.code, "repository-unavailable");
    assert.match(result.message, /Charts was not found/);
    assert.match(result.message, /--repo-path/);
    assert.equal(preparedPane(runner), false);
  });
});

test("uses --repo-path when Charts is missing", async () => {
  await withFixture(async (fixture) => {
    const runner = new FakeRunner(fixture);
    const env = environment(fixture);
    env.NAUTILUS_CHARTS = join(fixture.root, "missing-charts");
    const result = await delegate(options({ repoPath: fixture.repository }), dependencies(fixture, runner, env));
    assert.equal(result.ok, true, result.message);
    assert.equal(
      runner.calls.some((call) => call.command === process.execPath && call.args[0]?.endsWith("/charts.js")),
      false,
    );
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
    const result = await delegate(
      options({ repoPath: join(fixture.root, "not-a-folder") }),
      dependencies(fixture, runner),
    );
    assert.equal(result.ok, false);
    assert.equal(result.error?.code, "repository-unavailable");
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
    assert.equal(result.error?.code, "repository-unavailable");
    assert.match(result.message, /not a Git worktree/);
  });
});

test("stops when Charts and --repo-path cannot provide a repository", async () => {
  await withFixture(async (fixture) => {
    const runner = new FakeRunner(fixture);
    runner.chartStatus = "not configured";
    const result = await delegate(options(), dependencies(fixture, runner));
    assert.equal(result.ok, false);
    assert.equal(result.error?.code, "repository-unavailable");
    assert.match(result.message, /Pass --repo-path/);
  });
});

// Whether the runner saw a Herdr call or a Git fetch of the base.
function calledHerdr(runner: FakeRunner): boolean {
  return runner.calls.some(({ command }) => command === "herdr");
}

function fetchedBase(runner: FakeRunner): boolean {
  return runner.calls.some(({ command, args }) => command === "git" && ["ls-remote", "fetch"].includes(args[2]));
}

test("refuses an invalid branch before any Logbook call, fetch, or Herdr call", async () => {
  for (const branch of ["bad..name", "@{-1}"]) {
    await withFixture(async (fixture) => {
      const runner = new FakeRunner(fixture);
      runner.origin = "https://github.com/example/demo.git";
      runner.invalidBranches.add("bad..name");

      const { code, output } = await captureStdout(() =>
        main(
          ["delegate", "NBR-0006", "--branch", branch, "--base", "main", "--json"],
          runner,
          environment(fixture),
          logbookFor(runner),
          paneFor(runner),
        ),
      );

      assert.equal(code, 1);
      const report = JSON.parse(output) as { error: { code: string; message: string } };
      assert.equal(report.error.code, "usage");
      assert.equal(report.error.message, `'${branch}' is not a valid Git branch name. Nothing was delegated.`);
      assert.deepEqual(logbookFor(runner).calls, []);
      assert.equal(fetchedBase(runner), false);
      assert.equal(preparedPane(runner), false);
    });
  }
});

test("refuses an invalid branch for an unrecorded change before any Herdr call", async () => {
  await withFixture(async (fixture) => {
    await seedUnrecorded(fixture);
    const { runner, deps, logbook } = unrecordedSetup(fixture);
    runner.invalidBranches.add("bad..name");

    const result = await delegate(unrecordedOptions({ branch: "bad..name" }), deps);

    assert.equal(result.ok, false);
    assert.equal(result.error?.code, "usage");
    assert.equal(result.message, "'bad..name' is not a valid Git branch name. Nothing was delegated.");
    assert.deepEqual(logbook.calls, []);
    assert.equal(preparedPane(runner), false);
  });
});

test("a watcher delegation with an invalid recorded branch fails with usage before Herdr", async () => {
  await withFixture(async (fixture) => {
    const runner = new FakeRunner(fixture);
    runner.invalidBranches.add("bad..name");

    const result = await delegateQueued(
      { changeId: "NBR-0006", branch: "bad..name", base: "main", harnessType: "pi", repoPath: fixture.repository },
      logbookFor(runner),
      { runner, environment: environment(fixture), homeDirectory: fixture.root, runtime: fakeRuntime() },
    );

    assert.equal(result.ok, false);
    assert.equal(result.error?.code, "usage");
    assert.equal(result.code, "usage");
    assert.equal(result.claimed, false);
    assert.equal(result.message, "'bad..name' is not a valid Git branch name. Nothing was delegated.");
    assert.deepEqual(logbookFor(runner).calls, []);
    assert.equal(calledHerdr(runner), false);
  });
});

test("a watcher delegation uses its template text when the file is broken", async () => {
  await withFixture(async (fixture) => {
    const runner = new FakeRunner(fixture);
    const templatePath = join(fixture.root, "broken-template.md");
    const template = readFileSync(TEMPLATE, "utf8").replace("# Prompt", "# Prompt\nPinned watcher template");
    await writeFile(templatePath, "{{unknown}}\n");

    const result = await delegateQueued(
      {
        changeId: "NBR-0006",
        branch: "feat/NBR-0006-sample",
        base: "main",
        harnessType: "pi",
        repoPath: fixture.repository,
      },
      logbookFor(runner),
      {
        runner,
        environment: environment(fixture),
        homeDirectory: fixture.root,
        runtime: fakeRuntime(),
        templatePath,
        template,
        agentPane: paneFor(runner),
      },
    );

    assert.equal(result.ok, true, result.message);
    assert.ok(sentPrompts(runner)[0].includes("Pinned watcher template"));
    assert.doesNotMatch(result.message, /unknown value/);
  });
});

// The `rev-parse --verify` call that checks the base names a commit.
function baseCheckIndex(runner: FakeRunner, ref: string): number {
  return runner.calls.findIndex(
    ({ command, args }) =>
      command === "git" && args[2] === "rev-parse" && args[3] === "--verify" && args[5] === `${ref}^{commit}`,
  );
}

test("refuses a base that does not resolve, with and without --resume, before the claim", async () => {
  for (const resume of [false, true]) {
    await withFixture(async (fixture) => {
      const runner = new FakeRunner(fixture);
      runner.origin = "https://github.com/example/demo.git";
      runner.remoteBranchCode = 2;
      runner.missingRefs.add("mian");
      if (resume) resumeExisting(runner);

      const { code, output } = await captureStdout(() =>
        main(
          [
            "delegate",
            "NBR-0006",
            "--branch",
            "feat/NBR-0006-sample",
            "--base",
            "mian",
            "--json",
            ...(resume ? ["--resume"] : []),
          ],
          runner,
          environment(fixture),
          logbookFor(runner),
          paneFor(runner),
        ),
      );

      assert.equal(code, 1);
      const report = JSON.parse(output) as { error: { code: string; message: string } };
      assert.equal(report.error.code, "usage");
      assert.equal(
        report.error.message,
        `Base mian does not name a commit in ${resolve(fixture.repository)}. Nothing was delegated.`,
      );
      assert.ok(baseCheckIndex(runner, "mian") >= 0);
      assert.equal(
        logbookFor(runner).calls.some(({ operation }) => operation === "claim" || operation === "record"),
        false,
      );
      assert.equal(
        runner.calls.some(({ command, args }) => command === "git" && ["merge", "update-ref"].includes(args[2])),
        false,
      );
      assert.equal(preparedPane(runner), false);
    });
  }
});

// The message for a base that names no commit because the repository has none.
function emptyRepositoryMessage(fixture: Fixture, withOrigin: boolean): string {
  const push = withOrigin ? ", push it to origin," : "";
  return `${resolve(fixture.repository)} has no commits yet, so base main names no commit. Make a first commit on main${push} and delegate again. Nothing was delegated.`;
}

test("explains an empty repository, with and without origin and --resume, before the claim", async () => {
  for (const [withOrigin, resume] of [
    [true, false],
    [false, false],
    [true, true],
    [false, true],
  ]) {
    await withFixture(async (fixture) => {
      const runner = new FakeRunner(fixture);
      if (withOrigin) runner.origin = "https://github.com/example/demo.git";
      runner.remoteBranchCode = 2;
      runner.missingRefs.add("main");
      runner.hasCommits = false;
      if (resume) resumeExisting(runner);

      const { code, output } = await captureStdout(() =>
        main(
          [
            "delegate",
            "NBR-0006",
            "--branch",
            "feat/NBR-0006-sample",
            "--base",
            "main",
            "--json",
            ...(resume ? ["--resume"] : []),
          ],
          runner,
          environment(fixture),
          logbookFor(runner),
          paneFor(runner),
        ),
      );

      assert.equal(code, 1, `origin: ${withOrigin}, resume: ${resume}`);
      const report = JSON.parse(output) as { error: { code: string; message: string } };
      assert.equal(report.error.code, "usage");
      assert.equal(report.error.message, emptyRepositoryMessage(fixture, withOrigin));
      assert.equal(
        logbookFor(runner).calls.some(({ operation }) => operation === "claim" || operation === "record"),
        false,
      );
      assert.equal(
        runner.calls.some(({ command, args }) => command === "git" && ["merge", "update-ref"].includes(args[2])),
        false,
      );
      assert.equal(preparedPane(runner), false);
      assert.equal(calledHerdr(runner), false);
      assert.equal(
        runner.calls.some(({ command, args }) => command === "hc" && args[0] !== "--version"),
        false,
      );
    });
  }
});

test("keeps the misspelled-base message when rev-list fails", async () => {
  await withFixture(async (fixture) => {
    const runner = new FakeRunner(fixture);
    runner.origin = "https://github.com/example/demo.git";
    runner.remoteBranchCode = 2;
    runner.missingRefs.add("mian");
    runner.revListCode = 128;

    const result = await delegate(options({ base: "mian" }), dependencies(fixture, runner));

    assert.equal(result.ok, false);
    assert.equal(result.error?.code, "usage");
    assert.equal(
      result.message,
      `Base mian does not name a commit in ${resolve(fixture.repository)}. Nothing was delegated.`,
    );
  });
});

test("checks origin/<base> after the fetch and continues when the base resolves", async () => {
  await withFixture(async (fixture) => {
    const runner = new FakeRunner(fixture);
    runner.origin = "https://github.com/example/demo.git";
    const logbook = logbookFor(runner);
    let callsAtClaim = -1;
    const claim = logbook.claim.bind(logbook);
    logbook.claim = async (...args) => {
      callsAtClaim = runner.calls.length;
      return claim(...args);
    };

    const result = await delegate(options(), dependencies(fixture, runner));

    assert.equal(result.ok, true, result.message);
    const fetchIndex = runner.calls.findIndex(({ command, args }) => command === "git" && args[2] === "fetch");
    const checkIndex = baseCheckIndex(runner, "origin/main");
    assert.ok(fetchIndex >= 0 && checkIndex > fetchIndex, "the base check follows the fetch");
    assert.ok(checkIndex < callsAtClaim, "the base check comes before the claim");
  });
});

test("a watcher delegation with a base that does not resolve fails with usage before Herdr", async () => {
  await withFixture(async (fixture) => {
    const runner = new FakeRunner(fixture);
    runner.origin = "https://github.com/example/demo.git";
    runner.remoteBranchCode = 2;
    runner.missingRefs.add("mian");

    const result = await delegateQueued(
      {
        changeId: "NBR-0006",
        branch: "feat/NBR-0006-sample",
        base: "mian",
        harnessType: "pi",
        repoPath: fixture.repository,
      },
      logbookFor(runner),
      { runner, environment: environment(fixture), homeDirectory: fixture.root, runtime: fakeRuntime() },
    );

    assert.equal(result.ok, false);
    assert.equal(result.error?.code, "usage");
    assert.equal(
      result.message,
      `Base mian does not name a commit in ${resolve(fixture.repository)}. Nothing was delegated.`,
    );
    assert.equal(
      logbookFor(runner).calls.some(({ operation }) => operation === "claim"),
      false,
    );
    assert.equal(calledHerdr(runner), false);
  });
});

test("a watcher delegation in an empty repository fails with usage and the steps before Herdr", async () => {
  await withFixture(async (fixture) => {
    const runner = new FakeRunner(fixture);
    runner.origin = "https://github.com/example/demo.git";
    runner.remoteBranchCode = 2;
    runner.missingRefs.add("main");
    runner.hasCommits = false;

    const result = await delegateQueued(
      {
        changeId: "NBR-0006",
        branch: "feat/NBR-0006-sample",
        base: "main",
        harnessType: "pi",
        repoPath: fixture.repository,
      },
      logbookFor(runner),
      { runner, environment: environment(fixture), homeDirectory: fixture.root, runtime: fakeRuntime() },
    );

    assert.equal(result.ok, false);
    assert.equal(result.error?.code, "usage");
    assert.equal(result.message, emptyRepositoryMessage(fixture, true));
    assert.equal(
      logbookFor(runner).calls.some(({ operation }) => operation === "claim"),
      false,
    );
    assert.equal(calledHerdr(runner), false);
    assert.equal(preparedPane(runner), false);
  });
});

test("stops before delegation when not inside Herdr", async () => {
  await withFixture(async (fixture) => {
    const runner = new FakeRunner(fixture);
    const env = environment(fixture);
    delete env.HERDR_ENV;
    const result = await delegate(options(), dependencies(fixture, runner, env));
    assert.equal(result.ok, false);
    assert.equal(result.error?.code, "not-in-herdr");
    assert.match(result.message, /HERDR_ENV=1/);
    assert.equal(runner.calls.length, 0);
  });
});

test("an agent pane failure stops with its message and details in the report", async () => {
  await withFixture(async (fixture) => {
    const runner = new FakeRunner(fixture);
    runner.origin = "https://github.com/example/demo.git";
    logbookFor(runner).syncWarnings.claim = ["remote unreachable; saved locally"];
    paneFor(runner).prepareFailure = {
      ok: false,
      message: "The existing worktree has an agent with status 'blocked'. No prompt was sent.",
      details: { agent: "claude", workspace: "workspace-old", worktree: fixture.worktree, agent_status: "blocked" },
    };
    const result = await delegate(options({ resume: true }), dependencies(fixture, runner));
    assert.deepEqual(result, {
      ok: false,
      message: "The existing worktree has an agent with status 'blocked'. No prompt was sent.",
      error: {
        code: "external",
        category: "external",
        message: "The existing worktree has an agent with status 'blocked'. No prompt was sent.",
        details: {
          change: "NBR-0006",
          branch: "feat/NBR-0006-sample",
          base: "main",
          agent: "claude",
          claimed: true,
          warnings: ["remote unreachable; saved locally"],
          workspace: "workspace-old",
          worktree: fixture.worktree,
          agent_status: "blocked",
        },
      },
      change: "NBR-0006",
      branch: "feat/NBR-0006-sample",
      base: "main",
      agent: "claude",
      claimed: true,
      warnings: ["remote unreachable; saved locally"],
      workspace: "workspace-old",
      worktree: fixture.worktree,
      agent_status: "blocked",
    });
    assert.deepEqual(Object.keys(result), [
      "ok",
      "message",
      "error",
      "claimed",
      "change",
      "branch",
      "base",
      "agent",
      "warnings",
      "workspace",
      "worktree",
      "agent_status",
    ]);
    assert.equal(sentPrompts(runner).length, 0);
  });
});

test("an agent pane failure without details reports the requested harness type", async () => {
  await withFixture(async (fixture) => {
    const runner = new FakeRunner(fixture);
    paneFor(runner).prepareFailure = {
      ok: false,
      message: "More than one Herdr worktree uses branch feat/NBR-0006-sample.",
      details: {},
    };
    const result = await delegate(
      options({ harnessType: "claude", harnessTypeGiven: true }),
      dependencies(fixture, runner),
    );
    assert.deepEqual(result, {
      ok: false,
      message: "More than one Herdr worktree uses branch feat/NBR-0006-sample.",
      error: {
        code: "external",
        category: "external",
        message: "More than one Herdr worktree uses branch feat/NBR-0006-sample.",
        details: {
          change: "NBR-0006",
          branch: "feat/NBR-0006-sample",
          base: "main",
          agent: "claude",
          claimed: true,
          default_branch_warning: "kept local main: the repository has no origin remote",
          warnings: ["kept local main: the repository has no origin remote"],
        },
      },
      change: "NBR-0006",
      branch: "feat/NBR-0006-sample",
      base: "main",
      agent: "claude",
      claimed: true,
      default_branch_warning: "kept local main: the repository has no origin remote",
      warnings: ["kept local main: the repository has no origin remote"],
    });
  });
});

test("passes the delegation's options to the agent pane", async () => {
  await withFixture(async (fixture) => {
    const runner = new FakeRunner(fixture);
    const result = await delegate(
      options({ harnessType: "claude", harnessTypeGiven: true, resume: true, timeoutMs: 30_000 }),
      dependencies(fixture, runner),
    );
    assert.equal(result.ok, true, result.message);
    assert.deepEqual(paneFor(runner).prepared, [
      {
        repositoryPath: fixture.repository,
        branch: "feat/NBR-0006-sample",
        base: "main",
        harnessType: "claude",
        harnessTypeGiven: true,
        resume: true,
        timeoutMs: 30_000,
        herdrName: "nbr-0006",
      },
    ]);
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
    assert.equal(preparedPane(runner), false);
  });
});

test("stops on a template without a review section before any Herdr call", async () => {
  await withFixture(async (fixture) => {
    const runner = new FakeRunner(fixture);
    const templatePath = join(fixture.root, "broken-template.md");
    const template = readFileSync(TEMPLATE, "utf8").replace("# Review\n", "# Other\n");
    assert.notEqual(template, readFileSync(TEMPLATE, "utf8"));
    await writeFile(templatePath, template);
    const result = await delegate(options(), {
      ...dependencies(fixture, runner),
      templatePath,
    });

    assert.equal(result.ok, false);
    assert.match(result.message, /prompt template is missing '# Review'/);
    assert.equal(preparedPane(runner), false);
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
      assert.equal(preparedPane(runner), false);
    });
  }
});

test("resumes with the resume prompt when the agent pane resumes", async () => {
  await withFixture(async (fixture) => {
    const runner = new FakeRunner(fixture);
    resumeExisting(runner);
    const result = await delegate(options({ resume: true }), dependencies(fixture, runner));
    assert.equal(result.ok, true, result.message);
    assert.equal(result.outcome, "resumed");
    assert.equal(result.message, "Resume prompt sent.");
    assert.equal(result.workspace, "workspace-old");
    assert.equal(result.agent_status, "working");
    assert.equal(sentPrompts(runner).length, 1);
    assert.match(sentPrompts(runner)[0], /^Continue the approved change/);
    assert.match(
      sentPrompts(runner)[0],
      /tasks already started from the `Task:` trailers in `git log`, and finish the last one/,
    );
    assertWorktreePrompt(fixture, sentPrompts(runner)[0]);
    assertPlanDeviationPrompt(sentPrompts(runner)[0]);
    assertReviewWarningPrompt(sentPrompts(runner)[0]);
    assert.ok(
      sentPrompts(runner)[0].includes(
        `${process.execPath} ${join(fixture.logbook, "bin", "logbook.js")} show NBR-0006 --document spec --json`,
      ),
    );
    assert.equal(sentPrompts(runner)[0].includes(join(fixture.logbook, "changes")), false);
  });
});

test("uses the ticket scope and requires a Change trailer in delegation and resume prompts", async () => {
  for (const resume of [false, true]) {
    await withFixture(async (fixture) => {
      const runner = new FakeRunner(fixture);
      const changeId = "ABC-0049";
      runner.change.id = changeId;
      runner.change.ticket = "ABC-1234";
      runner.resolvedTicketKey = "ABC";
      if (resume) resumeExisting(runner);

      const result = await delegate(
        options({ changeId, branch: "feat/ABC-0049-sample", resume }),
        dependencies(fixture, runner),
      );
      assert.equal(result.ok, true, result.message);
      const prompt = sentPrompts(runner)[0];
      assert.ok(prompt.includes("<emoji> <type>(ABC-1234): <subject>"));
      assert.ok(prompt.includes("Every commit must include a `Change: ABC-0049` trailer after the `Task:` trailers"));
      assert.ok(prompt.includes("including when the target repository has its own commit rules."));
      assert.ok(prompt.indexOf("Change: ABC-0049") > prompt.indexOf("Task: <task-id>"));
      assert.match(prompt, /Follow the repository's commit rules if it has them\./);
    });
  }
});

test("uses the ticket as scope without Charts and keeps the change ID when no ticket exists", async () => {
  await withFixture(async (fixture) => {
    const runner = new FakeRunner(fixture);
    const changeId = "ABC-0049";
    runner.change.id = changeId;
    runner.change.ticket = "TKT-123";
    resumeExisting(runner);
    const env = environment(fixture);
    env.NAUTILUS_CHARTS = join(fixture.root, "missing-charts");

    const result = await delegate(
      options({ changeId, branch: "feat/ABC-0049-sample", resume: true, repoPath: fixture.repository }),
      dependencies(fixture, runner, env),
    );

    assert.equal(result.ok, true, result.message);
    assert.ok(sentPrompts(runner)[0].includes("<emoji> <type>(TKT-123): <subject>"));
    assert.ok(sentPrompts(runner)[0].includes("Change: ABC-0049"));
  });

  for (const resume of [false, true]) {
    await withFixture(async (fixture) => {
      const runner = new FakeRunner(fixture);
      const changeId = "ABC-0049";
      runner.change.id = changeId;
      if (resume) resumeExisting(runner);

      const result = await delegate(
        options({ changeId, branch: "feat/ABC-0049-sample", resume }),
        dependencies(fixture, runner),
      );
      assert.equal(result.ok, true, result.message);
      const prompt = sentPrompts(runner)[0];
      assert.ok(prompt.includes("<emoji> <type>(ABC-0049): <subject>"));
      assert.equal(prompt.includes("Every commit must include a `Change:"), false);
      assert.match(prompt, /Follow the repository's commit rules if it has them\./);
    });
  }
});

test("reports the agent pane's harness type on a resume", async () => {
  await withFixture(async (fixture) => {
    const runner = new FakeRunner(fixture);
    resumeExisting(runner, "claude");
    const result = await delegate(options({ resume: true }), dependencies(fixture, runner));
    assert.equal(result.ok, true, result.message);
    assert.equal(result.agent, "claude");
    assertReviewWarningPrompt(sentPrompts(runner)[0]);
  });
});

test("uses a delegation prompt when --resume is set but the agent pane delegates", async () => {
  await withFixture(async (fixture) => {
    const runner = new FakeRunner(fixture);
    const result = await delegate(options({ resume: true }), dependencies(fixture, runner));
    assert.equal(result.ok, true, result.message);
    assert.equal(result.outcome, "delegated");
    assert.match(sentPrompts(runner)[0], /^Implement the approved change/);
  });
});

test("sends one one-line delegation prompt and reports the agent pane", async () => {
  await withFixture(async (fixture) => {
    const runner = new FakeRunner(fixture);
    const result = await delegate(options(), dependencies(fixture, runner));
    assert.equal(result.ok, true, result.message);
    assert.equal(result.outcome, "delegated");
    assert.equal(result.message, "Delegation prompt sent.");
    assert.equal(result.workspace, "workspace-new");
    assert.equal(result.worktree, fixture.worktree);
    assertWorktreePrompt(fixture, sentPrompts(runner)[0]);
    assertPlanDeviationPrompt(sentPrompts(runner)[0]);
    assert.equal(result.branch, "feat/NBR-0006-sample");
    assert.equal(result.base, "main");
    assert.equal(sentPrompts(runner).length, 1);
    assert.doesNotMatch(sentPrompts(runner)[0], /\n/);
    assert.match(sentPrompts(runner)[0], /Implement the approved change/);
    assert.match(sentPrompts(runner)[0], /on branch `feat\/NBR-0006-sample` from base `main`/);
    assertRecordedDocumentCommands(sentPrompts(runner)[0], fixture.logbook, "NBR-0006");
    assertReviewWarningPrompt(sentPrompts(runner)[0]);
  });
});

test("reports the final status and workspace that the send returns", async () => {
  await withFixture(async (fixture) => {
    const runner = new FakeRunner(fixture);
    paneFor(runner).sendResult = { ok: true, status: "done", workspace: "workspace-moved" };
    const result = await delegate(options(), dependencies(fixture, runner));
    assert.equal(result.ok, true, result.message);
    assert.equal(result.agent_status, "done");
    assert.equal(result.workspace, "workspace-moved");
  });
});

test("a refused send stops with its message and details in the report", async () => {
  await withFixture(async (fixture) => {
    const runner = new FakeRunner(fixture);
    paneFor(runner).sendResult = {
      ok: false,
      message: "Could not send the prompt. The failed send was not retried: send failed",
      details: { workspace: "workspace-new", worktree: fixture.worktree, agent_status: "idle" },
    };
    const result = await delegate(options(), dependencies(fixture, runner));
    assert.deepEqual(result, {
      ok: false,
      message: "Could not send the prompt. The failed send was not retried: send failed",
      error: {
        code: "external",
        category: "external",
        message: "Could not send the prompt. The failed send was not retried: send failed",
        details: {
          change: "NBR-0006",
          branch: "feat/NBR-0006-sample",
          base: "main",
          agent: "pi",
          claimed: true,
          default_branch_warning: "kept local main: the repository has no origin remote",
          warnings: ["kept local main: the repository has no origin remote"],
          workspace: "workspace-new",
          worktree: fixture.worktree,
          agent_status: "idle",
        },
      },
      change: "NBR-0006",
      branch: "feat/NBR-0006-sample",
      base: "main",
      agent: "pi",
      claimed: true,
      default_branch_warning: "kept local main: the repository has no origin remote",
      warnings: ["kept local main: the repository has no origin remote"],
      workspace: "workspace-new",
      worktree: fixture.worktree,
      agent_status: "idle",
    });
    assert.equal(sentPrompts(runner).length, 1);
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
      const code = await main(
        ["delegate", "NBR-0006", "--branch", "feat/NBR-0006-sample", "--base", "main", "--json"],
        runner,
        environment(fixture),
        logbookFor(runner),
        paneFor(runner),
      );
      assert.equal(code, 0);
    } finally {
      process.stdout.write = originalWrite;
    }
    const report = JSON.parse(output) as {
      ok: boolean;
      outcome: string;
      worktree: string;
      agent: string;
      agent_status: string;
      claimed: boolean;
    };
    assert.equal(report.ok, true);
    assert.equal(report.outcome, "delegated");
    assert.equal(report.worktree, fixture.worktree);
    assert.equal(report.agent, "pi");
    assert.equal(report.agent_status, "working");
    assert.equal(report.claimed, true);
  });
});

test("names the implementation agent in the text report", async () => {
  await withFixture(async (fixture) => {
    const runner = new FakeRunner(fixture);
    const { code, output } = await captureStdout(() =>
      main(
        ["delegate", "NBR-0006", "--branch", "feat/NBR-0006-sample", "--base", "main"],
        runner,
        environment(fixture),
        logbookFor(runner),
        paneFor(runner),
      ),
    );
    assert.equal(code, 0);
    assert.match(output, /^agent: pi$/m);
    assert.match(output, /^agent status: working$/m);
  });
});

test("rejects an unknown --harness-type before any command runs", async () => {
  const runner = new FakeRunner({ worktree: "", repository: "", logbook: "" } as Fixture);
  const { code, output } = await captureStdout(() =>
    main(
      [
        "delegate",
        "NBR-0006",
        "--branch",
        "feat/NBR-0006-sample",
        "--base",
        "main",
        "--harness-type",
        "codex",
        "--json",
      ],
      runner,
      { HERDR_ENV: "1" },
    ),
  );
  assert.equal(code, 1);
  const report = JSON.parse(output) as { error: { code: string; message: string; details: Record<string, unknown> } };
  assert.deepEqual(Object.keys(report), ["error"]);
  assert.equal(report.error.code, "usage");
  assert.equal(report.error.message, "--harness-type must be one of pi, claude, copilot");
  assert.equal(runner.calls.length, 0);
});

test("refuses --agent as an unknown option", async () => {
  const runner = new FakeRunner({ worktree: "", repository: "", logbook: "" } as Fixture);
  const { code, output } = await captureStdout(() =>
    main(
      ["delegate", "NBR-0006", "--branch", "feat/NBR-0006-sample", "--base", "main", "--agent", "claude", "--json"],
      runner,
      { HERDR_ENV: "1" },
    ),
  );
  assert.equal(code, 1);
  assert.equal((JSON.parse(output) as { error: { code: string; message: string } }).error.code, "usage");
  assert.equal((JSON.parse(output) as { error: { message: string } }).error.message, "unknown option: --agent");
  assert.equal(runner.calls.length, 0);
});

test("--harness-type claude asks the agent pane for Claude through main, and Pi is the default", async () => {
  for (const [args, kind] of [
    [["--harness-type", "claude"], "claude"],
    [[], "pi"],
  ] as const) {
    await withFixture(async (fixture) => {
      const runner = new FakeRunner(fixture);
      const { code, output } = await captureStdout(() =>
        main(
          ["delegate", "NBR-0006", "--branch", "feat/NBR-0006-sample", "--base", "main", ...args, "--json"],
          runner,
          environment(fixture),
          logbookFor(runner),
          paneFor(runner),
        ),
      );
      assert.equal(code, 0, output);
      assert.equal((JSON.parse(output) as { agent: string }).agent, kind);
      assert.equal(paneFor(runner).prepared[0].harnessType, kind);
      assert.equal(paneFor(runner).prepared[0].harnessTypeGiven, kind === "claude");
    });
  }
});

test("delegate uses the saved harness and model when the change records none", async () => {
  await withFixture(async (fixture) => {
    const configHome = join(fixture.root, "config");
    const settingsDirectory = join(configHome, "nautilus-bridge");
    await mkdir(settingsDirectory, { recursive: true });
    await writeFile(
      join(settingsDirectory, "settings.json"),
      JSON.stringify({
        version: 1,
        harnessType: "claude",
        harnessModel: "sonnet",
      }),
    );
    const fake = new FakeRunner(fixture);
    const hc = new InMemoryHc(() => 0, fake);
    const runner = routedRunner(fake, { hc });
    const env = { ...environment(fixture), XDG_CONFIG_HOME: configHome, HC_TERMINAL_ID: "t0" };
    const { code, output } = await captureStdout(() =>
      main(
        ["delegate", "NBR-0006", "--branch", "feat/NBR-0006-sample", "--base", "main", "--json"],
        runner,
        env,
        logbookFor(fake),
      ),
    );

    assert.equal(code, 0, output);
    const report = JSON.parse(output) as { agent: string };
    assert.equal(report.agent, "claude");
    const agent = hc.terminals.find((terminal) => terminal.labels["nautilus.role"] === "implementation");
    assert.deepEqual(agent?.argv, ["/opt/bin/claude", "--model", "sonnet"]);
  });
});

test("given harness types and recorded models take priority over saved defaults", async () => {
  await withFixture(async (fixture) => {
    const configHome = join(fixture.root, "config");
    const settingsDirectory = join(configHome, "nautilus-bridge");
    await mkdir(settingsDirectory, { recursive: true });
    await writeFile(
      join(settingsDirectory, "settings.json"),
      JSON.stringify({ version: 1, harnessType: "claude", harnessModel: "sonnet" }),
    );
    const fake = new FakeRunner(fixture);
    const env = { ...environment(fixture), XDG_CONFIG_HOME: configHome };
    const run = await runDelegateCommand(
      ["NBR-0006", "--branch", "feat/NBR-0006-sample", "--base", "main", "--harness-type", "pi"],
      fake,
      env,
      logbookFor(fake),
      paneFor(fake),
    );
    assert.equal(run.kind, "report");
    if (run.kind === "report") assert.equal(run.report.agent, "pi");
    assert.equal(paneFor(fake).prepared[0]?.harnessType, "pi");
    assert.equal((paneFor(fake).prepared[0] as PrepareOptions & { model?: string }).model, undefined);
  });

  await withFixture(async (fixture) => {
    const configHome = join(fixture.root, "config");
    const settingsDirectory = join(configHome, "nautilus-bridge");
    await mkdir(settingsDirectory, { recursive: true });
    await writeFile(
      join(settingsDirectory, "settings.json"),
      JSON.stringify({ version: 1, harnessType: "claude", harnessModel: "sonnet" }),
    );
    const fake = new FakeRunner(fixture);
    fake.change.harness_type = "claude";
    fake.change.harness_model = "opus";
    const hc = new InMemoryHc(() => 0, fake);
    const runner = routedRunner(fake, { hc });
    const { code, output } = await captureStdout(() =>
      main(
        ["delegate", "NBR-0006", "--branch", "feat/NBR-0006-sample", "--base", "main", "--json"],
        runner,
        { ...environment(fixture), XDG_CONFIG_HOME: configHome, HC_TERMINAL_ID: "t0" },
        logbookFor(fake),
      ),
    );
    assert.equal(code, 0, output);
    const agent = hc.terminals.find((terminal) => terminal.labels["nautilus.role"] === "implementation");
    assert.deepEqual(agent?.argv, ["/opt/bin/claude", "--model", "opus"]);
  });
});

test("on herdr-core a delegated Copilot change starts with --allow-all-tools and its model", async () => {
  await withFixture(async (fixture) => {
    const configHome = join(fixture.root, "config");
    await mkdir(join(configHome, "nautilus-bridge"), { recursive: true });
    await writeFile(
      join(configHome, "nautilus-bridge", "harness-models.json"),
      JSON.stringify({ pi: [], copilot: ["gpt-x"] }),
    );
    const fake = new FakeRunner(fixture);
    const hc = new InMemoryHc(() => 0, fake);
    const runner = routedRunner(fake, { hc });
    const { code, output } = await captureStdout(() =>
      main(
        [
          "delegate",
          "NBR-0006",
          "--branch",
          "feat/NBR-0006-sample",
          "--base",
          "main",
          "--harness-type",
          "copilot",
          "--model",
          "gpt-x",
          "--json",
        ],
        runner,
        { ...environment(fixture), XDG_CONFIG_HOME: configHome, HC_TERMINAL_ID: "t0" },
        logbookFor(fake),
      ),
    );
    assert.equal(code, 0, output);
    const agent = hc.terminals.find((terminal) => terminal.labels["nautilus.role"] === "implementation");
    assert.deepEqual(agent?.argv, ["/opt/bin/copilot", "--allow-all-tools", "--model", "gpt-x"]);
    assert.equal(agent?.labels["nautilus.harness"], "copilot");
  });
});

test("the Bridge offers the same agents as the picker script", async () => {
  const script = await readFile(PICKER, "utf8");
  const list = /^HARNESS_TYPES="([^"]*)"$/m.exec(script)?.[1];
  assert.ok(list, "start-agent.sh has no HARNESS_TYPES line");
  const picker = list.split(" ").map((entry) => {
    const [key, name] = entry.split(":");
    return { name, key };
  });
  assert.deepEqual(
    picker,
    HARNESS_TYPES.map(({ name, key }) => ({ name, key })),
  );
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
    const code = await main(
      ["delegate", "--help"],
      new FakeRunner({ worktree: "", repository: "", logbook: "" } as Fixture),
    );
    assert.equal(code, 0);
  } finally {
    process.stdout.write = originalWrite;
  }
  assert.match(output, /--branch <branch>/);
  assert.match(output, /--base <ref>/);
  assert.match(output, /--resume/);
  assert.match(output, /--repo-path <path>/);
  assert.match(
    output,
    /--harness-type <pi\|claude\|copilot> +Harness that runs the implementation agent \(default: pi\)/,
  );
  assert.doesNotMatch(output, /--agent/);
  assert.match(output, /--timeout <seconds>/);
  assert.match(output, /--json/);
});

async function parseFailure(args: string[]): Promise<{ code: number; message: string; calls: number }> {
  const runner = new FakeRunner({ worktree: "", repository: "", logbook: "" } as Fixture);
  const { code, output } = await captureStdout(() => main(["delegate", ...args, "--json"], runner, { HERDR_ENV: "1" }));
  const report = JSON.parse(output) as { error: { message: string } };
  return { code, message: report.error.message, calls: runner.calls.length };
}

test("rejects a four-digit slug for an unrecorded change", async () => {
  const result = await parseFailure(["demo/0001", "--unrecorded", "--branch", "b", "--base", "main"]);
  assert.equal(result.code, 1);
  assert.match(result.message, /<repository-id>\/<slug>/);
  assert.equal(result.calls, 0);
});

test("rejects a --branch value with a leading dash before any command runs", async () => {
  const runner = new FakeRunner({ worktree: "", repository: "", logbook: "" } as Fixture);
  const { code, output } = await captureStdout(() =>
    main(["delegate", "NBR-0001", "--branch", "-x", "--base", "main", "--json"], runner, { HERDR_ENV: "1" }),
  );
  assert.equal(code, 1);
  const report = JSON.parse(output) as { error: { code: string; message: string } };
  assert.equal(report.error.code, "usage");
  assert.equal(report.error.message, "--branch needs a value, not -x");
  assert.equal(runner.calls.length, 0);
});

test("rejects an unrecorded change without a slug", async () => {
  const result = await parseFailure(["demo", "--unrecorded", "--branch", "b", "--base", "main"]);
  assert.equal(result.code, 1);
  assert.match(result.message, /<repository-id>\/<slug>/);
  assert.equal(result.calls, 0);
});

test("rejects old or malformed recorded change IDs before any command runs", async () => {
  for (const changeId of ["demo/0001", "nbr-0006", "NBR-6"]) {
    const result = await parseFailure([changeId, "--branch", "b", "--base", "main"]);
    assert.equal(result.code, 1);
    assert.match(result.message, /<KEY>-<NNNN>|<change-id> must be a recorded change ID/);
    assert.equal(result.calls, 0);
  }
});

test("usage output describes --unrecorded and both change ID forms", async () => {
  const { code, output } = await captureStdout(() =>
    main(["delegate", "--help"], new FakeRunner({ worktree: "", repository: "", logbook: "" } as Fixture)),
  );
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

test("delegates an unrecorded change without calling the Logbook", async () => {
  await withFixture(async (fixture) => {
    await seedUnrecorded(fixture);
    const { runner, deps, logbook } = unrecordedSetup(fixture);
    runner.change.prerequisites = [{ id: "NLO-0011", status: "approved" }];
    const result = await delegate(unrecordedOptions(), deps);
    assert.equal(result.ok, true, result.message);
    assert.equal(result.outcome, "delegated");
    assert.equal(sentPrompts(runner).length, 1);
    assert.deepEqual(logbook.calls, []);
  });
});

test("fetches the remote base for an unrecorded delegation", async () => {
  await withFixture(async (fixture) => {
    await seedUnrecorded(fixture);
    const { runner, deps, logbook } = unrecordedSetup(fixture);
    runner.origin = "https://github.com/example/demo.git";
    runner.remoteBranchCode = 0;

    const result = await delegate(unrecordedOptions(), deps);

    assert.equal(result.ok, true, result.message);
    assert.ok(runner.calls.some(({ command, args }) => command === "git" && args[2] === "fetch"));
    assert.equal(paneFor(runner).prepared[0].base, "origin/main");
    assert.deepEqual(logbook.calls, []);
  });
});

test("stops an unrecorded delegation when a document is a draft", async () => {
  await withFixture(async (fixture) => {
    await seedUnrecorded(fixture, { plan: "draft" });
    const { runner, deps } = unrecordedSetup(fixture);
    const result = await delegate(unrecordedOptions(), deps);
    assert.equal(result.ok, false);
    assert.equal(result.error?.code, "not-approved");
    assert.deepEqual(result.error?.details.documents, ["plan"]);
    assert.equal(result.message, "plan.md must be approved before delegation.");
    assert.equal(preparedPane(runner), false);
  });
});

test("stops an unrecorded delegation when tasks.md is missing", async () => {
  await withFixture(async (fixture) => {
    await seedUnrecorded(fixture, { tasks: "missing" });
    const { runner, deps } = unrecordedSetup(fixture);
    const result = await delegate(unrecordedOptions(), deps);
    assert.equal(result.ok, false);
    assert.equal(result.error?.code, "not-approved");
    assert.deepEqual(result.error?.details.documents, ["tasks"]);
    assert.equal(result.message, "tasks.md must be approved before delegation.");
    assert.equal(preparedPane(runner), false);
  });
});

test("stops an unrecorded delegation or resume when its folder is gone", async () => {
  for (const resume of [false, true]) {
    await withFixture(async (fixture) => {
      const { runner, deps } = unrecordedSetup(fixture);
      resumeExisting(runner);
      const result = await delegate(unrecordedOptions({ resume }), deps);
      assert.equal(result.ok, false);
      assert.equal(result.error?.code, "unrecorded-change-not-found");
      assert.ok(result.message.includes(unrecordedFolder(fixture)), result.message);
      assert.match(result.message, /do not survive a restart/);
      assert.equal(preparedPane(runner), false);
      assert.equal(preparedPane(runner), false);
    });
  }
});

test("points to --unrecorded when the Logbook is missing", async () => {
  await withFixture(async (fixture) => {
    const { runner, deps } = unrecordedSetup(fixture);
    const result = await delegate(options(), deps);
    assert.equal(result.ok, false);
    assert.equal(result.error?.code, "logbook-unavailable");
    assert.match(result.message, /Logbook is required but was not found/);
    assert.match(result.message, /--unrecorded/);
    assert.equal(callsAfterBranchCheck(runner).length, 0);
  });
});

test("the unrecorded prompt names the temporary documents and has nothing to mark done", async () => {
  for (const resume of [false, true]) {
    await withFixture(async (fixture) => {
      const folder = await seedUnrecorded(fixture);
      const { runner, deps } = unrecordedSetup(fixture);
      if (resume) {
        resumeExisting(runner);
      }
      const result = await delegate(unrecordedOptions({ resume }), deps);
      assert.equal(result.ok, true, result.message);
      assert.equal(result.outcome, resume ? "resumed" : "delegated");
      const prompt = sentPrompts(runner)[0];
      for (const name of ["spec", "plan", "tasks"]) {
        assert.ok(prompt.includes(`\`${join(folder, `${name}.md`)}\``), `${name}.md path missing`);
      }
      assertReadingPrompt(prompt);
      if (resume) {
        assert.match(prompt, /^Continue the approved change/);
        assert.match(prompt, /`Task:` trailers in `git log`/);
      }
      assert.match(prompt, /Follow the repository's commit rules\./);
      assert.doesNotMatch(prompt, /<emoji> <type>\([^)]*change-id/);
      assert.doesNotMatch(prompt, /body of one to three lines/);
      assert.doesNotMatch(prompt, /Task: <task-id>/);
      assert.ok(prompt.includes(UNRECORDED_NEXT_STEP));
      assert.doesNotMatch(prompt, /logbook-status/);
    });
  }
});

test("recorded delegation and resume prompts name the Logbook documents and commit rules", async () => {
  for (const resume of [false, true]) {
    await withFixture(async (fixture) => {
      const runner = new FakeRunner(fixture);
      runner.origin = "https://github.com/example/demo.git";
      runner.change = {
        ...runner.change,
        remote: runner.origin,
        branch: "feat/NBR-0006-sample",
      } as typeof runner.change;
      if (resume) resumeExisting(runner);
      const result = await delegate(options({ resume }), dependencies(fixture, runner));
      assert.equal(result.ok, true, result.message);
      const prompt = sentPrompts(runner)[0];
      assertRecordedDocumentCommands(prompt, fixture.logbook, "NBR-0006");
      assertAcceptanceTracePrompt(prompt);
      assert.ok(
        prompt.includes(
          `check the review report and the result against the approved specification with \`${process.execPath} ${join(fixture.logbook, "bin", "logbook.js")} show NBR-0006 --document spec --json\`. ${RECORDED_NEXT_STEP}`,
        ),
      );
      // The commit layout: header, empty line, a short body, empty line, and
      // the trailers, then one `Task:` trailer per task touched.
      const headerRule = prompt.indexOf("`<emoji> <type>(NBR-0006): <subject>`");
      const bodyRule = prompt.indexOf("a body of one to three lines of at most 72 characters");
      const trailerRule = prompt.indexOf("one `Task: <task-id>` trailer per task it touches");
      assert.ok(headerRule >= 0 && bodyRule > headerRule && trailerRule > bodyRule);
      assert.match(
        prompt.slice(headerRule, trailerRule),
        /`, an empty line, a body[^.]*saying what changed, and why if the header does not, an empty line, and the trailers\./,
      );
      assert.equal(prompt.includes("A fix commit's body says which finding it fixes."), false);
      assert.match(
        prompt,
        /Always end a commit with one `Task: <task-id>` trailer per task it touches, for example `Task: T03`/,
      );
      assert.match(prompt, /every commit names at least one task, and a plan deviation its own/);
      assert.equal(prompt.includes("A code review fix names the task whose code it fixes."), false);
      assert.doesNotMatch(prompt, /\\{\\{[^}]+\\}\\}/);
      assert.doesNotMatch(prompt, /logbook-status/);
    });
  }
});

// The prompt names no task list format: a change whose approved task list
// uses the earlier `Outcome:` sub-bullets, such as NBR-0088, gets the same
// tasks, reading, and check instructions as any other (R8).
test("a change with an earlier task list format gets the same reading and check instructions", async () => {
  const prompts: string[] = [];
  for (const changeId of ["NBR-0088", "NBR-0006"]) {
    await withFixture(async (fixture) => {
      const runner = new FakeRunner(fixture);
      runner.change.id = changeId;
      runner.origin = "https://github.com/example/demo.git";
      const result = await delegate(
        options({ changeId, branch: `feat/${changeId}-sample` }),
        dependencies(fixture, runner),
      );
      assert.equal(result.ok, true, result.message);
      const prompt = sentPrompts(runner)[0];
      assert.ok(prompt.includes(`show ${changeId} --document tasks --json`));
      assertReadingPrompt(prompt);
      assert.match(prompt, /Implement the tasks in order/);
      assert.match(prompt, /run the checks the plan and tasks name/);
      prompts.push(prompt.split(fixture.root).join("<root>").split(changeId).join("<change>"));
    });
  }
  assert.equal(prompts[0], prompts[1]);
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
    assert.equal(callsAfterBranchCheck(runner).length, 0);
  });
});

// Renders the sent prompt for a harness type, with the fixture root as <root>.
async function promptFor(agent: "pi" | "claude", resume: boolean, recorded: boolean): Promise<string> {
  let prompt = "";
  await withFixture(async (fixture) => {
    const modeOptions = resume ? { resume } : { harnessType: agent, harnessTypeGiven: true };
    let runner: FakeRunner;
    let result;
    if (recorded) {
      runner = new FakeRunner(fixture);
      runner.origin = "https://github.com/example/demo.git";
      runner.change = {
        ...runner.change,
        remote: runner.origin,
        branch: "feat/NBR-0006-sample",
      } as typeof runner.change;
      if (resume) resumeExisting(runner, agent);
      result = await delegate(options(modeOptions), dependencies(fixture, runner));
    } else {
      await seedUnrecorded(fixture);
      const setup = unrecordedSetup(fixture);
      runner = setup.runner;
      if (resume) resumeExisting(runner, agent);
      result = await delegate(unrecordedOptions(modeOptions), setup.deps);
    }
    assert.equal(result.ok, true, result.message);
    assert.equal(result.outcome, resume ? "resumed" : "delegated");
    assert.equal(result.agent, agent);
    prompt = sentPrompts(runner)[0].split(fixture.root).join("<root>");
  });
  return prompt;
}

test("the Pi and Claude prompts are identical for a delegation and a resume, recorded and unrecorded", async () => {
  for (const resume of [false, true]) {
    for (const recorded of [true, false]) {
      const pi = await promptFor("pi", resume, recorded);
      const claude = await promptFor("claude", resume, recorded);
      assert.equal(claude, pi, `${resume ? "resume" : "delegate"} ${recorded ? "recorded" : "unrecorded"}`);
    }
  }
});

test("every prompt warns that code review runs only on request, with the review command, the specification, and the next step", async () => {
  for (const agent of ["pi", "claude"] as const) {
    for (const resume of [false, true]) {
      const recorded = await promptFor(agent, resume, true);
      assertPlanDeviationPrompt(recorded);
      assertReviewWarningPrompt(recorded);
      assert.ok(
        recorded.includes(
          `> ⚠️ **Code review runs only on request.** Start an advisory review with \`bridge review NBR-0006\`, then check the review report and the result against the approved specification with \`${process.execPath} <root>/logbook/bin/logbook.js show NBR-0006 --document spec --json\`. ${RECORDED_NEXT_STEP}`,
        ),
        recorded,
      );
      assert.doesNotMatch(recorded, /logbook-status/);

      const unrecorded = await promptFor(agent, resume, false);
      assertReviewWarningPrompt(unrecorded);
      assert.match(
        unrecorded,
        /> ⚠️ \*\*Code review runs only on request\.\*\* Start an advisory review with `bridge review [^`]+ --unrecorded --branch [^`]+`, then check the review report and the result against the approved specification at `<root>\/[^`]*spec\.md`\. Nothing to mark done: the change is unrecorded\./,
      );
      assert.doesNotMatch(unrecorded, /logbook-status/);
    }
  }
});

const SPEC_TITLE = "Sample change";

async function writeSpec(path: string, frontmatter = "status: approved"): Promise<void> {
  await mkdir(join(path, ".."), { recursive: true });
  await writeFile(path, `---\n${frontmatter}\n---\n\n# Specification: ${SPEC_TITLE}\n\nBody.\n`);
}

type HostCase = "gh" | "glab" | "both";

// The host tool commands of the merge request step, with the review label
// commands when the prompt adds that label.
function hostCommands(branch: string, base: string): Record<"gh" | "glab", string[]> {
  return {
    gh: [
      `\`gh pr edit ${branch} --add-assignee @me\``,
      '`gh label create nautilus --description "Opened by a Nautilus agent" --force`',
      `\`gh pr create --draft --base ${base} --head ${branch} --label nautilus --assignee @me\``,
      `\`gh pr view ${branch}\``,
    ],
    glab: [
      "`glab api user`",
      `\`glab mr update ${branch} --assignee +<username>\``,
      "`glab label create --name nautilus`",
      "`glab label list`",
      `\`glab mr create --draft --target-branch ${base} --source-branch ${branch} --label nautilus --assignee <username>\``,
    ],
  };
}

// Only the origin host's tool appears in the prompt, both for an origin of
// unknown form (R1).
function assertHostTools(prompt: string, host: HostCase): void {
  for (const tool of ["gh", "glab"] as const) {
    const expected = host === "both" || host === tool;
    assert.equal(new RegExp(`\`${tool} `).test(prompt), expected, `${host}: ${tool}`);
  }
}

function assertMergeRequestPrompt(prompt: string, branch: string, base: string, title: string, host: HostCase): void {
  assert.match(prompt, /never merge/);
  assert.doesNotMatch(prompt, /Do not push/);
  const step = prompt.slice(
    prompt.indexOf(MERGE_REQUEST_STEP),
    prompt.indexOf("Add the merge request link to your report."),
  );
  assert.ok(step.length > 0, "the prompt has a merge request step");
  assert.match(
    step,
    /only when every check passes, push with `git push -u origin [^`]+` and open the merge request; otherwise push nothing and ask the change owner/,
  );
  assert.ok(step.includes(`\`git push -u origin ${branch}\``));
  assertHostTools(prompt, host);
  const commands = hostCommands(branch, base);
  for (const tool of ["gh", "glab"] as const) {
    if (host === "both" || host === tool)
      for (const command of commands[tool]) assert.ok(step.includes(command), command);
  }
  if (host === "both") assert.match(step, /When the `origin` host is `github\.com`: .*On any other host: /);
  assert.equal(step.split("leave its body unchanged").length - 1, host === "both" ? 2 : 1);
  if (host !== "gh")
    assert.match(
      step,
      /If the lookup fails, skip `glab mr update` and `--assignee`, and treat it as a failed assignment\./,
    );
  if (host !== "glab")
    assert.match(step, /If that fails but `gh pr view [^`]+` finds the merge request, the assignment failed\./);
  assert.ok(step.includes(`Title it "${title}".`));
  assert.ok(step.includes("`.github/pull_request_template.md`"));
  assert.ok(step.includes("`.gitlab/merge_request_templates/Default.md`"));
  assert.match(step, /or else your report\./);
  assert.match(
    step,
    /If the push, a label creation, or the merge request creation fails, stop and report the error without retrying\./,
  );
  assert.match(step, /If only the assignment fails, note it in your report and finish normally\./);
  assert.doesNotMatch(step, /reviewer|\bready\b|only push/);
  assert.ok(prompt.includes("Add the merge request link to your report."));
}

test("the recorded prompts push and open a draft merge request for both agents", async () => {
  for (const agent of ["claude", "pi"] as const) {
    for (const resume of [false, true]) {
      await withFixture(async (fixture) => {
        const runner = new FakeRunner(fixture);
        runner.origin = "https://github.com/example/demo.git";
        runner.change = {
          ...runner.change,
          remote: runner.origin,
          branch: "feat/NBR-0006-sample",
        } as typeof runner.change;
        if (resume) {
          resumeExisting(runner, agent);
        }
        const result = await delegate(
          options(resume ? { resume } : { harnessType: agent, harnessTypeGiven: true }),
          dependencies(fixture, runner),
        );
        assert.equal(result.ok, true, result.message);
        const prompt = sentPrompts(runner)[0];
        assertMergeRequestPrompt(prompt, "feat/NBR-0006-sample", "main", `NBR-0006: ${SPEC_TITLE}`, "gh");
        assert.ok(prompt.includes(RECORDED_NEXT_STEP));
        assertRecordedDocumentCommands(prompt, fixture.logbook, "NBR-0006");
        assert.doesNotMatch(prompt, /logbook-status/);
        assertReviewWarningPrompt(prompt);
      });
    }
  }
});

test("the resume prompt leaves an existing merge request's body unchanged", async () => {
  for (const agent of ["claude", "pi"] as const) {
    await withFixture(async (fixture) => {
      const runner = new FakeRunner(fixture);
      runner.origin = "https://github.com/example/demo.git";
      runner.change = {
        ...runner.change,
        remote: runner.origin,
        branch: "feat/NBR-0006-sample",
      } as typeof runner.change;
      resumeExisting(runner, agent);
      const result = await delegate(options({ resume: true }), dependencies(fixture, runner));
      assert.equal(result.outcome, "resumed", result.message);
      const prompt = sentPrompts(runner)[0];
      const existing = prompt.slice(prompt.indexOf("If a merge request for"), prompt.indexOf("Otherwise run"));
      assert.ok(existing.includes("leave its body unchanged."), existing);
      assert.doesNotMatch(existing, /--body|--description|edit (?:the|its) body|update (?:the|its) body/);
    });
  }
});

test("the merge request step names only the origin host's tool, and both for an origin of unknown form", async () => {
  const origins: Array<[string, HostCase]> = [
    ["https://github.com/example/demo.git", "gh"],
    ["git@github.com:example/demo.git", "gh"],
    ["git@gitlab.example:group/demo.git", "glab"],
    ["ssh://git@gitlab.example:2222/group/demo.git", "glab"],
    ["/srv/git/demo.git", "both"],
  ];
  for (const [origin, host] of origins) {
    for (const resume of [false, true]) {
      for (const review of [false, true]) {
        await withFixture(async (fixture) => {
          const runner = new FakeRunner(fixture);
          runner.origin = origin;
          if (resume) resumeExisting(runner, "claude");
          const result = await delegate(
            options({ review, resume, ...(resume ? {} : { harnessType: "claude", harnessTypeGiven: true }) }),
            dependencies(fixture, runner),
          );
          assert.equal(result.ok, true, result.message);
          const prompt = sentPrompts(runner)[0];
          const name = `${origin} ${resume ? "resume" : "delegate"} ${review ? "review" : ""}`;
          assertMergeRequestPrompt(prompt, "feat/NBR-0006-sample", "main", `NBR-0006: ${SPEC_TITLE}`, host);
          assertHostTools(prompt, host);
          assert.equal(prompt.includes("`nautilus-review`"), review, name);
          if (review) assertReviewLabelPrompt(prompt, host);
          assert.doesNotMatch(prompt, /\{\{|\}\}/);
        });
      }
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
        if (resume) {
          resumeExisting(runner, agent);
        }
        const result = await delegate(
          unrecordedOptions(resume ? { resume } : { harnessType: agent, harnessTypeGiven: true }),
          deps,
        );
        assert.equal(result.ok, true, result.message);
        const prompt = sentPrompts(runner)[0];
        assertMergeRequestPrompt(prompt, "feat/sample", "main", SPEC_TITLE, "glab");
        assert.ok(prompt.includes(UNRECORDED_NEXT_STEP));
        assert.doesNotMatch(prompt, /watch --once|logbook-status/);
      });
    }
  }
});

test("without an origin remote, the prompt skips the push and the merge request", async () => {
  for (const agent of ["claude", "pi"] as const) {
    await withFixture(async (fixture) => {
      const runner = new FakeRunner(fixture);
      const result = await delegate(
        options({ harnessType: agent, harnessTypeGiven: true }),
        dependencies(fixture, runner),
      );
      assert.equal(result.ok, true, result.message);
      const prompt = sentPrompts(runner)[0];
      assert.match(prompt, /No `origin` remote: skip the push and merge request, and report that\./);
      assert.doesNotMatch(prompt, /git push/);
      assert.doesNotMatch(prompt, /assignee|`gh |`glab /);
      assert.doesNotMatch(prompt, /Do not push/);
      assert.match(prompt, /never merge/);
      assertAcceptanceTracePrompt(prompt);
      assert.ok(prompt.includes("After the merge, mark the change done with the `logbook-status` skill."));
      assert.doesNotMatch(prompt, /watch --once/);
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
      assert.equal(preparedPane(runner), false);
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
    assert.equal(
      runner.calls.some(
        (call) => call.command === "git" && call.args[0] === "-C" && call.args[1] === join(fixture.logbook, "changes"),
      ),
      false,
    );
    assert.doesNotMatch(result.message, /token/);
    assert.doesNotMatch(sentPrompts(runner)[0], /token/);
  });
});

test("hand-run delegate ignores a target machine on another machine", async () => {
  await withFixture(async (fixture) => {
    const runner = new FakeRunner(fixture);
    runner.change.queued = true;
    runner.change.target_machine = "laptop-1";
    const logbook = logbookFor(runner);
    const env = { ...environment(fixture), NAUTILUS_MACHINE: "laptop-2" };
    const result = await delegate(options(), dependencies(fixture, runner, env));

    assert.equal(result.ok, true, result.message);
    const claim = logbook.calls.find((call) => call.operation === "claim");
    assert.equal(claim?.claim?.machine, "laptop-2");
    assert.equal(logbook.changes[0].targetMachine, "laptop-1");
  });
});

test("delegate reports Logbook sync warnings in text and JSON", async () => {
  await withFixture(async (fixture) => {
    const textRunner = new FakeRunner(fixture);
    textRunner.origin = "https://github.com/example/demo.git";
    logbookFor(textRunner).syncWarnings.claim = ["remote unreachable; saved locally"];
    const text = await captureStdout(() =>
      main(
        ["delegate", "NBR-0006", "--branch", "feat/NBR-0006-sample", "--base", "main"],
        textRunner,
        environment(fixture),
        logbookFor(textRunner),
        paneFor(textRunner),
      ),
    );
    assert.equal(text.code, 0);
    assert.match(text.output, /warning: remote unreachable; saved locally/);

    const jsonRunner = new FakeRunner(fixture);
    jsonRunner.origin = "https://github.com/example/demo.git";
    logbookFor(jsonRunner).syncWarnings.claim = ["remote unreachable; saved locally"];
    const json = await captureStdout(() =>
      main(
        ["delegate", "NBR-0006", "--branch", "feat/NBR-0006-sample", "--base", "main", "--json"],
        jsonRunner,
        environment(fixture),
        logbookFor(jsonRunner),
        paneFor(jsonRunner),
      ),
    );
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
    assert.equal(preparedPane(runner), false);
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
      assert.equal(
        logbookFor(runner).calls.some((call) => call.operation === "record"),
        false,
      );
      assert.equal(preparedPane(runner), false);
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
    assert.ok(sentPrompts(runner)[0].includes('Title it "NBR-0006: Real title".'), sentPrompts(runner)[0]);
  });
});

test("the title uses the ticket scope for a recorded change", async () => {
  const cases = [
    {
      ticket: "ABC-0",
      key: null,
      specBody: "# Specification: Add a catalog file\n",
      title: "ABC-0: Add a catalog file",
    },
    { ticket: null, key: null, specBody: "# Specification: Real title\n", title: "NBR-0006: Real title" },
    { ticket: null, key: "ABC", specBody: "# Specification: Real title\n", title: "ABC-0: Real title" },
    { ticket: "ABC-0", key: null, specBody: "No heading here\n", title: "ABC-0" },
  ];
  for (const { ticket, key, specBody, title } of cases) {
    const prompts: string[] = [];
    for (const resume of [false, true]) {
      await withFixture(async (fixture) => {
        const runner = new FakeRunner(fixture);
        runner.change.ticket = ticket;
        runner.resolvedTicketKey = key;
        runner.specBody = specBody;
        runner.origin = "https://github.com/example/demo.git";
        if (resume) resumeExisting(runner);
        const result = await delegate(options({ resume }), dependencies(fixture, runner));
        assert.equal(result.ok, true, result.message);
        prompts.push(sentPrompts(runner)[0]);
        assert.ok(sentPrompts(runner)[0].includes(`Title it "${title}".`), sentPrompts(runner)[0]);
      });
    }
    assert.equal(prompts.length, 2);
  }
});

test("a branch without the ticket scope warns and delegation continues", async () => {
  await withFixture(async (fixture) => {
    const runner = new FakeRunner(fixture);
    runner.change.ticket = "ABC-0";
    const result = await delegate(options({ branch: "feat/XYZ-0002_catalog-file" }), dependencies(fixture, runner));
    assert.equal(result.ok, true, result.message);
    assert.equal(result.claimed, true);
    const branchWarnings = (result.warnings ?? []).filter((text) => text.includes("does not contain the scope"));
    assert.equal(branchWarnings.length, 1);
    assert.match(branchWarnings[0], /branch feat\/XYZ-0002_catalog-file does not contain the scope ABC-0/);
    assert.match(branchWarnings[0], /branch rules/);
  });

  await withFixture(async (fixture) => {
    const runner = new FakeRunner(fixture);
    runner.change.ticket = "ABC-0";
    const result = await delegate(options({ branch: "feat/ABC-0_catalog-file" }), dependencies(fixture, runner));
    assert.equal(result.ok, true, result.message);
    assert.equal(result.warnings?.some((text) => text.includes("does not contain the scope")) ?? false, false);
  });
});

test("a watcher delegation shows the branch-scope warning", async () => {
  await withFixture(async (fixture) => {
    const runner = new FakeRunner(fixture);
    runner.change.ticket = "ABC-0";
    const result = await delegateQueued(
      {
        changeId: "NBR-0006",
        branch: "feat/XYZ-0002_catalog-file",
        base: "main",
        harnessType: "pi",
        repoPath: fixture.repository,
      },
      logbookFor(runner),
      {
        runner,
        environment: environment(fixture),
        homeDirectory: fixture.root,
        runtime: fakeRuntime(),
        agentPane: paneFor(runner),
      },
    );
    assert.equal(result.ok, true, result.message);
    assert.equal(result.claimed, true);
    assert.ok(result.warnings?.some((text) => /does not contain the scope ABC-0/.test(text)));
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
      assert.equal(
        logbookFor(runner).calls.some((call) => call.operation === "record"),
        false,
      );
      assert.ok(sentPrompts(runner)[0].includes("`git push -u origin feat/NBR-0006-sample`"));
      assert.ok(
        sentPrompts(runner)[0].includes("After the merge, mark the change done with the `logbook-status` skill."),
      );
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
    assert.equal(
      logbookFor(runner).calls.some((call) => call.operation === "record"),
      false,
    );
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
      assert.equal(result.error?.code, "branch-mismatch");
      assert.match(result.message, /^the Logbook records remote /);
      for (const value of [recorded.remote, recorded.branch, runner.origin, "feat/NBR-0006-sample"]) {
        assert.ok(result.message.includes(value), `${value} missing from: ${result.message}`);
      }
      assert.equal(preparedPane(runner), false);
      assert.equal(sentPrompts(runner).length, 0);
    });
  }
});

test("delegate records nothing without an origin remote", async () => {
  await withFixture(async (fixture) => {
    const runner = new FakeRunner(fixture);
    const result = await delegate(options(), dependencies(fixture, runner));
    assert.equal(result.ok, true, result.message);
    assert.equal(
      logbookFor(runner).calls.some((call) => call.operation === "record"),
      false,
    );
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
    resumeExisting(runner);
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
    resumeExisting(runner);
    const logbook = logbookFor(runner);
    const result = await delegate(options({ resume: true }), dependencies(fixture, runner));
    assert.equal(result.ok, true, result.message);
    assert.equal(result.outcome, "resumed");
    assert.deepEqual(logbook.changes[0].claimedBy, "laptop-1");
    assert.equal(
      logbook.calls.some((call) => call.operation === "record"),
      false,
    );
  });
});

test("a claim held by another machine keeps the claim-held error code", async () => {
  await withFixture(async (fixture) => {
    const runner = new FakeRunner(fixture);
    runner.origin = "https://github.com/example/x.git";
    runner.change.claimed_by = "laptop-2";
    const result = await runDelegateCommand(
      ["NBR-0006", "--branch", "feat/NBR-0006-sample", "--base", "main"],
      runner,
      environment(fixture),
      logbookFor(runner),
      paneFor(runner),
    );
    assert.equal(result.kind, "report");
    if (result.kind !== "report") return;
    assert.equal(result.code, 3);
    assert.equal(result.report.error?.code, "claim-held");
    assert.equal(result.report.error?.category, "refused");
    assert.equal(preparedPane(runner), false);
    assert.equal(logbookFor(runner).changes[0].claimedBy, "laptop-2");
  });
});

test("an invalid machine name stops with exit code 1 before any Logbook write", async () => {
  await withFixture(async (fixture) => {
    const runner = new FakeRunner(fixture);
    runner.origin = "https://github.com/example/x.git";
    const { code, output } = await captureStderr(() =>
      main(
        ["delegate", "NBR-0006", "--branch", "feat/NBR-0006-sample", "--base", "main"],
        runner,
        { ...environment(fixture), NAUTILUS_MACHINE: "My_Box" },
        logbookFor(runner),
        paneFor(runner),
      ),
    );
    assert.equal(code, 1);
    assert.match(output, /'My_Box'.*NAUTILUS_MACHINE/s);
    assert.deepEqual(
      logbookFor(runner).calls.map(({ operation }) => operation),
      ["show"],
    );
    assert.equal(preparedPane(runner), false);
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
    assert.deepEqual(
      writes.map((call) => call.claim ?? call.fields),
      [{ machine: "laptop-1" }, { remote: "https://github.com/example/x.git" }],
    );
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

async function captureStreams(run: () => Promise<number>): Promise<{ code: number; stdout: string; stderr: string }> {
  let stdout = "";
  let stderr = "";
  const originalStdout = process.stdout.write;
  const originalStderr = process.stderr.write;
  process.stdout.write = ((chunk: string | Uint8Array) => {
    stdout += String(chunk);
    return true;
  }) as typeof process.stdout.write;
  process.stderr.write = ((chunk: string | Uint8Array) => {
    stderr += String(chunk);
    return true;
  }) as typeof process.stderr.write;
  try {
    const code = await run();
    return { code, stdout, stderr };
  } finally {
    process.stdout.write = originalStdout;
    process.stderr.write = originalStderr;
  }
}

test("queue, unqueue, and delegate use one typed error renderer", async () => {
  for (const json of [true, false]) {
    await withFixture(async (fixture) => {
      const runner = new FakeRunner(fixture);
      runner.change.documents.spec.status = "draft";
      const args = [
        "queue",
        "NBR-0006",
        "--branch",
        "feat/NBR-0006-sample",
        "--harness-type",
        "pi",
        ...(json ? ["--json"] : []),
      ];
      const result = await captureStreams(() => main(args, runner, environment(fixture), logbookFor(runner)));
      const message = "spec.md must be approved before NBR-0006 is queued. Nothing was queued.";
      assert.equal(result.code, 3);
      if (json) {
        assert.equal(result.stderr, "");
        const output = JSON.parse(result.stdout) as {
          error: { code: string; message: string; details: Record<string, unknown> };
        };
        assert.deepEqual(Object.keys(output), ["error"]);
        assert.deepEqual(Object.keys(output.error).sort(), ["code", "details", "message"]);
        assert.equal(output.error.code, "not-approved");
        assert.equal(output.error.message, message);
        assert.deepEqual(output.error.details.documents, ["spec"]);
        assert.equal(output.error.details.change, "NBR-0006");
      } else {
        assert.equal(result.stdout, "");
        assert.equal(result.stderr, `${message}\n`);
      }
    });

    await withFixture(async (fixture) => {
      const runner = new FakeRunner(fixture);
      runner.change.queued = true;
      runner.change.claimed_by = "laptop-2";
      const args = ["unqueue", "NBR-0006", ...(json ? ["--json"] : [])];
      const result = await captureStreams(() => main(args, runner, environment(fixture), logbookFor(runner)));
      const message = "cannot unqueue NBR-0006: it is claimed by laptop-2";
      assert.equal(result.code, 3);
      if (json) {
        assert.equal(result.stderr, "");
        const output = JSON.parse(result.stdout) as {
          error: { code: string; message: string; details: Record<string, unknown> };
        };
        assert.deepEqual(Object.keys(output.error).sort(), ["code", "details", "message"]);
        assert.equal(output.error.code, "claim-held");
        assert.equal(output.error.message, message);
        assert.deepEqual(output.error.details, { change: "NBR-0006", claimed_by: "laptop-2" });
      } else {
        assert.equal(result.stdout, "");
        assert.equal(result.stderr, `${message}\n`);
      }
    });

    await withFixture(async (fixture) => {
      const runner = new FakeRunner(fixture);
      runner.change.documents.tasks.status = "draft";
      const args = [
        "delegate",
        "NBR-0006",
        "--branch",
        "feat/NBR-0006-sample",
        "--base",
        "main",
        ...(json ? ["--json"] : []),
      ];
      const result = await captureStreams(() =>
        main(args, runner, environment(fixture), logbookFor(runner), paneFor(runner)),
      );
      const message = "tasks.md must be approved before delegation.";
      assert.equal(result.code, 3);
      if (json) {
        assert.equal(result.stderr, "");
        const output = JSON.parse(result.stdout) as {
          error: { code: string; message: string; details: Record<string, unknown> };
        };
        assert.deepEqual(Object.keys(output), ["error"]);
        assert.deepEqual(Object.keys(output.error).sort(), ["code", "details", "message"]);
        assert.equal(output.error.code, "not-approved");
        assert.equal(output.error.message, message);
        assert.deepEqual(output.error.details.documents, ["tasks"]);
        assert.equal(output.error.details.change, "NBR-0006");
        assert.equal(output.error.details.branch, "feat/NBR-0006-sample");
      } else {
        assert.equal(result.stdout, "");
        assert.equal(result.stderr, `${message}\n`);
      }
    });
  }
});

test("view without an interactive terminal uses the external exit code", async () => {
  const inputTTY = process.stdin.isTTY;
  process.stdin.isTTY = false;
  try {
    const { code, output } = await captureStderr(() => main(["view"]));
    assert.equal(code, 4);
    assert.equal(output, "view needs an interactive terminal\n");
  } finally {
    process.stdin.isTTY = inputTTY;
  }
});

test("view reports a missing Logbook with the external exit code", async () => {
  const inputTTY = process.stdin.isTTY;
  const outputTTY = process.stdout.isTTY;
  const setRawMode = process.stdin.setRawMode;
  process.stdin.isTTY = true;
  process.stdout.isTTY = true;
  process.stdin.setRawMode = (() => process.stdin) as typeof process.stdin.setRawMode;
  try {
    const result = await captureStreams(() =>
      main(["view"], new FakeRunner({ worktree: "", repository: "", logbook: "" } as Fixture), { PATH: "" }),
    );
    assert.equal(result.code, 4);
    assert.equal(result.stdout, "");
    assert.equal(result.stderr, "The Logbook command was not found.\n");
  } finally {
    process.stdin.isTTY = inputTTY;
    process.stdout.isTTY = outputTTY;
    process.stdin.setRawMode = setRawMode;
  }
});

test("view rejects unknown options with the usage exit code and its usage", async () => {
  const { code, output } = await captureStderr(() => main(["view", "--bogus"]));
  assert.equal(code, 1);
  assert.match(output, /^unknown option: --bogus\nUsage: bridge view \[--no-watch\]/);
});

test("view help exits zero and shows its options", async () => {
  const { code, output } = await captureStdout(() => main(["view", "--help"]));
  assert.equal(code, 0);
  assert.match(output, /Usage: bridge view \[--no-watch\]/);
  assert.doesNotMatch(output, /--interval|--max-agents|--max-reviews/);
  assert.match(output, /bridge settings/);
  assert.match(output, /press w on the log screen to start or stop it/);
});

test("the watcher launch starts watch without removed settings flags", () => {
  const launch = watcherLaunch();
  assert.equal(launch.command, process.execPath);
  assert.deepEqual(launch.args.slice(-2), [resolve(BRIDGE_ROOT, "scripts/bridge.ts"), "watch"]);
});

test("usage output lists the view command", async () => {
  const { code, output } = await captureStdout(() => main(["--help"]));
  assert.equal(code, 0);
  assert.match(output, /Usage: bridge view \[--no-watch\]/);
  assert.match(output, /view: Shows recorded and unrecorded changes/);
  assert.match(output, /press w on the log screen to start or stop it/);
});

// The Herdr agent name that delegate() gives the agent pane for a change.
async function herdrNameFor(changeId: string, unrecorded = false, resume = false): Promise<string> {
  let name: string | undefined;
  await withFixture(async (fixture) => {
    let runner: FakeRunner;
    let deps: Dependencies;
    if (unrecorded) {
      const folder = join(fixture.root, "tmp", "nautilus-bridge", changeId);
      await mkdir(folder, { recursive: true });
      for (const document of ["spec", "plan", "tasks"]) {
        await writeFile(join(folder, `${document}.md`), "---\nstatus: approved\n---\n");
      }
      ({ runner, deps } = unrecordedSetup(fixture));
    } else {
      runner = new FakeRunner(fixture);
      runner.change.id = changeId;
      deps = dependencies(fixture, runner);
    }
    if (resume) resumeExisting(runner);
    const result = await delegate(options({ changeId, unrecorded, resume }), deps);
    assert.equal(result.ok, true, result.message);
    name = paneFor(runner).prepared[0]?.herdrName;
  });
  assert.ok(name);
  return name;
}

test("names the Herdr agent after a recorded change in lowercase, for a delegation and a resume", async () => {
  assert.equal(await herdrNameFor("NBR-0014"), "nbr-0014");
  assert.equal(await herdrNameFor("NBR-0006", false, true), "nbr-0006");
});

test("names the Herdr agent of an unrecorded change by joining its parts with '_'", async () => {
  assert.equal(await herdrNameFor("nautilus-bridge/fix-agent-name", true), "nautilus-bridge_fix-agent-name");
  assert.equal(await herdrNameFor("demo/sample", true), "demo_sample");
});

test("gives different Herdr names to IDs that differ only around '/'", async () => {
  assert.equal(await herdrNameFor("a-b/c", true), "a-b_c");
  assert.equal(await herdrNameFor("a/b-c", true), "a_b-c");
});

test("prefixes a Herdr name that starts with a digit", async () => {
  assert.equal(await herdrNameFor("1x/fix", true), "u_1x_fix");
});

test("keeps a 32-character Herdr name as it is", async () => {
  const name = await herdrNameFor(`demo/${"a".repeat(27)}`, true);
  assert.equal(name, `demo_${"a".repeat(27)}`);
  assert.equal(name.length, 32);
});

test("cuts a longer Herdr name and ends it in a stable hash of the change ID", async () => {
  const changeId = "my-service/add-retry-to-webhook-sender";
  const name = await herdrNameFor(changeId, true);
  assert.equal(name.length, 32);
  assert.equal(name.slice(0, 26), "my-service_add-retry-to-w_");
  assert.equal(name.slice(26), createHash("sha256").update(changeId).digest("hex").slice(0, 6));
  assert.equal(await herdrNameFor(changeId, true), name);
  assert.notEqual(await herdrNameFor("my-service/add-retry-to-webhook-receiver", true), name);
});

test("every Herdr name delegate() builds matches Herdr's rule", async () => {
  const samples: Array<[string, boolean]> = [
    ["NBR-0006", false],
    ["ABC-0001", false],
    ["ABCDE-9999", false],
    ["N2X-0001", false],
    ["demo/sample", true],
    ["a/b", true],
    ["1x/fix", true],
    ["3d-viewer/fix-camera", true],
    ["9/9-9", true],
    [`${"9".repeat(40)}/${"1".repeat(40)}`, true],
    [`demo/${"a".repeat(27)}`, true],
    [`demo/${"a".repeat(28)}`, true],
    ["my-service/add-retry-to-webhook-sender", true],
    [`a/${"b-".repeat(30)}c`, true],
  ];
  for (const [changeId, unrecorded] of samples) {
    const name = await herdrNameFor(changeId, unrecorded);
    assert.match(name, HERDR_AGENT_NAME, `${changeId} gave ${name}`);
  }
});

test("the prompt tells the agent to adapt or wait only when the target repository has a constitution", async () => {
  for (const [where, resume] of [
    ["checkout", false],
    ["base", false],
    ["none", false],
    ["checkout", true],
    ["none", true],
  ] as const) {
    await withFixture(async (fixture) => {
      const runner = new FakeRunner(fixture);
      runner.origin = "https://github.com/example/demo.git";
      runner.remoteBranchCode = 2;
      if (where === "checkout") await writeFile(join(fixture.repository, "CONSTITUTION.md"), "# Constitution\n");
      const run = runner.run.bind(runner);
      runner.run = (command, args) =>
        command === "git" && args[2] === "cat-file"
          ? { code: where === "base" && args[4] === "main:CONSTITUTION.md" ? 0 : 128, stdout: "", stderr: "" }
          : run(command, args);
      if (resume) resumeExisting(runner);
      const result = await delegate(options({ resume }), dependencies(fixture, runner));
      assert.equal(result.ok, true, result.message);
      const prompt = sentPrompts(runner)[0];
      const present = where !== "none";
      assert.equal(prompt.includes("`CONSTITUTION.md`; follow it"), present, `${where} ${resume}`);
      assert.equal(
        /adapting the change within the plan deviation limits below and reporting that as a deviation\. If it cannot, stop and wait for the change owner: push nothing, open no merge request\./.test(
          prompt,
        ),
        present,
      );
      if (present) assert.ok(prompt.indexOf("`CONSTITUTION.md`") < prompt.indexOf("Deviate from the plan"));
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
    assert.equal(preparedPane(runner), false);
  });
});

// The full sent prompt for every combination, with the fixture root as <root>,
// pinned to the text in tests/fixtures/delegate-prompts.json.
const PINNED_ORIGINS: Record<string, string> = {
  origin: "https://github.com/example/demo.git",
  "gitlab-origin": "git@gitlab.example:group/demo.git",
  "unknown-origin": "/srv/git/demo.git",
};
const PINNED_PROMPTS = JSON.parse(
  readFileSync(new URL("../../fixtures/delegate-prompts.json", import.meta.url), "utf8"),
) as Record<string, string>;

test("every rendered prompt matches its pinned text", async () => {
  const names: string[] = [];
  for (const resume of [false, true]) {
    for (const agent of ["pi", "claude"] as const) {
      for (const recorded of [true, false]) {
        // "origin" is a github.com remote for a recorded change and a GitLab
        // remote for an unrecorded one.
        const origins = recorded ? ["origin", "gitlab-origin", "unknown-origin", "no-origin"] : ["origin", "no-origin"];
        for (const originCase of origins) {
          const withOrigin = originCase !== "no-origin";
          for (const withConstitution of [true, false]) {
            const name = [
              resume ? "resume" : "delegate",
              agent,
              recorded ? "recorded" : "unrecorded",
              originCase,
              withConstitution ? "constitution" : "no-constitution",
            ].join(" ");
            names.push(name);
            await withFixture(async (fixture) => {
              const modeOptions = resume ? { resume } : { harnessType: agent, harnessTypeGiven: true };
              let runner: FakeRunner;
              let result;
              if (recorded) {
                runner = new FakeRunner(fixture);
                if (withOrigin) {
                  runner.origin = PINNED_ORIGINS[originCase];
                  runner.change = {
                    ...runner.change,
                    remote: runner.origin,
                    branch: "feat/NBR-0006-sample",
                  } as typeof runner.change;
                }
                if (withConstitution) await writeFile(join(fixture.repository, "CONSTITUTION.md"), "# Constitution\n");
                if (resume) resumeExisting(runner, agent);
                result = await delegate(options(modeOptions), dependencies(fixture, runner));
              } else {
                const folder = await seedUnrecorded(fixture);
                await writeSpec(join(folder, "spec.md"));
                const setup = unrecordedSetup(fixture);
                runner = setup.runner;
                if (withOrigin) runner.origin = "git@gitlab.example:group/demo.git";
                if (withConstitution) await writeFile(join(fixture.repository, "CONSTITUTION.md"), "# Constitution\n");
                if (resume) resumeExisting(runner, agent);
                result = await delegate(unrecordedOptions(modeOptions), setup.deps);
              }
              assert.equal(result.ok, true, `${name}: ${result.message}`);
              const prompt = sentPrompts(runner)[0]
                .split(fixture.root)
                .join("<root>")
                .split(process.execPath)
                .join("<node>");
              assert.equal(prompt, PINNED_PROMPTS[name], name);
            });
          }
        }
      }
    }
  }
  assert.deepEqual(Object.keys(PINNED_PROMPTS).sort(), names.sort());
});

const VOLUME_PATHS = {
  spec: "demo/NBR-0006-sample/spec.md",
  plan: "demo/NBR-0006-sample/plan.md",
  tasks: "demo/NBR-0006-sample/tasks.md",
};

// A recorded change on a target repository with an origin remote, whose
// Logbook volume has the given remote_location.
function linkedRunner(fixture: Fixture, remoteLocation: Change["remoteLocation"]): FakeRunner {
  const runner = new FakeRunner(fixture);
  runner.origin = "https://github.com/example/demo.git";
  const change = logbookFor(runner).changes[0];
  if (remoteLocation !== undefined) change.remoteLocation = structuredClone(remoteLocation);
  return runner;
}

test("the merge request step links the documents at the volume commit after the claim", async () => {
  await withFixture(async (fixture) => {
    const runner = linkedRunner(fixture, {
      remote: "git@github.com:owner/volume.git",
      commit: "before",
      paths: VOLUME_PATHS,
    });
    const logbook = logbookFor(runner);
    const result = await delegate(options(), dependencies(fixture, runner));
    assert.equal(result.ok, true, result.message);
    assert.equal(result.warnings, undefined);
    assert.deepEqual(
      logbook.calls.map(({ operation }) => operation),
      ["show", "document", "claim", "show"],
    );
    const prompt = sentPrompts(runner)[0];
    const commit = logbook.changes[0].remoteLocation?.commit;
    assert.notEqual(commit, "before");
    const base = `https://github.com/owner/volume/blob/${commit}`;
    const section = prompt.slice(prompt.indexOf("End a new merge request's body"), prompt.indexOf("If the push"));
    assert.match(section, /also after a template, with this section, copied exactly, each item on its own line/);
    const items = [
      "`## Nautilus`",
      "`Change: NBR-0006`",
      `\`- [Specification](${base}/${VOLUME_PATHS.spec})\``,
      `\`- [Plan](${base}/${VOLUME_PATHS.plan})\``,
      `\`- [Task list](${base}/${VOLUME_PATHS.tasks})\``,
    ];
    const positions = items.map((item) => section.indexOf(item));
    assert.ok(
      positions.every((position, index) => position >= 0 && (index === 0 || position > positions[index - 1])),
      section,
    );
    assert.equal(prompt.includes("/blob/before/"), false);
    assert.ok(prompt.indexOf("or else your report.") < prompt.indexOf("## Nautilus"));
    assert.ok(prompt.indexOf("## Nautilus") < prompt.indexOf("If the push, a label creation"));
  });
});

test("the document links use /-/blob/ for a volume on any host other than github.com", async () => {
  await withFixture(async (fixture) => {
    const runner = linkedRunner(fixture, {
      remote: "ssh://git@gitlab.example.com:2222/group/nautilus-logbook-volume.git",
      commit: "abc",
      paths: VOLUME_PATHS,
    });
    const result = await delegate(options(), dependencies(fixture, runner));
    assert.equal(result.ok, true, result.message);
    assert.ok(
      sentPrompts(runner)[0].includes(
        `\`- [Specification](https://gitlab.example.com/group/nautilus-logbook-volume/-/blob/abc-claimed/${VOLUME_PATHS.spec})\``,
      ),
    );
  });
});

test("no document links and no warning without a volume remote or remote_location, or for an unrecorded change", async () => {
  for (const remoteLocation of [null, undefined]) {
    await withFixture(async (fixture) => {
      const runner = linkedRunner(fixture, remoteLocation);
      const result = await delegate(options(), dependencies(fixture, runner));
      assert.equal(result.ok, true, result.message);
      assert.equal(result.warnings, undefined);
      const prompt = sentPrompts(runner)[0];
      assert.equal(prompt.includes("## Nautilus"), false);
      assert.ok(prompt.includes("or else your report. If the push, a label creation"));
    });
  }
  await withFixture(async (fixture) => {
    const folder = await seedUnrecorded(fixture);
    await writeSpec(join(folder, "spec.md"));
    const { runner, deps } = unrecordedSetup(fixture);
    runner.origin = "git@gitlab.example:group/demo.git";
    const result = await delegate(unrecordedOptions(), deps);
    assert.equal(result.ok, true, result.message);
    assert.equal(result.warnings, undefined);
    assert.equal(sentPrompts(runner)[0].includes("## Nautilus"), false);
  });
});

test("a volume remote of unknown form gives no document links and a warning", async () => {
  await withFixture(async (fixture) => {
    const runner = linkedRunner(fixture, { remote: "/srv/git/volume.git", commit: "abc", paths: VOLUME_PATHS });
    const result = await delegate(options(), dependencies(fixture, runner));
    assert.equal(result.ok, true, result.message);
    assert.deepEqual(result.warnings, [
      "The Logbook volume remote /srv/git/volume.git has a form the Bridge cannot read, so the merge request has no document links.",
    ]);
    assert.equal(sentPrompts(runner)[0].includes("## Nautilus"), false);
  });
});

test("a failed read after the claim delegates without document links and warns", async () => {
  await withFixture(async (fixture) => {
    const runner = linkedRunner(fixture, {
      remote: "git@github.com:owner/volume.git",
      commit: "abc",
      paths: VOLUME_PATHS,
    });
    const logbook = logbookFor(runner);
    const claim = logbook.claim.bind(logbook);
    logbook.claim = async (...args) => {
      logbook.failures.show = "Logbook show failed: timeout.";
      return claim(...args);
    };
    const result = await delegate(options(), dependencies(fixture, runner));
    assert.equal(result.ok, true, result.message);
    assert.deepEqual(result.warnings, ["Logbook show failed: timeout, so the merge request has no document links."]);
    assert.equal(sentPrompts(runner)[0].includes("## Nautilus"), false);
  });
});

test("the report lists the origin remote warning, with the message unchanged", async () => {
  await withFixture(async (fixture) => {
    const runner = new FakeRunner(fixture);
    runner.origin = "/srv/git/x.git";
    const result = await delegate(options(), dependencies(fixture, runner));
    assert.equal(result.ok, true, result.message);
    assert.deepEqual(result.warnings, [
      "The origin remote /srv/git/x.git has a form the Logbook cannot record, so no branch was recorded and the watcher cannot find the merge request.",
    ]);
    assert.match(result.message, /^Delegation prompt sent\. The origin remote \/srv\/git\/x\.git has a form/);
  });
});

test("the report lists the warnings of its own Logbook reads", async () => {
  await withFixture(async (fixture) => {
    const runner = linkedRunner(fixture, {
      remote: "git@github.com:owner/volume.git",
      commit: "before",
      paths: VOLUME_PATHS,
    });
    logbookFor(runner).readWarnings.show = ["Z"];
    logbookFor(runner).readWarnings.document = ["D"];
    const result = await delegate(options(), dependencies(fixture, runner));
    assert.equal(result.ok, true, result.message);
    assert.deepEqual(result.warnings, ["Z", "D"]);
  });
});

test("a stop after the claim keeps the warnings gathered so far", async () => {
  await withFixture(async (fixture) => {
    const runner = linkedRunner(fixture, {
      remote: "git@github.com:owner/volume.git",
      commit: "before",
      paths: VOLUME_PATHS,
    });
    const logbook = logbookFor(runner);
    logbook.syncWarnings.claim = ["claim sync"];
    logbook.readWarnings.show = ["Z"];
    paneFor(runner).prepareFailure = { ok: false, message: "no space left", details: {} };
    const result = await delegate(options(), dependencies(fixture, runner));
    assert.equal(result.ok, false);
    assert.equal(result.claimed, true);
    assert.deepEqual(result.warnings, ["Z", "claim sync"]);
  });
});

test("a delegation without warnings has no warnings field", async () => {
  await withFixture(async (fixture) => {
    const runner = new FakeRunner(fixture);
    runner.origin = "https://github.com/example/demo.git";
    const result = await delegate(options(), dependencies(fixture, runner));
    assert.equal(result.ok, true, result.message);
    assert.equal("warnings" in result, false);
  });
});

test("a failed claim reads the change only once", async () => {
  await withFixture(async (fixture) => {
    const runner = linkedRunner(fixture, {
      remote: "git@github.com:owner/volume.git",
      commit: "abc",
      paths: VOLUME_PATHS,
    });
    const logbook = logbookFor(runner);
    logbook.failures.claim = "cannot claim NBR-0006: it is claimed by desktop-2";
    const result = await delegate(options(), dependencies(fixture, runner));
    assert.equal(result.ok, false);
    assert.deepEqual(
      logbook.calls.map(({ operation }) => operation),
      ["show", "document", "claim"],
    );
    assert.equal(preparedPane(runner), false);
  });
});

test("the document links pin the pushed claim commit, not a later record", async () => {
  await withFixture(async (fixture) => {
    const runner = linkedRunner(fixture, {
      remote: "git@github.com:owner/volume.git",
      commit: "abc",
      paths: VOLUME_PATHS,
    });
    const logbook = logbookFor(runner);
    // The watcher claimed the change without a remote, so delegate records
    // the remote after its own claim; that record moves the volume commit.
    logbook.changes[0].claimedBy = "laptop-1";
    const record = logbook.record.bind(logbook);
    logbook.record = async (...args) => {
      logbook.changes[0].remoteLocation!.commit = "unpushed";
      return record(...args);
    };
    const result = await delegate(options(), dependencies(fixture, runner));
    assert.equal(result.ok, true, result.message);
    assert.deepEqual(
      logbook.calls.map(({ operation }) => operation),
      ["show", "document", "claim", "show", "record"],
    );
    const prompt = sentPrompts(runner)[0];
    assert.ok(prompt.includes(`https://github.com/owner/volume/blob/abc-claimed/${VOLUME_PATHS.spec}`));
    assert.equal(prompt.includes("unpushed"), false);
  });
});

test("usage output and describe list the review command and worktree-missing", async () => {
  const help = await captureStdout(() => main(["--help"]));
  assert.equal(help.code, 0);
  assert.match(help.output, /bridge review <change-id> \[options\]/);
  assert.match(help.output, /bridge review <repository-id>\/<slug> --unrecorded --branch <branch> \[options\]/);
  assert.match(help.output, /review: Starts an advisory review of a delegated change/);
  const described = await captureStdout(() => main(["describe", "--json"]));
  const description = JSON.parse(described.output) as {
    errors: Array<{ code: string; exit_code: number }>;
    commands: Array<{ name: string; errors: string[] }>;
  };
  const reviewCommand = description.commands.find((command) => command.name === "review");
  assert.ok(reviewCommand);
  assert.ok(reviewCommand.errors.includes("worktree-missing"));
  assert.deepEqual(description.errors.find((error) => error.code === "worktree-missing")?.exit_code, 1);
});

test("review help shows its options", async () => {
  const { code, output } = await captureStdout(() => main(["review", "--help"]));
  assert.equal(code, 0);
  assert.match(output, /Usage: bridge review <change-id> \[options\]/);
  assert.match(output, /--harness-type <pi\|claude\|copilot>/);
  assert.match(output, /--base <ref>/);
});

// The review label (NBR-0073)

// The review label step: its commands for the origin host's tool, and a
// failure that does not stop the agent.
function assertReviewLabelPrompt(prompt: string, host: HostCase): void {
  const commands = {
    gh: [
      '`gh label create nautilus-review --description "Reviewed by the Nautilus watcher" --force`',
      "add `--label nautilus-review` to `gh pr create`",
      "`gh pr edit feat/NBR-0006-sample --add-label nautilus-review`",
    ],
    glab: [
      "`glab label create --name nautilus-review` unless `glab label list` shows it",
      "add `--label nautilus-review` to `glab mr create`",
      "`glab mr update feat/NBR-0006-sample --label nautilus-review`",
    ],
  };
  const step = prompt.slice(prompt.indexOf("Also add the label `nautilus-review`"));
  assert.match(step, /^Also add the label `nautilus-review`, so the watcher reviews the merge request\./);
  for (const tool of ["gh", "glab"] as const) {
    for (const command of commands[tool])
      assert.equal(step.includes(command), host === "both" || host === tool, command);
  }
  assert.match(step, /Unlike `nautilus`, a failure with this label does not stop you: note it in your report\./);
}

const UNCHANGED_WARNING =
  "Add this warning: > ⚠️ **Code review runs only on request.** Start an advisory review with `bridge review NBR-0006`, then check the review report and the result against the approved specification with `";
const LABEL_WARNING =
  "Add this warning: > ⚠️ **The code review is advisory.** While the merge request has the `nautilus-review` label, the watcher runs an advisory review of each new head commit and writes a review report. Check the review report and the result against the approved specification with `";

test("with --review the merge request step creates and adds the review label, on delegation and resume", async () => {
  for (const resume of [false, true]) {
    await withFixture(async (fixture) => {
      const runner = new FakeRunner(fixture);
      runner.origin = "https://github.com/example/demo.git";
      if (resume) resumeExisting(runner);
      const result = await delegate(options({ review: true, resume }), dependencies(fixture, runner));
      assert.equal(result.ok, true, result.message);
      const prompt = sentPrompts(runner)[0];
      assertReviewLabelPrompt(prompt, "gh");
      // The label step follows the failure rule of the merge request step.
      assert.ok(
        prompt.indexOf("If the push, a label creation") < prompt.indexOf("Also add the label `nautilus-review`"),
      );
      assert.ok(prompt.includes(LABEL_WARNING), prompt);
      assert.equal(prompt.includes("Code review runs only on request."), false);
      assert.ok(prompt.indexOf("The code review is advisory.") < prompt.indexOf(MERGE_REQUEST_STEP));
      assert.doesNotMatch(prompt, /\{\{[a-z_]+\}\}/);
    });
  }
});

test("with --review and no origin remote the prompt points to bridge review", async () => {
  await withFixture(async (fixture) => {
    const runner = new FakeRunner(fixture);
    const result = await delegate(options({ review: true }), dependencies(fixture, runner));
    assert.equal(result.ok, true, result.message);
    const prompt = sentPrompts(runner)[0];
    const step = prompt.slice(prompt.indexOf(NO_REMOTE_STEP));
    assert.match(step, /skip the push and merge request/);
    assert.match(
      step,
      /The watcher reviews only a recorded change's merge request, so say in your report that the change owner can start a review with `bridge review NBR-0006`\.$/,
    );
    assert.equal(prompt.includes("gh label create nautilus-review"), false);
  });
});

test("an unrecorded change with --review gets the bridge review pointer, not the label", async () => {
  await withFixture(async (fixture) => {
    const folder = await seedUnrecorded(fixture);
    await writeSpec(join(folder, "spec.md"));
    const setup = unrecordedSetup(fixture);
    setup.runner.origin = "git@gitlab.example:group/demo.git";
    const result = await delegate(unrecordedOptions({ review: true }), setup.deps);
    assert.equal(result.ok, true, result.message);
    const prompt = sentPrompts(setup.runner)[0];
    assert.ok(
      prompt.includes(
        "say in your report that the change owner can start a review with `bridge review demo/sample --unrecorded --branch ",
      ),
      prompt,
    );
    assert.equal(prompt.includes("glab label create --name nautilus-review"), false);
  });
});

test("without --review the warning and the merge request step stay unchanged", async () => {
  for (const resume of [false, true]) {
    await withFixture(async (fixture) => {
      const runner = new FakeRunner(fixture);
      runner.origin = "https://github.com/example/demo.git";
      if (resume) resumeExisting(runner);
      const result = await delegate(options({ resume }), dependencies(fixture, runner));
      assert.equal(result.ok, true, result.message);
      const prompt = sentPrompts(runner)[0];
      assert.ok(prompt.includes(UNCHANGED_WARNING), prompt);
      assert.equal(prompt.includes("nautilus-review"), false);
      assert.ok(prompt.endsWith("Add the merge request link to your report."), prompt.slice(-200));
    });
  }
});

test("bridge delegate accepts --review", async () => {
  await withFixture(async (fixture) => {
    const runner = new FakeRunner(fixture);
    runner.origin = "https://github.com/example/demo.git";
    const result = await runDelegateCommand(
      ["NBR-0006", "--branch", "feat/NBR-0006-sample", "--base", "main", "--review"],
      runner,
      environment(fixture),
      logbookFor(runner),
      paneFor(runner),
    );
    assert.equal(result.kind, "report");
    if (result.kind !== "report") return;
    assert.equal(result.report.ok, true, result.report.message);
    assert.ok(sentPrompts(runner)[0].includes("--label nautilus-review"));
  });
});

// Resume with the review (NBR-0073)

const COMMIT_A = "a".repeat(40);
const COMMIT_B = "b".repeat(40);

// A review report of the change in the fixture's temporary folder, with the
// given axis verdicts; an axis without one has no file.
function seedReview(
  fixture: Fixture,
  commit: string,
  startedAt: string,
  verdicts: Record<string, "clean" | "findings">,
): string {
  const prepared = prepareReviewFolder(fixture.root, {
    repository: "demo",
    change: "NBR-0006",
    commit,
    merge_base: "c".repeat(40),
    base: "origin/main",
    axes: ["spec", "standards"],
    started_at: startedAt,
    uncommitted_changes: false,
    started_by: "watcher",
  });
  assert.equal(prepared.ok, true);
  const folder = (prepared as { folder: string }).folder;
  for (const [axis, verdict] of Object.entries(verdicts)) {
    const findings = verdict === "findings" ? "- A finding." : "None.";
    writeFileSync(
      axisFile(folder, axis),
      `---\naxis: ${axis}\ncommit: ${commit}\nverdict: ${verdict}\n---\n\n## Findings\n\n${findings}\n\n## Notes\n\nNone.\n`,
    );
  }
  return folder;
}

test("--resume --with-review names the latest review's axis files and asks for the findings not addressed", async () => {
  await withFixture(async (fixture) => {
    seedReview(fixture, COMMIT_A, "2026-11-25T09:00:00.000Z", { spec: "clean", standards: "clean" });
    const latest = seedReview(fixture, COMMIT_B, "2026-11-25T12:00:00.000Z", { spec: "findings", standards: "clean" });
    const runner = new FakeRunner(fixture);
    resumeExisting(runner);
    const result = await delegate(options({ resume: true, withReview: true }), {
      ...dependencies(fixture, runner),
      temporaryDirectory: fixture.root,
    });
    assert.equal(result.ok, true, result.message);
    const prompt = sentPrompts(runner)[0];
    assert.ok(
      prompt.includes(
        `review report of commit \`${COMMIT_B}\`, verdict \`findings\`: \`${axisFile(latest, "spec")}\`, \`${axisFile(latest, "standards")}\`.`,
      ),
      prompt,
    );
    assert.match(prompt, /Fix the findings you agree with, in the task each belongs to/);
    assert.match(
      prompt,
      /"Review findings not addressed" report section listing each finding you leave with your reason, or "None"/,
    );
    assert.equal(prompt.includes(COMMIT_A), false);
    assert.doesNotMatch(prompt, /\{\{[a-z_]+\}\}/);
  });
});

test("--with-review without a report or with an incomplete latest review stops before the claim", async () => {
  for (const seed of [false, true]) {
    await withFixture(async (fixture) => {
      if (seed) {
        seedReview(fixture, COMMIT_A, "2026-11-25T09:00:00.000Z", { spec: "clean", standards: "clean" });
        seedReview(fixture, COMMIT_B, "2026-11-25T12:00:00.000Z", { spec: "clean" });
      }
      const runner = new FakeRunner(fixture);
      resumeExisting(runner);
      const logbook = logbookFor(runner);
      const result = await delegate(options({ resume: true, withReview: true }), {
        ...dependencies(fixture, runner),
        temporaryDirectory: fixture.root,
      });
      assert.equal(result.ok, false);
      assert.equal(result.error?.code, "review-missing");
      assert.match(
        result.message,
        seed
          ? new RegExp(`latest review of NBR-0006, of commit ${COMMIT_B}, is incomplete`)
          : /NBR-0006 has no review report/,
      );
      assert.equal(
        logbook.calls.some(({ operation }) => operation === "claim"),
        false,
      );
      assert.equal(preparedPane(runner), false);
    });
  }
});

test("--with-review without --resume is a usage error, and review-missing exits with code 1", async () => {
  await withFixture(async (fixture) => {
    const runner = new FakeRunner(fixture);
    const usage = await runDelegateCommand(
      ["NBR-0006", "--branch", "feat/NBR-0006-sample", "--base", "main", "--with-review"],
      runner,
      environment(fixture),
      logbookFor(runner),
      paneFor(runner),
    );
    assert.equal(usage.kind, "report");
    if (usage.kind !== "report") return;
    assert.equal(usage.report.error?.code, "usage");
    assert.equal(usage.code, 1);
    assert.match(usage.report.message, /--with-review is valid only with --resume/);
    assert.equal(preparedPane(runner), false);
  });
});

// --backend (NBR-0147)

function delegateArgs(...extra: string[]): string[] {
  return ["NBR-0006", "--branch", "feat/NBR-0006-sample", "--base", "main", "--harness-type", "claude", ...extra];
}

// No Logbook claim, worktree, Herdr, or hc call happened.
function assertNothingStarted(runner: FakeRunner, label: string): void {
  assert.equal(
    logbookFor(runner).calls.some((call) => call.operation === "claim"),
    false,
    label,
  );
  assert.equal(
    runner.calls.some((call) => call.command === "git" && call.args.includes("worktree") && call.args.includes("add")),
    false,
    label,
  );
  assert.equal(
    runner.calls.some((call) => call.command === "herdr" || call.command === "hc"),
    false,
    label,
  );
  assert.equal(preparedPane(runner), false, label);
}

test("--backend other than hc or herdr, or without a value, is a usage error with exit code 1 before any claim", async () => {
  for (const extra of [["--backend", "tmux"], ["--backend"]]) {
    await withFixture(async (fixture) => {
      const runner = new FakeRunner(fixture);
      const env = environment(fixture);
      delete env.HERDR_ENV;
      const result = await runDelegateCommand(delegateArgs(...extra), runner, env, logbookFor(runner), paneFor(runner));
      const label = extra.join(" ");
      assert.equal(result.kind, "report", label);
      if (result.kind !== "report") return;
      assert.equal(result.report.error?.code, "usage", label);
      assert.equal(result.code, 1, label);
      assert.match(result.report.message, /backend/, label);
      assert.equal(result.report.error?.details.claimed, false, label);
      assertNothingStarted(runner, label);
    });
  }
});

test("--backend hc and --backend herdr parse", async () => {
  for (const backend of ["hc", "herdr"] as const) {
    await withFixture(async (fixture) => {
      const runner = new FakeRunner(fixture);
      const result = await runDelegateCommand(
        delegateArgs("--backend", backend),
        runner,
        environment(fixture),
        logbookFor(runner),
        paneFor(runner),
      );
      assert.equal(result.kind, "report", backend);
      if (result.kind !== "report") return;
      assert.notEqual(result.report.error?.code, "usage", `${backend}: ${result.report.message}`);
    });
  }
});

// Runs `bridge delegate --json` through main() with no agent pane, so the
// command builds the pane for the backend it chooses.
async function mainDelegate(
  runner: Runner,
  env: Environment,
  fake: FakeRunner,
  ...extra: string[]
): Promise<{ code: number; output: string }> {
  return captureStdout(() => main(["delegate", ...delegateArgs(...extra), "--json"], runner, env, logbookFor(fake)));
}

function outsideHerdr(fixture: Fixture): Environment {
  const env = environment(fixture);
  delete env.HERDR_ENV;
  delete env.HC_TERMINAL_ID;
  return env;
}

test("--backend hc delegates through the hc agent pane with no Herdr environment variables", async () => {
  await withFixture(async (fixture) => {
    const fake = new FakeRunner(fixture);
    const hc = new InMemoryHc(() => 0, fake);
    const herdr = new InMemoryHerdr(() => 0);
    const runner = routedRunner(fake, { hc, herdr });
    const { code, output } = await mainDelegate(runner, outsideHerdr(fixture), fake, "--backend", "hc");
    assert.equal(code, 0, output);
    runner.assertNoHerdr();
    const implementation = hc.terminals.find((terminal) => terminal.labels["nautilus.role"] === "implementation");
    assert.equal(implementation?.labels["nautilus.change"], "NBR-0006");
    assert.equal(implementation?.sent.length, 1);
  });
});

test("--backend hc --resume resumes through the hc agent pane with no Herdr environment variables", async () => {
  await withFixture(async (fixture) => {
    const { fake, hc, runner } = unlabelledWorktree(fixture);
    const { code, output } = await mainDelegate(runner, outsideHerdr(fixture), fake, "--backend", "hc", "--resume");
    assert.equal(code, 0, output);
    runner.assertNoHerdr();
    const implementation = hc.terminals.find((terminal) => terminal.labels["nautilus.role"] === "implementation");
    assert.equal(implementation?.cwd, fixture.worktree);
    assert.equal(implementation?.sent.length, 1);
  });
});

test("--backend with a backend that does not answer stops before the branch check, the claim, the worktree, and Herdr", async () => {
  const cases: Array<{
    label: string;
    backend: "hc" | "herdr";
    setUp: (hc: InMemoryHc, herdr: InMemoryHerdr) => void;
    message: RegExp;
  }> = [
    {
      label: "hc does not answer",
      backend: "hc",
      setUp: (hc) => {
        hc.failures["server status"] = { stderr: "no server" };
      },
      message: /^hc does not answer: no server Nothing was delegated\.$/,
    },
    {
      label: "unsupported hc version",
      backend: "hc",
      setUp: (hc) => {
        hc.version = "0.2.0";
      },
      message: /^hc 0\.2\.0 is not supported; .* Nothing was delegated\.$/,
    },
    {
      label: "herdr does not answer",
      backend: "herdr",
      setUp: (_hc, herdr) => {
        herdr.failures["workspace list"] = { stderr: "server not running" };
      },
      message: /^herdr does not answer: server not running Nothing was delegated\.$/,
    },
  ];
  for (const { label, backend, setUp, message } of cases) {
    await withFixture(async (fixture) => {
      const fake = new FakeRunner(fixture);
      const hc = new InMemoryHc(() => 0, fake);
      const herdr = new InMemoryHerdr(() => 0);
      setUp(hc, herdr);
      const runner = routedRunner(fake, { hc, herdr });
      const { code, output } = await mainDelegate(runner, outsideHerdr(fixture), fake, "--backend", backend);
      assert.notEqual(code, 0, label);
      const report = JSON.parse(output) as { error: { code: string; message: string; details: { claimed: boolean } } };
      assert.equal(report.error.code, "external", label);
      assert.match(report.error.message, message, label);
      assert.equal(report.error.details.claimed, false, label);
      assert.equal(
        logbookFor(fake).calls.some((call) => call.operation === "claim"),
        false,
        label,
      );
      assert.equal(
        fake.calls.some((call) => call.command === "git"),
        false,
        label,
      );
      if (backend === "hc") runner.assertNoHerdr(label);
      else
        assert.deepEqual(
          runner.calls
            .filter((call) => call.command === "herdr" || call.command === "hc")
            .map((call) => [call.command, ...call.args]),
          [["herdr", "workspace", "list"]],
          label,
        );
      assert.equal(hc.terminals.length, 0, label);
    });
  }
});

test("--resume with --backend herdr of a change herdr-core holds is refused with the other-backend message", async () => {
  await withFixture(async (fixture) => {
    const fake = new FakeRunner(fixture);
    const hc = new InMemoryHc(() => 0, fake);
    hc.addTerminal({
      argv: ["claude"],
      status: "idle",
      labels: { "nautilus.change": "NBR-0006", "nautilus.role": "implementation" },
    });
    const herdr = new InMemoryHerdr(() => 0);
    const runner = routedRunner(fake, { hc, herdr });
    const { code, output } = await mainDelegate(runner, outsideHerdr(fixture), fake, "--backend", "herdr", "--resume");
    assert.notEqual(code, 0, output);
    const report = JSON.parse(output) as { error: { code: string; message: string } };
    assert.equal(report.error.code, "refused");
    assert.match(report.error.message, /^NBR-0006 was delegated on herdr-core\. Run this command inside herdr-core;/);
    assert.equal(hc.terminals.filter((terminal) => terminal.labels["nautilus.role"] === "implementation").length, 1);
    assert.equal(
      herdr.herdrCalls().some((args) => args[0] === "agent" || args[0] === "pane"),
      false,
    );
  });
});

for (const [name, extraEnv] of [
  ["with no Herdr environment variables", {}],
  ["inside a herdr-core terminal", { HC_TERMINAL_ID: "t0" }],
] as const) {
  test(`--backend herdr delegates through the Herdr TUI agent pane ${name}`, async () => {
    await withFixture(async (fixture) => {
      const fake = new FakeRunner(fixture);
      const hc = new InMemoryHc(() => 0, fake);
      const herdr = new InMemoryHerdr(() => 0);
      herdr.newPane = { content: "agent", agent: "claude" };
      const runner = routedRunner(fake, { hc, herdr });
      const { code, output } = await mainDelegate(
        runner,
        { ...outsideHerdr(fixture), ...extraEnv },
        fake,
        "--backend",
        "herdr",
      );
      assert.equal(code, 0, output);
      const report = JSON.parse(output) as { workspace?: string };
      assert.ok(report.workspace, output);
      assert.ok(runner.calls.some((call) => call.command === "herdr"));
      assert.equal(
        hc.terminals.some((terminal) => terminal.labels["nautilus.role"] === "implementation"),
        false,
      );
    });
  });
}

test("--resume without --with-review leaves the review out of the prompt", async () => {
  await withFixture(async (fixture) => {
    seedReview(fixture, COMMIT_A, "2026-11-25T09:00:00.000Z", { spec: "findings", standards: "clean" });
    const runner = new FakeRunner(fixture);
    resumeExisting(runner);
    const result = await delegate(options({ resume: true }), {
      ...dependencies(fixture, runner),
      temporaryDirectory: fixture.root,
    });
    assert.equal(result.ok, true, result.message);
    assert.equal(sentPrompts(runner)[0].includes("Review findings not addressed"), false);
  });
});

test("help and describe list --max-reviews, --review, --with-review, and review-missing", async () => {
  const help = await captureStdout(() => main(["--help"]));
  assert.match(help.output, /bridge watch \[--backend <hc\|herdr>\] \[--poll-now\]/);
  assert.match(help.output, /--review {15}Have the agent add the nautilus-review label/);
  assert.match(help.output, /--with-review {10}With --resume, give the agent the change's latest review report\./);
  const delegateHelp = await captureStdout(() => main(["delegate", "--help"]));
  assert.equal(delegateHelp.output, help.output);
  const watchHelp = await captureStdout(() => main(["watch", "--help"]));
  assert.match(watchHelp.output, /--poll-now +Ask this machine's running watcher to poll at once\./);
  assert.doesNotMatch(watchHelp.output, /--interval|--max-agents|--max-reviews/);
  const described = await captureStdout(() => main(["describe", "--json"]));
  const description = JSON.parse(described.output) as {
    errors: Array<{ code: string; exit_code: number }>;
    commands: Array<{ name: string; errors: string[]; options: { properties: Record<string, unknown> } }>;
  };
  const command = (name: string) => description.commands.find((item) => item.name === name)!;
  assert.ok("poll-now" in command("watch").options.properties);
  assert.ok("review" in command("delegate").options.properties);
  assert.ok("with-review" in command("delegate").options.properties);
  assert.ok(command("delegate").errors.includes("review-missing"));
  assert.equal(description.errors.find((error) => error.code === "review-missing")?.exit_code, 1);
});

// herdr-core

// Sends hc and herdr commands to their fakes and the rest to the fake runner,
// through the spy that hc tests use to check that no herdr command runs.
function routedRunner(fake: FakeRunner, routes: { hc?: InMemoryHc; herdr?: InMemoryHerdr }): HerdrSpy {
  return new HerdrSpy({
    run(command, args) {
      if (command === "hc" && routes.hc) return routes.hc.run(command, args);
      if (command === "herdr" && routes.herdr) return routes.herdr.run(command, args);
      return fake.run(command, args);
    },
  });
}

test("with HC_TERMINAL_ID and HERDR_ENV set, direct herdr-core delegation creates a Git worktree without Herdr", async () => {
  await withFixture(async (fixture) => {
    const fake = new FakeRunner(fixture);
    const hc = new InMemoryHc(() => 0, fake);
    const herdr = new InMemoryHerdr(() => 0);
    herdr.missingCli = true;
    const runner = routedRunner(fake, { hc, herdr });
    const { code, output } = await captureStdout(() =>
      main(
        [
          "delegate",
          "NBR-0006",
          "--branch",
          "feat/NBR-0006-sample",
          "--base",
          "main",
          "--harness-type",
          "claude",
          "--json",
        ],
        runner,
        { ...environment(fixture), HC_TERMINAL_ID: "t0" },
        logbookFor(fake),
      ),
    );
    assert.equal(code, 0, output);
    const report = JSON.parse(output) as { worktree: string; agent: string; warnings?: string[] };
    const path = herdrStylePath(fixture.repository, "feat/NBR-0006-sample", homedir());
    assert.equal(report.worktree, path);
    assert.equal(report.agent, "claude");
    assert.equal(
      fake.calls.some(
        (call) =>
          call.command === "git" &&
          call.args.includes("worktree") &&
          call.args.includes("add") &&
          call.args.includes(path),
      ),
      true,
    );
    assert.doesNotMatch((report.warnings ?? []).join("\n"), /not grouped/);
    runner.assertNoHerdr();
    assert.equal(
      hc.calls.some((call) => call.command === "herdr-app"),
      false,
    );
    const implementation = hc.terminals.find((terminal) => terminal.labels["nautilus.role"] === "implementation")!;
    assert.deepEqual(implementation.labels, {
      "nautilus.change": "NBR-0006",
      "nautilus.role": "implementation",
      "nautilus.harness": "claude",
      "herdr.space": "nautilus-NBR-0006",
    });
    // hc runs the path the harness check found, so the holder's PATH does not matter.
    assert.deepEqual(implementation.argv, ["/opt/bin/claude"]);
    assert.equal(fake.calls.filter(({ command }) => command === "sh").length, 1);
    assert.equal(implementation.sent.length, 1);
    assert.match(implementation.sent[0], /feat\/NBR-0006-sample/);
  });
});

function repositoryShells(hc: InMemoryHc) {
  return hc.terminals.filter(
    (terminal) => terminal.labels["nautilus.role"] === "repository" && terminal.state === "live",
  );
}

async function hcDelegate(fixture: Fixture, runner: Runner, fake: FakeRunner, extra: string[] = []) {
  return captureStdout(() =>
    main(
      [
        "delegate",
        "NBR-0006",
        "--branch",
        "feat/NBR-0006-sample",
        "--base",
        "main",
        "--harness-type",
        "claude",
        "--json",
        ...extra,
      ],
      runner,
      { ...environment(fixture), HC_TERMINAL_ID: "t0" },
      logbookFor(fake),
    ),
  );
}

function existingHcWorktree(fake: FakeRunner, fixture: Fixture): void {
  fake.worktreeListResult = {
    code: 0,
    stdout:
      `worktree ${fixture.repository}\nHEAD main\nbranch refs/heads/main\n\n` +
      `worktree ${fixture.worktree}\nHEAD change\nbranch refs/heads/feat/NBR-0006-sample\n`,
    stderr: "",
  };
}

test("herdr-core resume starts a new agent with the given, recorded, or default model", async () => {
  const cases = [
    { recorded: "opus", given: undefined, expected: "opus" },
    { recorded: "opus", given: "sonnet", expected: "sonnet" },
    { recorded: null, given: undefined, expected: "default" },
  ];
  for (const item of cases) {
    await withFixture(async (fixture) => {
      const fake = new FakeRunner(fixture);
      fake.change.harness_type = "claude";
      fake.change.harness_model = item.recorded;
      existingHcWorktree(fake, fixture);
      const hc = new InMemoryHc(() => 0, fake);
      const runner = routedRunner(fake, { hc });
      const { code, output } = await captureStdout(() =>
        main(
          [
            "delegate",
            "NBR-0006",
            "--branch",
            "feat/NBR-0006-sample",
            "--base",
            "main",
            "--resume",
            "--json",
            ...(item.given ? ["--model", item.given] : []),
          ],
          runner,
          { ...environment(fixture), HC_TERMINAL_ID: "t0" },
          logbookFor(fake),
        ),
      );

      assert.equal(code, 0, output);
      const report = JSON.parse(output) as { warnings?: string[] };
      assert.equal((report.warnings ?? []).includes("the harness model applies only when a new agent starts"), false);
      const agent = hc.terminals.find((terminal) => terminal.labels["nautilus.role"] === "implementation")!;
      assert.equal(agent.labels["nautilus.model"], item.expected === "default" ? undefined : item.expected);
      assert.deepEqual(
        agent.argv,
        item.expected === "default" ? ["/opt/bin/claude"] : ["/opt/bin/claude", "--model", item.expected],
      );
    });
  }
});

test("herdr-core resume keeps a live agent and warns only for a non-default model", async () => {
  const cases = [
    { recorded: "opus", given: undefined, warning: true },
    { recorded: "opus", given: "default", warning: false },
  ];
  for (const item of cases) {
    await withFixture(async (fixture) => {
      const fake = new FakeRunner(fixture);
      fake.change.harness_type = "claude";
      fake.change.harness_model = item.recorded;
      existingHcWorktree(fake, fixture);
      const hc = new InMemoryHc(() => 0, fake);
      const live = hc.addTerminal({
        cwd: fixture.worktree,
        argv: ["/opt/bin/claude"],
        status: "idle",
        labels: {
          "nautilus.change": "NBR-0006",
          "nautilus.role": "implementation",
          "nautilus.harness": "claude",
          "herdr.space": "nautilus-NBR-0006",
        },
      });
      const runner = routedRunner(fake, { hc });
      const { code, output } = await captureStdout(() =>
        main(
          [
            "delegate",
            "NBR-0006",
            "--branch",
            "feat/NBR-0006-sample",
            "--base",
            "main",
            "--resume",
            "--json",
            ...(item.given ? ["--model", item.given] : []),
          ],
          runner,
          { ...environment(fixture), HC_TERMINAL_ID: "t0" },
          logbookFor(fake),
        ),
      );

      assert.equal(code, 0, output);
      const report = JSON.parse(output) as { warnings?: string[] };
      assert.equal(
        (report.warnings ?? []).includes("the harness model applies only when a new agent starts"),
        item.warning,
      );
      assert.equal(hc.terminals.filter((terminal) => terminal.labels["nautilus.role"] === "implementation").length, 1);
      assert.deepEqual(live.argv, ["/opt/bin/claude"]);
    });
  }
});

test("herdr-core delegation starts one kept repository shell in the main checkout before the claim and the agent", async () => {
  await withFixture(async (fixture) => {
    const fake = new FakeRunner(fixture);
    const hc = new InMemoryHc(() => 0, fake);
    const runner = routedRunner(fake, { hc });
    const logbook = logbookFor(fake);
    let shellsAtClaim = -1;
    const claim = logbook.claim.bind(logbook);
    logbook.claim = async (...args) => {
      shellsAtClaim = repositoryShells(hc).length;
      return claim(...args);
    };
    const { code, output } = await captureStdout(() =>
      main(
        [
          "delegate",
          "NBR-0006",
          "--branch",
          "feat/NBR-0006-sample",
          "--base",
          "main",
          "--harness-type",
          "claude",
          "--json",
        ],
        runner,
        { ...environment(fixture), HC_TERMINAL_ID: "t0" },
        logbook,
      ),
    );
    assert.equal(code, 0, output);
    assert.equal(shellsAtClaim, 1);
    const [shell] = repositoryShells(hc);
    assert.equal(realpathSync(shell.cwd), realpathSync(fixture.repository));
    assert.deepEqual(shell.labels, { "herdr.space": "nautilus-repo-demo", "nautilus.role": "repository" });
    assert.equal(shell.keep, true);
    assert.equal(shell.background, true);
    const runs = hc.hcCalls().filter((args) => args[0] === "run");
    assert.equal(runs.length, 2);
    assert.ok(runs[0].includes("nautilus.role=repository"));
    assert.ok(runs[1].includes("nautilus.role=implementation"));
    runner.assertNoHerdr();
  });
});

test("herdr-core delegation starts no repository shell when a live labelled terminal is in the main checkout", async () => {
  await withFixture(async (fixture) => {
    const fake = new FakeRunner(fixture);
    const hc = new InMemoryHc(() => 0, fake);
    hc.addTerminal({ cwd: `${fixture.repository}/`, labels: { "herdr.space": "sp-owner" } });
    const runner = routedRunner(fake, { hc });
    const { code, output } = await hcDelegate(fixture, runner, fake);
    assert.equal(code, 0, output);
    assert.equal(
      hc.terminals.some((terminal) => terminal.labels["nautilus.role"] === "repository"),
      false,
    );
    runner.assertNoHerdr();
  });
});

test("a herdr-core delegation and a later resume leave one repository shell, and a resume starts one when none is live", async () => {
  await withFixture(async (fixture) => {
    const fake = new FakeRunner(fixture);
    const hc = new InMemoryHc(() => 0, fake);
    const runner = routedRunner(fake, { hc });
    assert.equal((await hcDelegate(fixture, runner, fake)).code, 0);
    fake.worktreeListResult = {
      code: 0,
      stdout:
        `worktree ${fixture.repository}\nHEAD abc123\nbranch refs/heads/main\n\n` +
        `worktree ${fixture.worktree}\nHEAD abc123\nbranch refs/heads/feat/NBR-0006-sample\n`,
      stderr: "",
    };
    const agent = () =>
      hc.terminals.find(
        (terminal) => terminal.labels["nautilus.role"] === "implementation" && terminal.state === "live",
      )!;
    agent().status = "idle";
    const resumed = await hcDelegate(fixture, runner, fake, ["--resume"]);
    assert.equal(resumed.code, 0, resumed.output);
    assert.equal(repositoryShells(hc).length, 1);
    assert.equal(hc.terminals.filter((terminal) => terminal.labels["nautilus.role"] === "repository").length, 1);

    repositoryShells(hc)[0].state = "finished";
    agent().status = "idle";
    const again = await hcDelegate(fixture, runner, fake, ["--resume"]);
    assert.equal(again.code, 0, again.output);
    assert.equal(repositoryShells(hc).length, 1);
    runner.assertNoHerdr();
  });
});

test("a failed repository shell is a warning, and herdr-core delegation still sends its prompt", async () => {
  await withFixture(async (fixture) => {
    const fake = new FakeRunner(fixture);
    const hc = new InMemoryHc(() => 0, fake);
    hc.failures.run = { stderr: JSON.stringify({ error: { kind: "spawn", message: "no shell here" } }), times: 1 };
    const runner = routedRunner(fake, { hc });
    const { code, output } = await hcDelegate(fixture, runner, fake);
    assert.equal(code, 0, output);
    const report = JSON.parse(output) as { warnings: string[] };
    assert.match(report.warnings.join("\n"), /repository space: no shell here/);
    assert.equal(repositoryShells(hc).length, 0);
    const implementation = hc.terminals.find((terminal) => terminal.labels["nautilus.role"] === "implementation")!;
    assert.equal(implementation.sent.length, 1);
    runner.assertNoHerdr();
  });
});

test("direct herdr-core resume makes no Herdr call", async () => {
  await withFixture(async (fixture) => {
    const fake = new FakeRunner(fixture);
    fake.worktreeListResult = {
      code: 0,
      stdout:
        `worktree ${fixture.repository}\nHEAD abc123\nbranch refs/heads/main\n\n` +
        `worktree ${fixture.worktree}\nHEAD abc123\nbranch refs/heads/feat/NBR-0006-sample\n`,
      stderr: "",
    };
    const hc = new InMemoryHc(() => 0, fake);
    const terminal = hc.addTerminal({
      argv: ["claude"],
      status: "idle",
      labels: {
        "nautilus.change": "NBR-0006",
        "nautilus.role": "implementation",
        "nautilus.harness": "claude",
        "herdr.space": "nautilus-NBR-0006",
      },
    });
    const herdr = new InMemoryHerdr(() => 0);
    herdr.missingCli = true;
    const runner = routedRunner(fake, { hc, herdr });
    const { code, output } = await captureStdout(() =>
      main(
        [
          "delegate",
          "NBR-0006",
          "--branch",
          "feat/NBR-0006-sample",
          "--base",
          "main",
          "--harness-type",
          "claude",
          "--resume",
          "--json",
        ],
        runner,
        { ...environment(fixture), HC_TERMINAL_ID: "t0" },
        logbookFor(fake),
      ),
    );
    assert.equal(code, 0, output);
    const report = JSON.parse(output) as { warnings?: string[] };
    assert.doesNotMatch((report.warnings ?? []).join("\n"), /not grouped/);
    runner.assertNoHerdr();
    assert.equal(terminal.sent.length, 1);
  });
});

test("outside both backends delegate stops with not-in-herdr naming Herdr TUI and herdr-core", async () => {
  await withFixture(async (fixture) => {
    const runner = new FakeRunner(fixture);
    const env = environment(fixture);
    delete env.HERDR_ENV;
    const result = await delegate(options(), dependencies(fixture, runner, env));
    assert.equal(result.error?.code, "not-in-herdr");
    assert.match(result.message, /Herdr TUI/);
    assert.match(result.message, /herdr-core/);
    assert.equal(runner.calls.length, 0);
  });
});

// A branch worktree with no hc terminal for the change, such as one Herdr
// TUI opened: herdr-core treats it as an existing worktree and asks no Herdr.
function unlabelledWorktree(fixture: Fixture): {
  fake: FakeRunner;
  hc: InMemoryHc;
  herdr: InMemoryHerdr;
  runner: HerdrSpy;
} {
  const fake = new FakeRunner(fixture);
  fake.worktreeListResult = {
    code: 0,
    stdout:
      `worktree ${fixture.repository}\nHEAD abc123\nbranch refs/heads/main\n\n` +
      `worktree ${fixture.worktree}\nHEAD abc123\nbranch refs/heads/feat/NBR-0006-sample\n`,
    stderr: "",
  };
  const hc = new InMemoryHc(() => 0, fake);
  const herdr = new InMemoryHerdr(() => 0);
  herdr.addWorktree("feat/NBR-0006-sample", fixture.worktree, "workspace-1");
  return { fake, hc, herdr, runner: routedRunner(fake, { hc, herdr }) };
}

test("on herdr-core an unlabelled branch worktree stops delegate with worktree-exists without naming Herdr TUI", async () => {
  await withFixture(async (fixture) => {
    const { fake, hc, runner } = unlabelledWorktree(fixture);
    const { code, output } = await captureStdout(() =>
      main(
        [
          "delegate",
          "NBR-0006",
          "--branch",
          "feat/NBR-0006-sample",
          "--base",
          "main",
          "--harness-type",
          "claude",
          "--json",
        ],
        runner,
        { ...environment(fixture), HC_TERMINAL_ID: "t0" },
        logbookFor(fake),
      ),
    );
    assert.notEqual(code, 0);
    const report = JSON.parse(output) as { error: { code: string; message: string } };
    assert.equal(report.error.code, "worktree-exists");
    assert.match(report.error.message, /--resume/);
    assert.doesNotMatch(output, /Herdr TUI/);
    runner.assertNoHerdr();
    assert.equal(
      hc.terminals.some((terminal) => terminal.labels["nautilus.role"] === "implementation"),
      false,
    );
  });
});

test("on herdr-core --resume of an unlabelled branch worktree goes ahead without naming Herdr TUI or calling Herdr", async () => {
  await withFixture(async (fixture) => {
    const { fake, hc, runner } = unlabelledWorktree(fixture);
    const { code, output } = await captureStdout(() =>
      main(
        [
          "delegate",
          "NBR-0006",
          "--branch",
          "feat/NBR-0006-sample",
          "--base",
          "main",
          "--harness-type",
          "claude",
          "--resume",
          "--json",
        ],
        runner,
        { ...environment(fixture), HC_TERMINAL_ID: "t0" },
        logbookFor(fake),
      ),
    );
    assert.equal(code, 0, output);
    assert.doesNotMatch(output, /Herdr TUI/);
    runner.assertNoHerdr();
    const implementation = hc.terminals.find((terminal) => terminal.labels["nautilus.role"] === "implementation");
    assert.equal(implementation?.cwd, fixture.worktree);
    assert.equal(implementation?.sent.length, 1);
  });
});

test("--resume from Herdr TUI of a change delegated on herdr-core stops and names herdr-core", async () => {
  await withFixture(async (fixture) => {
    const fake = new FakeRunner(fixture);
    const hc = new InMemoryHc(() => 0);
    hc.addTerminal({
      argv: ["claude"],
      status: "idle",
      labels: { "nautilus.change": "NBR-0006", "nautilus.role": "implementation" },
    });
    const result = await delegate(options({ resume: true }), {
      ...dependencies(fixture, fake),
      runner: routedRunner(fake, { hc }),
    });
    assert.equal(result.ok, false);
    assert.equal(result.error?.code, "refused");
    assert.match(result.message, /^NBR-0006 was delegated on herdr-core\. Run this command inside herdr-core;/);
    assert.equal(preparedPane(fake), false);
  });
});

test("on herdr-core an unsupported hc version stops delegate before any other command", async () => {
  await withFixture(async (fixture) => {
    const fake = new FakeRunner(fixture);
    const hc = new InMemoryHc(() => 0, fake);
    hc.version = "0.2.0";
    const result = await delegate(options(), {
      ...dependencies(fixture, fake, { ...environment(fixture), HC_TERMINAL_ID: "t0" }),
      runner: hc,
    });
    assert.equal(result.error?.code, "external");
    assert.match(
      result.message,
      /^hc 0\.2\.0 is not supported; the Bridge needs hc \^0\.1\.22\..* Nothing was delegated\.$/,
    );
    assert.deepEqual(
      hc.calls.map((call) => call.args),
      [["--version"]],
    );
  });
});

// The command log: failed module calls of the one-shot commands.

// A runner whose module commands answer `--version` and fail everything else.
function failingModules(fixture: Fixture, failing: Array<"logbook" | "charts">): Runner {
  const versions = { logbook: "0.1.0", charts: "0.1.0" };
  return {
    run(command, args) {
      if (command === "git" && args[0] === "check-ref-format") return { code: 0, stdout: `${args[1]}\n`, stderr: "" };
      const module =
        command === process.execPath
          ? (["logbook", "charts"] as const).find((name) => args[0] === join(fixture[name], "bin", `${name}.js`))
          : undefined;
      if (!module) return { code: 2, stdout: "", stderr: "unexpected command" };
      if (args[1] === "--version")
        return { code: 0, stdout: JSON.stringify({ module, version: versions[module] }), stderr: "" };
      if (!failing.includes(module)) return { code: 0, stdout: "{}", stderr: "" };
      return {
        code: 1,
        stdout: JSON.stringify({ error: { code: "external", message: `${module} is down` } }),
        stderr: "",
      };
    },
  };
}

async function commandLogRecords(
  stateHome: string,
): Promise<Array<{ SeverityText: string; Body: string; Attributes: Record<string, unknown> }>> {
  const directory = join(stateHome, "nautilus-bridge");
  const { readdir } = await import("node:fs/promises");
  const names = (await readdir(directory).catch(() => [] as string[])).filter((name) => name.startsWith("commands-"));
  const lines = (await Promise.all(names.map((name) => readFile(join(directory, name), "utf8"))))
    .join("")
    .split("\n")
    .filter(Boolean);
  return lines.map((line) => JSON.parse(line));
}

test("a one-shot command records a failed Logbook call and keeps its output and exit code", async () => {
  await withFixture(async (fixture) => {
    const runner = failingModules(fixture, ["logbook"]);
    const environmentWith = (stateHome: string) => ({ ...environment(fixture), XDG_STATE_HOME: stateHome });
    const unwritable = join(fixture.root, "state-is-a-file");
    await writeFile(unwritable, "");
    const args = ["delegate", "NBR-0006", "--branch", "feat/NBR-0006-sample", "--base", "main", "--json"];

    const without = await captureStreams(() => main(args, runner, environmentWith(unwritable)));
    const stateHome = join(fixture.root, "state");
    const recorded = await captureStreams(() => main(args, runner, environmentWith(stateHome)));

    assert.notEqual(recorded.code, 0);
    assert.equal(recorded.code, without.code);
    assert.equal(recorded.stdout, without.stdout);
    assert.equal(recorded.stderr, "");
    const records = await commandLogRecords(stateHome);
    assert.ok(records.length >= 1);
    const [first] = records;
    assert.equal(first!.SeverityText, "WARN");
    assert.equal(first!.Attributes["event.name"], "bridge.command.module_failed");
    assert.equal(first!.Attributes["bridge.command"], "delegate");
    assert.equal(first!.Attributes.module, "logbook");
    assert.match(String(first!.Attributes["module.args"]), /^show NBR-0006/);
    assert.equal(first!.Attributes["change.id"], "NBR-0006");
    assert.equal(first!.Attributes["error.code"], "external");
    assert.equal(first!.Attributes["process.pid"], process.pid);

    // AC7: the unwritable state directory warns once and changes nothing else.
    assert.equal(without.stderr.split("\n").filter((line) => line.startsWith("bridge: warning:")).length, 1);
    assert.match(without.stderr, /state-is-a-file/);
  });
});

test("prepare and queue record their failed module calls", async () => {
  await withFixture(async (fixture) => {
    const stateHome = join(fixture.root, "state");
    const env = { ...environment(fixture), XDG_STATE_HOME: stateHome };
    await captureStreams(() => main(["prepare", "demo", "--json"], failingModules(fixture, ["charts"]), env));
    await captureStreams(() =>
      main(["queue", "NBR-0006", "--branch", "feat/NBR-0006-x", "--json"], failingModules(fixture, ["logbook"]), env),
    );
    const records = await commandLogRecords(stateHome);
    assert.ok(
      records.some(
        (record) => record.Attributes["bridge.command"] === "prepare" && record.Attributes.module === "charts",
      ),
    );
    assert.ok(
      records.some(
        (record) => record.Attributes["bridge.command"] === "queue" && record.Attributes.module === "logbook",
      ),
    );
  });
});

test("a one-shot command whose module calls succeed creates no command log file", async () => {
  await withFixture(async (fixture) => {
    const stateHome = join(fixture.root, "state");
    await captureStreams(() =>
      main(["queue", "NBR-0006", "--branch", "feat/NBR-0006-x", "--json"], failingModules(fixture, []), {
        ...environment(fixture),
        XDG_STATE_HOME: stateHome,
      }),
    );
    assert.deepEqual(await commandLogRecords(stateHome), []);
  });
});

// Repository trust (NBR-0131): the settings live in the fixture's
// ~/.config, and Claude's file is the fixture's ~/.claude.json.
function writeTrustSetting(fixture: Fixture, value: boolean): void {
  mkdirSync(join(fixture.root, ".config", "nautilus-bridge"), { recursive: true });
  writeFileSync(
    join(fixture.root, ".config", "nautilus-bridge", "settings.json"),
    JSON.stringify({ version: 1, trustRepository: value }),
  );
}

function claudeFile(fixture: Fixture): string {
  return join(fixture.root, ".claude.json");
}

function claudeTrusts(fixture: Fixture, path: string): boolean {
  if (!existsSync(claudeFile(fixture))) return false;
  const value = JSON.parse(readFileSync(claudeFile(fixture), "utf8")) as {
    projects?: Record<string, { hasTrustDialogAccepted?: boolean }>;
  };
  return value.projects?.[path]?.hasTrustDialogAccepted === true;
}

// Asserts at the claim that the trust flag is already written and no pane
// has started.
function assertTrustBeforeClaim(fixture: Fixture, runner: FakeRunner): { checked: boolean } {
  const state = { checked: false };
  const logbook = logbookFor(runner);
  const claim = logbook.claim.bind(logbook);
  logbook.claim = async (...args) => {
    assert.equal(claudeTrusts(fixture, fixture.repository), true);
    assert.equal(preparedPane(runner), false);
    state.checked = true;
    return claim(...args);
  };
  return state;
}

test("with the setting on, delegate and resume record Claude's trust before the claim on both backends", async () => {
  for (const backend of ["herdr", "hc"] as const) {
    for (const resume of [false, true]) {
      await withFixture(async (fixture) => {
        const runner = new FakeRunner(fixture);
        writeTrustSetting(fixture, true);
        if (resume) resumeExisting(runner, "claude");
        const deps = dependencies(fixture, runner);
        deps.backend = backend;
        const claimed = assertTrustBeforeClaim(fixture, runner);

        const result = await delegate(options({ harnessType: "claude", harnessTypeGiven: true, resume }), deps);

        const label = `${backend} resume=${resume}`;
        assert.equal(result.ok, true, `${label}: ${result.message}`);
        assert.equal(claimed.checked, true, label);
        assert.equal(result.trusted_repository, fixture.repository, label);
        assert.equal(result.trust_warning, undefined, label);
        assert.equal(sentPrompts(runner).length, 1, label);
        assert.equal(claudeTrusts(fixture, fixture.repository), true, label);
        assert.ok(printText(result).includes(`trusted in Claude: ${fixture.repository}\n`), label);
      });
    }
  }
});

test("with the setting on, a watcher delegation records Claude's trust on both backends", async () => {
  for (const backend of ["herdr", "hc"] as const) {
    await withFixture(async (fixture) => {
      const runner = new FakeRunner(fixture);
      writeTrustSetting(fixture, true);
      const claimed = assertTrustBeforeClaim(fixture, runner);

      const result = await delegateQueued(
        {
          changeId: "NBR-0006",
          branch: "feat/NBR-0006-sample",
          base: "main",
          harnessType: "claude",
          repoPath: fixture.repository,
          harnessChecked: true,
          harnessProgram: "/opt/bin/claude",
        },
        logbookFor(runner),
        {
          runner,
          environment: environment(fixture),
          homeDirectory: fixture.root,
          runtime: fakeRuntime(),
          agentPane: paneFor(runner),
          backend,
        },
      );

      assert.equal(result.ok, true, `${backend}: ${result.message}`);
      assert.equal(claimed.checked, true, backend);
      assert.equal(result.trusted_repository, fixture.repository, backend);
      assert.equal(sentPrompts(runner).length, 1, backend);
    });
  }
});

function copilotTrusts(fixture: Fixture, path: string): boolean {
  const file = join(fixture.root, ".copilot", "config.json");
  if (!existsSync(file)) return false;
  return ((JSON.parse(readFileSync(file, "utf8")) as { trustedFolders?: string[] }).trustedFolders ?? []).includes(
    path,
  );
}

test("with the setting on, a Copilot delegate and resume record Copilot's trust, never Claude's, on both backends", async () => {
  for (const backend of ["herdr", "hc"] as const) {
    for (const resume of [false, true]) {
      await withFixture(async (fixture) => {
        const runner = new FakeRunner(fixture);
        writeTrustSetting(fixture, true);
        if (resume) resumeExisting(runner, "copilot");
        const deps = dependencies(fixture, runner);
        deps.backend = backend;
        const claim = logbookFor(runner).claim.bind(logbookFor(runner));
        let checked = false;
        logbookFor(runner).claim = async (...args) => {
          assert.equal(copilotTrusts(fixture, fixture.repository), true);
          assert.equal(preparedPane(runner), false);
          checked = true;
          return claim(...args);
        };

        const result = await delegate(options({ harnessType: "copilot", harnessTypeGiven: true, resume }), deps);

        const label = `${backend} resume=${resume}`;
        assert.equal(result.ok, true, `${label}: ${result.message}`);
        assert.equal(checked, true, label);
        assert.equal(result.trusted_repository, fixture.repository, label);
        assert.equal(existsSync(claudeFile(fixture)), false, label);
        assert.ok(printText(result).includes(`trusted in Copilot: ${fixture.repository}\n`), label);
      });
    }
  }
});

test("a failed Copilot trust write warns and Copilot still starts", async () => {
  await withFixture(async (fixture) => {
    const runner = new FakeRunner(fixture);
    writeTrustSetting(fixture, true);
    mkdirSync(join(fixture.root, ".copilot", "config.json"), { recursive: true });

    const result = await delegate(
      options({ harnessType: "copilot", harnessTypeGiven: true }),
      dependencies(fixture, runner),
    );

    assert.equal(result.ok, true, result.message);
    assert.equal(result.trusted_repository, undefined);
    assert.match(result.trust_warning ?? "", /could not record Copilot's trust for .*cannot read/);
    assert.equal(sentPrompts(runner).length, 1);
  });
});

test("with the setting off or missing, delegate neither reads nor writes Claude's file", async () => {
  for (const setting of [false, undefined]) {
    await withFixture(async (fixture) => {
      const runner = new FakeRunner(fixture);
      if (setting !== undefined) writeTrustSetting(fixture, setting);
      const untouched = () => {
        throw new Error("Claude's file was touched");
      };
      const deps = dependencies(fixture, runner);
      deps.claudeTrust = {
        settings: claudeTrustFor(environment(fixture), fixture.root).settings,
        files: { path: claudeFile(fixture), read: untouched, write: untouched, rename: untouched, remove: untouched },
      };

      const result = await delegate(options({ harnessType: "claude", harnessTypeGiven: true }), deps);

      assert.equal(result.ok, true, result.message);
      assert.equal(result.trusted_repository, undefined);
      assert.equal(result.trust_warning, undefined);
      assert.deepEqual(result.warnings, ["kept local main: the repository has no origin remote"]);
      assert.equal(existsSync(claudeFile(fixture)), false);
      assert.equal(printText(result).includes("trusted in Claude"), false);
    });
  }
});

test("with the flag already set, delegate writes nothing and reports nothing", async () => {
  await withFixture(async (fixture) => {
    const runner = new FakeRunner(fixture);
    writeTrustSetting(fixture, true);
    const content = JSON.stringify({ projects: { [fixture.repository]: { hasTrustDialogAccepted: true } } });
    writeFileSync(claudeFile(fixture), content);

    const result = await delegate(
      options({ harnessType: "claude", harnessTypeGiven: true }),
      dependencies(fixture, runner),
    );

    assert.equal(result.ok, true, result.message);
    assert.equal(result.trusted_repository, undefined);
    assert.deepEqual(result.warnings, ["kept local main: the repository has no origin remote"]);
    assert.equal(readFileSync(claudeFile(fixture), "utf8"), content);
  });
});

test("a failed trust write warns and Claude still starts", async () => {
  await withFixture(async (fixture) => {
    const runner = new FakeRunner(fixture);
    writeTrustSetting(fixture, true);
    // A folder where Claude's file should be: the read fails.
    mkdirSync(claudeFile(fixture));

    const result = await delegate(
      options({ harnessType: "claude", harnessTypeGiven: true }),
      dependencies(fixture, runner),
    );

    assert.equal(result.ok, true, result.message);
    assert.equal(result.trusted_repository, undefined);
    assert.match(result.trust_warning ?? "", /^could not record Claude's trust for .*repository: cannot read/);
    assert.ok(result.warnings?.includes(result.trust_warning ?? ""));
    assert.equal(sentPrompts(runner).length, 1);
  });
});

test("with the setting on, a Pi delegation writes no Claude trust", async () => {
  await withFixture(async (fixture) => {
    const runner = new FakeRunner(fixture);
    writeTrustSetting(fixture, true);

    const result = await delegate(options(), dependencies(fixture, runner));

    assert.equal(result.ok, true, result.message);
    assert.equal(result.agent, "pi");
    assert.equal(result.trusted_repository, undefined);
    assert.equal(existsSync(claudeFile(fixture)), false);
  });
});

test("an invalid settings file warns and delegates without trust", async () => {
  await withFixture(async (fixture) => {
    const runner = new FakeRunner(fixture);
    mkdirSync(join(fixture.root, ".config", "nautilus-bridge"), { recursive: true });
    const settings = join(fixture.root, ".config", "nautilus-bridge", "settings.json");
    writeFileSync(settings, "{not json");

    const result = await delegate(
      options({ harnessType: "claude", harnessTypeGiven: true }),
      dependencies(fixture, runner),
    );

    assert.equal(result.ok, true, result.message);
    assert.ok(result.warnings?.some((text) => text.includes(settings)));
    assert.equal(existsSync(claudeFile(fixture)), false);
  });
});
