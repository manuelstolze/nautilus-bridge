import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { bridgeErrorOutput, errorExitCode } from "../../../src/shared/errors.ts";
import type { Change } from "../../../src/shared/logbook.ts";
import type { CommandResult, ModuleDiscovery, Runner } from "../../../src/shared/types.ts";
import { createReviewTabs, type Runtime } from "../../../src/stations/helm/agent-pane.ts";
import {
  review,
  hcReviewPaneState,
  reviewPaneState,
  type ReviewDependencies,
  type ReviewOptions,
} from "../../../src/stations/helm/review.ts";
import { parseReviewOptions, reviewText, runReviewCommand } from "../../../src/stations/helm/review-command.ts";
import { reviewForWatcher } from "../../../src/stations/helm/review-watcher.ts";
import {
  REVIEW_TEMPLATE_PATH,
  renderReviewPrompt,
  reviewAxes,
  type ReviewPromptValues,
} from "../../../src/stations/helm/review-prompt.ts";
import { createInMemoryLogbook, type InMemoryLogbook } from "../../shared/in-memory-logbook.ts";
import { InMemoryHerdr } from "./in-memory-herdr.ts";
import { HerdrSpy } from "./herdr-spy.ts";
import { InMemoryHc } from "./in-memory-hc.ts";
import { createGitWorktree } from "../../../src/stations/helm/git-worktree.ts";
import { createHcReviewTabs } from "../../../src/stations/helm/hc-agent-pane.ts";

const TEMPLATE = readFileSync(REVIEW_TEMPLATE_PATH, "utf8");
const COMMIT = "a".repeat(40);
const MERGE_BASE = "c".repeat(40);

function values(axis: string, overrides: Partial<ReviewPromptValues> = {}): ReviewPromptValues {
  return {
    change: "NBR-0006",
    worktree_path: "/worktrees/feat-NBR-0006-sample",
    branch: "feat/NBR-0006-sample",
    base: "origin/main",
    commit: COMMIT,
    merge_base: MERGE_BASE,
    document_reading: "Read the specification, plan, and task list once with these Logbook commands.",
    axis_file: `/tmp/nautilus-bridge/reviews/demo/NBR-0006/${COMMIT}/${axis}.md`,
    uncommitted_changes: false,
    ...overrides,
  };
}

test("the review axes are the template's Axis sections, Spec and Standards", () => {
  assert.deepEqual(reviewAxes(TEMPLATE), ["spec", "standards"]);
});

test("a third Axis section in the template yields a third axis", () => {
  const template = `${TEMPLATE}\n# Axis: security\n\nReview the diff against the security guide.\n`;
  assert.deepEqual(reviewAxes(template), ["spec", "standards", "security"]);
  assert.match(renderReviewPrompt(template, "security", values("security")), /security guide/);
});

test("the Spec prompt names the specification, plan, and task list and the plan deviation limits", () => {
  const prompt = renderReviewPrompt(TEMPLATE, "spec", values("spec"));
  assert.match(prompt, /approved specification, plan, and task list/);
  assert.match(prompt, /Read the specification, plan, and task list once with these Logbook commands\./);
  assert.match(
    prompt,
    /requirements and scope stay the same, no dependency is added, and no rule or configuration that others rely on/,
  );
  assert.match(
    prompt,
    /A departure from the plan within these limits is a note\. Anything else that does not match the specification, plan, or task list is a finding\./,
  );
  assert.match(
    prompt,
    /A changed file that no task's `Files:` line names is not a finding while the change stays within the specification's scope; a change outside the scope is still a finding\./,
  );
  assert.match(prompt, /nothing outside the specification's scope was changed/);
  assert.doesNotMatch(prompt, /CONTRIBUTING\.md/);
});

test("the Standards prompt names the repository's standards and no generic baseline", () => {
  const prompt = renderReviewPrompt(TEMPLATE, "standards", values("standards"));
  assert.match(prompt, /`CONSTITUTION\.md`/);
  assert.match(prompt, /`CONTRIBUTING\.md`/);
  assert.match(prompt, /Do not apply a generic baseline, code smell list, or personal preference/);
  assert.doesNotMatch(prompt, /plan deviation/i);
  assert.doesNotMatch(prompt, /long method|magic number|duplicat/i);
});

test("both prompts carry the read-only rule and name only their own axis file", () => {
  for (const axis of ["spec", "standards"]) {
    const prompt = renderReviewPrompt(TEMPLATE, axis, values(axis));
    assert.match(prompt, /Change no file in the worktree, commit nothing, and push nothing\./);
    assert.match(prompt, new RegExp(`The only file you may write is your axis file \`[^\`]*/${axis}\\.md\`\\.`));
    const other = axis === "spec" ? "standards" : "spec";
    assert.doesNotMatch(prompt, new RegExp(`/${other}\\.md`));
    assert.match(prompt, new RegExp(`axis: ${axis}`));
    assert.match(prompt, new RegExp(`commit: ${COMMIT}`));
  }
});

test("the prompt names the commit range and, with uncommitted changes, says they are not reviewed", () => {
  const clean = renderReviewPrompt(TEMPLATE, "spec", values("spec"));
  assert.match(clean, new RegExp(`diff ${MERGE_BASE} ${COMMIT}`));
  assert.doesNotMatch(clean, /uncommitted changes/);
  const dirty = renderReviewPrompt(TEMPLATE, "spec", values("spec", { uncommitted_changes: true }));
  assert.match(dirty, /The worktree has uncommitted changes\. Do not review them\./);
});

test("an axis without a section is refused", () => {
  assert.throws(() => renderReviewPrompt(TEMPLATE, "security", values("security")), /no section for axis 'security'/);
});

// The command

type World = {
  root: string;
  repository: string;
  herdr: InMemoryHerdr;
  runner: Runner;
  logbook: InMemoryLogbook;
  dependencies: ReviewDependencies;
  harness: HarnessFake;
};

// Answers the harness check's status commands: Claude is logged in and Pi
// has a model, unless a test sets another answer. Records each check.
type HarnessFake = { answers: Map<string, CommandResult>; calls: string[] };

function harnessFake(): HarnessFake {
  return { answers: new Map(), calls: [] };
}

// Every harness is found in /opt/bin unless a test answers its lookup.
function harnessAnswer(fake: HarnessFake, program: string, args: string[]): CommandResult | undefined {
  if (program === "sh" && args[1] === 'command -v "$1"') {
    return fake.answers.get(`lookup ${args[3]}`) ?? { code: 0, stdout: `/opt/bin/${args[3]}\n`, stderr: "" };
  }
  const command = program.startsWith("/opt/bin/") ? program.slice("/opt/bin/".length) : program;
  if (command === "claude" && args.join(" ") === "auth status") {
    fake.calls.push(command);
    return fake.answers.get(command) ?? { code: 0, stdout: JSON.stringify({ loggedIn: true }), stderr: "" };
  }
  if (command === "copilot" && args[0] === "--version") {
    fake.calls.push(command);
    return fake.answers.get(command) ?? { code: 0, stdout: "GitHub Copilot CLI 1.0.128.\n", stderr: "" };
  }
  if (command === "pi" && args[0] === "--list-models") {
    fake.calls.push(command);
    return fake.answers.get(command) ?? { code: 0, stdout: "provider  model\nopencode  big-pickle\n", stderr: "" };
  }
  return undefined;
}

const BRANCH = "feat/NBR-0006-sample";
const NO_CHARTS: ModuleDiscovery = {
  logbook: { command: "logbook", args: [], available: true, overridden: false },
  charts: { command: "charts", args: [], available: false, overridden: false },
  lookout: { command: "lookout", args: [], available: false, overridden: false },
};

function sh(cwd: string, args: string[]): string {
  const result = spawnSync("git", args, { cwd, encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
  return result.stdout.trim();
}

function change(overrides: Partial<Change> = {}): Change {
  return {
    id: "NBR-0006",
    volume: "nautilus",
    repository: "demo",
    slug: "sample",
    ticket: null,
    remote: null,
    branch: BRANCH,
    documents: { spec: "approved", plan: "approved", tasks: "approved" },
    mergeRequest: null,
    mergeRequestStatus: null,
    prerequisites: [],
    queued: false,
    claimedBy: "mbp",
    harnessType: "claude",
    harnessModel: null,
    reviewRequest: false,
    targetMachine: null,
    ...overrides,
  };
}

// A temporary Git repository without origin, checked out on the change's
// branch one commit after main, and a Herdr worktree for it.
function world(options: { worktree?: boolean; changes?: Change[] } = {}): World {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "bridge-review-command-")));
  const repository = join(root, "repository");
  mkdirSync(repository);
  sh(repository, ["init", "-q", "-b", "main"]);
  sh(repository, ["config", "user.email", "test@example.com"]);
  sh(repository, ["config", "user.name", "Test"]);
  sh(repository, ["config", "commit.gpgsign", "false"]);
  writeFileSync(join(repository, "a.txt"), "one\n");
  sh(repository, ["add", "."]);
  sh(repository, ["commit", "-q", "-m", "first"]);
  sh(repository, ["checkout", "-q", "-b", BRANCH]);
  writeFileSync(join(repository, "a.txt"), "two\n");
  sh(repository, ["commit", "-q", "-am", "second"]);

  let time = 0;
  const runtime: Runtime = {
    now: () => time,
    sleep: async (milliseconds) => {
      time += milliseconds;
    },
  };
  const herdr = new InMemoryHerdr(runtime.now);
  if (options.worktree !== false) {
    const worktree = herdr.addWorktree(BRANCH, repository, "workspace-1");
    herdr.addPane(worktree, { id: "pane-implementation", agent: "pi", status: "done" });
  }
  const harness = harnessFake();
  const runner: Runner = {
    run(command, args) {
      const checked = harnessAnswer(harness, command, args);
      if (checked) return checked;
      if (command === "herdr") return herdr.run(command, args);
      // hc holds no terminal of the change.
      if (command === "hc") return { code: 0, stdout: JSON.stringify({ terminals: [] }), stderr: "" };
      // The Logbook only answers the version check; the in-memory Logbook
      // answers the rest.
      if (command === "logbook")
        return { code: 0, stdout: JSON.stringify({ module: "logbook", version: "0.1.0" }), stderr: "" };
      const result = spawnSync(command, args, { encoding: "utf8" });
      return { code: result.status ?? 1, stdout: result.stdout ?? "", stderr: result.stderr ?? "" };
    },
  };
  const logbook = createInMemoryLogbook({ changes: options.changes ?? [change()] });
  return {
    root,
    repository,
    herdr,
    runner,
    logbook,
    harness,
    dependencies: {
      runner,
      environment: { HERDR_ENV: "1" },
      homeDirectory: root,
      templatePath: REVIEW_TEMPLATE_PATH,
      temporaryDirectory: root,
      logbook,
      modules: NO_CHARTS,
      reviewTabs: createReviewTabs({ runner, runtime }),
      now: () => new Date("2026-11-25T10:00:00.000Z"),
      timeoutMs: 5_000,
    },
  };
}

function options(overrides: Partial<ReviewOptions> = {}): ReviewOptions {
  return { changeId: "NBR-0006", unrecorded: false, json: false, ...overrides };
}

async function withWorld(setup: Parameters<typeof world>[0], body: (world: World) => Promise<void>): Promise<void> {
  const current = world(setup);
  try {
    await body(current);
  } finally {
    rmSync(current.root, { recursive: true, force: true });
  }
}

function tabPanes(herdr: InMemoryHerdr) {
  return herdr.tabs.map((tab) => ({ label: tab.label, workspace: tab.workspaceId, pane: herdr.pane(tab.paneId)! }));
}

test("a recorded change opens one tab per axis in its worktree, each with its axis prompt", async () => {
  await withWorld({}, async ({ herdr, repository, logbook, root, dependencies }) => {
    const report = await review(options({ repoPath: repository }), dependencies);
    assert.equal(report.ok, true, report.message);
    const tabs = tabPanes(herdr);
    assert.deepEqual(
      tabs.map(({ label, workspace }) => ({ label, workspace })),
      [
        { label: "review spec", workspace: "workspace-1" },
        { label: "review standards", workspace: "workspace-1" },
      ],
    );
    for (const [index, axis] of ["spec", "standards"].entries()) {
      const { pane } = tabs[index];
      assert.equal(pane.cwd, repository);
      assert.deepEqual(pane.keys, ["c"]);
      const prompt = pane.sent.at(-1)!;
      assert.match(prompt, new RegExp(`review agent for the ${axis === "spec" ? "Spec" : "Standards"} review axis`));
      assert.match(prompt, new RegExp(`/${axis}\\.md\``));
      assert.match(prompt, /logbook show NBR-0006 --document spec --json/);
      assert.equal(prompt.includes("frontmatter.status"), false);
    }
    assert.equal(herdr.pane("pane-implementation")!.sent.length, 0);
    assert.deepEqual(
      report.tabs?.map((tab) => [tab.axis, tab.ok, tab.harness_type]),
      [
        ["spec", true, "claude"],
        ["standards", true, "claude"],
      ],
    );
    assert.equal(report.report, join(root, "nautilus-bridge", "reviews", "demo", "NBR-0006", report.commit!));
    assert.deepEqual(
      logbook.calls.map((call) => call.operation),
      ["show"],
    );
  });
});

test("a review covers the branch head against its merge base and records it in review.json", async () => {
  await withWorld({}, async ({ repository, dependencies }) => {
    const head = sh(repository, ["rev-parse", "HEAD"]);
    const mergeBase = sh(repository, ["rev-parse", "main"]);
    const report = await review(options({ repoPath: repository }), dependencies);
    assert.equal(report.commit, head);
    assert.equal(report.merge_base, mergeBase);
    assert.equal(report.base, "main");
    const written = JSON.parse(readFileSync(join(report.report!, "review.json"), "utf8"));
    assert.deepEqual(written, {
      repository: "demo",
      change: "NBR-0006",
      commit: head,
      merge_base: mergeBase,
      base: "main",
      axes: ["spec", "standards"],
      started_at: "2026-11-25T10:00:00.000Z",
      uncommitted_changes: false,
      started_by: "command",
      panes: Object.fromEntries(report.tabs!.map((tab) => [tab.axis, tab.pane])),
    });
    assert.deepEqual(
      report.tabs!.map((tab) => typeof tab.pane),
      ["string", "string"],
    );
  });
});

test("a review the watcher starts records it as the starter", async () => {
  await withWorld({}, async ({ repository, dependencies }) => {
    const report = await review(options({ repoPath: repository, startedBy: "watcher" }), dependencies);
    assert.equal(report.ok, true, report.message);
    const written = JSON.parse(readFileSync(join(report.report!, "review.json"), "utf8"));
    assert.equal(written.started_by, "watcher");
    assert.equal(written.ended, undefined);
  });
});

test("uncommitted changes are recorded in review.json and named in the prompt", async () => {
  await withWorld({}, async ({ herdr, repository, dependencies }) => {
    writeFileSync(join(repository, "b.txt"), "untracked\n");
    const report = await review(options({ repoPath: repository }), dependencies);
    assert.equal(report.uncommitted_changes, true);
    assert.equal(JSON.parse(readFileSync(join(report.report!, "review.json"), "utf8")).uncommitted_changes, true);
    for (const { pane } of tabPanes(herdr))
      assert.match(pane.sent.at(-1)!, /The worktree has uncommitted changes\. Do not review them\./);
  });
});

test("--harness-type overrides the recorded harness type", async () => {
  await withWorld({}, async ({ herdr, repository, dependencies }) => {
    const report = await review(options({ repoPath: repository, harnessType: "pi" }), dependencies);
    assert.equal(report.ok, true, report.message);
    for (const { pane } of tabPanes(herdr)) assert.deepEqual(pane.keys, ["p"]);
  });
});

test("without a given or recorded harness type each tab leaves the picker to the change owner", async () => {
  await withWorld({ changes: [change({ harnessType: null })] }, async ({ herdr, repository, dependencies }) => {
    const report = await review(options({ repoPath: repository }), dependencies);
    const tabs = tabPanes(herdr);
    assert.equal(tabs.length, 2);
    for (const { pane } of tabs) {
      assert.equal(pane.content, "picker");
      assert.deepEqual(pane.keys, []);
    }
    assert.equal(report.ok, false);
    assert.match(report.message, /No harness type was picked/);
  });
});

test("a known harness that fails the harness check starts no review agent", async () => {
  await withWorld({}, async ({ herdr, harness, repository, root, dependencies }) => {
    harness.answers.set("claude", { code: 0, stdout: JSON.stringify({ loggedIn: false }), stderr: "" });
    const report = await review(options({ repoPath: repository }), dependencies);
    assert.equal(report.ok, false);
    assert.equal(report.error?.code, "external");
    assert.match(
      report.message,
      /^Claude is not logged in on this machine .*claude auth login.* Nothing was reviewed\.$/,
    );
    assert.deepEqual(harness.calls, ["claude"]);
    assert.equal(herdr.tabs.length, 0);
    assert.equal(existsSync(join(root, "nautilus-bridge", "reviews")), false);
  });
  await withWorld({}, async ({ herdr, harness, repository, dependencies }) => {
    harness.answers.set("pi", { code: 0, stdout: "No models available\n", stderr: "" });
    const report = await review(options({ repoPath: repository, harnessType: "pi" }), dependencies);
    assert.equal(report.ok, false);
    assert.match(report.message, /^Pi has no model on this machine .*\/login.* Nothing was reviewed\.$/);
    assert.equal(herdr.tabs.length, 0);
  });
});

test("with the Herdr TUI picker and no known harness, review runs no harness check", async () => {
  await withWorld({ changes: [change({ harnessType: null })] }, async ({ harness, repository, dependencies }) => {
    await review(options({ repoPath: repository }), dependencies);
    assert.deepEqual(harness.calls, []);
  });
});

test("on herdr-core a harness that fails the check starts no review terminal", async () => {
  const world = hcWorld();
  try {
    world.harness.answers.set("claude", { code: 1, stdout: "", stderr: "Not logged in" });
    const report = await review(options({ repoPath: world.repository }), world.dependencies);
    assert.equal(report.ok, false);
    assert.match(
      report.message,
      /^Claude is not logged in .*Not logged in.*claude auth login.* Nothing was reviewed\.$/,
    );
    assert.equal(world.hc.terminals.filter((terminal) => terminal.labels["nautilus.role"] === "review").length, 0);
  } finally {
    world.cleanup();
  }
});

test("on herdr-core a harness that is not on PATH starts no review terminal", async () => {
  const world = hcWorld();
  try {
    world.harness.answers.set("lookup claude", { code: 1, stdout: "", stderr: "" });
    const report = await review(options({ repoPath: world.repository }), world.dependencies);
    assert.equal(report.ok, false);
    assert.equal(report.error?.code, "external");
    assert.equal(
      report.message,
      "Claude is not on this machine's PATH (command -v claude finds nothing). Install it or add it to PATH, then try again. Nothing was reviewed.",
    );
    assert.deepEqual(world.harness.calls, []);
    assert.equal(world.hc.terminals.filter((terminal) => terminal.labels["nautilus.role"] === "review").length, 0);
  } finally {
    world.cleanup();
  }
});

test("an unrecorded change with --branch opens the same two tabs without a Logbook call", async () => {
  await withWorld({}, async ({ herdr, repository, logbook, root, dependencies }) => {
    const folder = join(root, "nautilus-bridge", "demo", "sample");
    mkdirSync(folder, { recursive: true });
    for (const name of ["spec", "plan", "tasks"])
      writeFileSync(join(folder, `${name}.md`), "---\nstatus: approved\n---\n");
    const report = await review(
      options({ changeId: "demo/sample", unrecorded: true, branch: BRANCH, repoPath: repository, harnessType: "pi" }),
      dependencies,
    );
    assert.equal(report.ok, true, report.message);
    assert.equal(tabPanes(herdr).length, 2);
    const prompt = tabPanes(herdr)[0].pane.sent.at(-1)!;
    assert.ok(prompt.includes(`Read the specification \`${join(folder, "spec.md")}\``), prompt);
    assert.equal(prompt.includes("frontmatter.status"), false);
    assert.equal(report.report, join(root, "nautilus-bridge", "reviews", "demo", "sample", report.commit!));
    assert.deepEqual(logbook.calls, []);
  });
});

test("a repository without origin is reviewed against its local base", async () => {
  await withWorld({}, async ({ repository, dependencies }) => {
    assert.equal(spawnSync("git", ["-C", repository, "remote"], { encoding: "utf8" }).stdout.trim(), "");
    const report = await review(options({ repoPath: repository }), dependencies);
    assert.equal(report.ok, true, report.message);
    assert.equal(report.base, "main");
  });
});

test("without a worktree on this machine the review stops with worktree-missing and opens no tab", async () => {
  await withWorld({ worktree: false }, async ({ herdr, repository, root, dependencies }) => {
    const report = await review(options({ repoPath: repository }), dependencies);
    assert.equal(report.ok, false);
    assert.equal(report.error?.code, "worktree-missing");
    assert.equal(errorExitCode(report.error!), 1);
    assert.match(report.message, new RegExp(`No worktree for branch ${BRANCH} exists on this machine`));
    assert.equal(
      herdr.herdrCalls().some((args) => args[0] === "tab"),
      false,
    );
    assert.equal(existsSync(join(root, "nautilus-bridge", "reviews")), false);
  });
});

test("with --json a missing worktree follows the shared error shape", async () => {
  await withWorld({ worktree: false }, async ({ runner, repository, logbook, dependencies }) => {
    const result = await runReviewCommand(
      ["NBR-0006", "--repo-path", repository, "--json"],
      runner,
      { HERDR_ENV: "1", PATH: "" },
      {
        logbook,
        reviewTabs: dependencies.reviewTabs,
        modules: NO_CHARTS,
        temporaryDirectory: dependencies.temporaryDirectory,
      },
    );
    assert.equal(result.kind, "report");
    const { code, report, json } = result as Extract<typeof result, { kind: "report" }>;
    assert.equal(code, 1);
    assert.equal(json, true);
    assert.deepEqual(Object.keys(bridgeErrorOutput(report.error!).error), ["code", "message", "details"]);
    assert.equal(bridgeErrorOutput(report.error!).error.code, "worktree-missing");
  });
});

test("an unsafe report path stops before any Herdr tab", async () => {
  await withWorld({}, async ({ herdr, repository, root, dependencies }) => {
    const elsewhere = mkdtempSync(join(tmpdir(), "bridge-review-elsewhere-"));
    try {
      mkdirSync(join(root, "nautilus-bridge", "reviews"), { recursive: true });
      symlinkSync(elsewhere, join(root, "nautilus-bridge", "reviews", "demo"));
      const report = await review(options({ repoPath: repository }), dependencies);
      assert.equal(report.ok, false);
      assert.equal(report.error?.code, "refused");
      assert.match(report.message, /is a link/);
      assert.equal(
        herdr.herdrCalls().some((args) => args[0] === "tab"),
        false,
      );
    } finally {
      rmSync(elsewhere, { recursive: true, force: true });
    }
  });
});

test("a failed second tab keeps the first and reports both outcomes", async () => {
  await withWorld({}, async ({ herdr, repository, dependencies }) => {
    herdr.failures["tab create"] = { stderr: "too many tabs", times: 0 };
    let opened = 0;
    const tabs = dependencies.reviewTabs;
    dependencies.reviewTabs = {
      async open(tabOptions) {
        opened += 1;
        if (opened === 2) herdr.failures["tab create"] = { stderr: "too many tabs" };
        return tabs.open(tabOptions);
      },
    };
    const report = await review(options({ repoPath: repository }), dependencies);
    assert.equal(report.ok, false);
    assert.equal(report.error?.code, "external");
    assert.deepEqual(
      report.tabs?.map((tab) => [tab.axis, tab.ok]),
      [
        ["spec", true],
        ["standards", false],
      ],
    );
    assert.match(
      report.message,
      /Review started in 1 of 2 tabs\. standards: Could not open a Herdr tab: too many tabs/,
    );
    assert.equal(herdr.tabs.length, 1);
    assert.match(herdr.pane(herdr.tabs[0].paneId)!.sent.at(-1)!, /Spec review axis/);
  });
});

test("a recorded branch that differs from --branch is refused", async () => {
  await withWorld({}, async ({ herdr, repository, dependencies }) => {
    const report = await review(options({ repoPath: repository, branch: "other" }), dependencies);
    assert.equal(report.error?.code, "branch-mismatch");
    assert.equal(herdr.herdrCalls().length, 0);
  });
});

test("an unknown option is a usage error", async () => {
  const result = await runReviewCommand(
    ["NBR-0006", "--resume"],
    { run: () => ({ code: 1, stdout: "", stderr: "" }) },
    {},
  );
  assert.equal(result.kind, "report");
  const { code, report } = result as Extract<typeof result, { kind: "report" }>;
  assert.equal(code, 1);
  assert.equal(report.error?.code, "usage");
  assert.equal(report.message, "unknown option: --resume");
  assert.deepEqual(parseReviewOptions(["NBR-0006", "--harness-type", "vim"]), {
    error: "--harness-type must be one of pi, claude, copilot",
  });
  assert.equal(parseReviewOptions(["--help"]), "help");
});

test("a value with a leading dash is a usage error", async () => {
  const result = await runReviewCommand(
    ["NBR-0001", "--harness-type", "-x", "--json"],
    { run: () => ({ code: 1, stdout: "", stderr: "" }) },
    {},
  );
  assert.equal(result.kind, "report");
  const { code, report, json } = result as Extract<typeof result, { kind: "report" }>;
  assert.equal(code, 1);
  assert.equal(json, true);
  assert.equal(report.error?.code, "usage");
  assert.equal(report.message, "--harness-type needs a value, not -x");
});

// Watcher reviews (NBR-0073)

test("a watcher review uses its template text when the file is broken", async () => {
  await withWorld({}, async ({ herdr, repository, root, logbook, dependencies }) => {
    const templatePath = join(root, "broken-review-template.md");
    const template = TEMPLATE.replace("# Prompt", "# Prompt\nPinned watcher review template");
    writeFileSync(templatePath, "{{unknown}}\\n");

    const report = await reviewForWatcher(
      { changeId: "NBR-0006", repoPath: repository, commit: sh(repository, ["rev-parse", "HEAD"]) },
      logbook,
      {
        runner: dependencies.runner,
        environment: dependencies.environment,
        homeDirectory: root,
        temporaryDirectory: root,
        templatePath,
        template,
        reviewTabs: dependencies.reviewTabs,
        modules: dependencies.modules,
      },
    );

    assert.equal(report.ok, true, report.message);
    assert.equal(herdr.tabs.length, 2);
    for (const { pane } of tabPanes(herdr)) {
      assert.ok(pane.sent.at(-1)!.includes("Pinned watcher review template"));
      assert.doesNotMatch(pane.sent.at(-1)!, /unknown value/);
    }
  });
});

test("a hand-run review still reads its template file when it runs", async () => {
  await withWorld({}, async ({ herdr, repository, root, dependencies }) => {
    const templatePath = join(root, "broken-review-template.md");
    writeFileSync(templatePath, "{{unknown}}\\n");

    const report = await review(options({ repoPath: repository }), { ...dependencies, templatePath });

    assert.equal(report.ok, false);
    assert.match(report.message, /review prompt template has no axis/);
    assert.equal(herdr.tabs.length, 0);
  });
});

test("a watcher review of another commit than the worktree's head reviews nothing", async () => {
  await withWorld({}, async ({ herdr, repository, root, dependencies }) => {
    const head = sh(repository, ["rev-parse", "HEAD"]);
    const report = await review(
      options({ repoPath: repository, startedBy: "watcher", commit: "f".repeat(40) }),
      dependencies,
    );
    assert.equal(report.ok, false);
    assert.equal(report.error?.code, "refused");
    assert.equal(report.report, undefined);
    assert.match(
      report.message,
      new RegExp(`head commit ${head} is not the merge request's head commit ${"f".repeat(40)}`),
    );
    assert.equal(herdr.tabs.length, 0);
    assert.equal(existsSync(join(root, "nautilus-bridge", "reviews")), false);

    const matching = await review(options({ repoPath: repository, startedBy: "watcher", commit: head }), dependencies);
    assert.equal(matching.ok, true, matching.message);
  });
});

test("the review pane state is the agent status, gone for a pane Herdr no longer lists, and unknown without an answer", async () => {
  await withWorld({}, async ({ herdr, runner, repository, dependencies }) => {
    const report = await review(options({ repoPath: repository }), dependencies);
    const pane = report.tabs![0].pane!;
    assert.equal(reviewPaneState(runner, pane), "working");
    herdr.pane(pane)!.status = "idle";
    assert.equal(reviewPaneState(runner, pane), "idle");
    herdr.panes.splice(herdr.panes.indexOf(herdr.pane(pane)!), 1);
    assert.equal(reviewPaneState(runner, pane), "gone");
    herdr.failures["pane list"] = {};
    assert.equal(reviewPaneState(runner, pane), "unknown");
  });
});

// herdr-core

// A repository on main, a linked Git worktree on the change's branch one
// commit later at the Herdr TUI path, and an in-memory hc. Git runs for real.
function hcWorld(changes: Change[] = [change()], herdr?: InMemoryHerdr) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "bridge-review-hc-")));
  const repository = join(root, "repository");
  mkdirSync(repository);
  for (const args of [
    ["init", "-q", "-b", "main"],
    ["config", "user.email", "test@example.com"],
    ["config", "user.name", "Test"],
    ["config", "commit.gpgsign", "false"],
    ["commit", "-q", "--allow-empty", "-m", "first"],
  ])
    sh(repository, args);
  const home = join(root, "home");
  const worktree = createGitWorktree(gitRunner, repository, BRANCH, "main", home).path;
  writeFileSync(join(worktree, "a.txt"), "two\n");
  sh(worktree, ["add", "."]);
  sh(worktree, ["commit", "-q", "-m", "second"]);

  let time = 0;
  const runtime: Runtime = {
    now: () => time,
    sleep: async (milliseconds) => {
      time += milliseconds;
    },
  };
  const harness = harnessFake();
  const hc = new InMemoryHc(runtime.now, {
    run(command, args) {
      const checked = harnessAnswer(harness, command, args);
      if (checked) return checked;
      if (command === "logbook")
        return { code: 0, stdout: JSON.stringify({ module: "logbook", version: "0.1.0" }), stderr: "" };
      if (command === "herdr" && herdr) return herdr.run(command, args);
      return gitRunner.run(command, args);
    },
  });
  const logbook = createInMemoryLogbook({ changes });
  const spy = new HerdrSpy(hc);
  const dependencies: ReviewDependencies = {
    runner: spy,
    environment: { HC_TERMINAL_ID: "t0", HERDR_ENV: "1" },
    homeDirectory: root,
    templatePath: REVIEW_TEMPLATE_PATH,
    temporaryDirectory: root,
    logbook,
    modules: NO_CHARTS,
    reviewTabs: createHcReviewTabs({ runner: spy, runtime }),
    now: () => new Date("2026-11-25T10:00:00.000Z"),
    timeoutMs: 5_000,
  };
  return {
    root,
    repository,
    worktree,
    hc,
    spy,
    harness,
    dependencies,
    cleanup: () => rmSync(root, { recursive: true, force: true }),
  };
}

const gitRunner: Runner = {
  run(command, args) {
    if (command !== "git") return { code: 2, stdout: "", stderr: `unexpected command: ${command}` };
    const result = spawnSync(command, args, { encoding: "utf8" });
    return { code: result.status ?? 1, stdout: result.stdout ?? "", stderr: result.stderr ?? "" };
  },
};

test("on herdr-core a Copilot review starts copilot without --allow-all-tools", async () => {
  const world = hcWorld([change({ harnessType: "copilot" })]);
  try {
    const report = await review(options({ repoPath: world.repository }), world.dependencies);
    assert.equal(report.ok, true, report.message);
    const reviewers = world.hc.terminals.filter((terminal) => terminal.labels["nautilus.role"] === "review");
    assert.ok(reviewers.length > 0);
    for (const terminal of reviewers) {
      assert.deepEqual(terminal.argv, ["/opt/bin/copilot"]);
      assert.equal(terminal.labels["nautilus.harness"], "copilot");
    }
  } finally {
    world.cleanup();
  }
});

test("on herdr-core a review opens one labelled hc terminal per axis and records their addresses", async () => {
  const world = hcWorld();
  try {
    const report = await review(options({ repoPath: world.repository }), world.dependencies);
    assert.equal(report.ok, true, report.message);
    assert.equal(report.worktree, world.worktree);
    assert.equal(report.workspace, undefined);
    // The repository space comes first, then one terminal per axis.
    const [shell, ...axisTerminals] = world.hc.terminals;
    assert.equal(shell.cwd, world.repository);
    assert.deepEqual(shell.labels, { "herdr.space": "nautilus-repo-demo", "nautilus.role": "repository" });
    assert.equal(shell.keep, true);
    assert.deepEqual(
      axisTerminals.map((terminal) => [terminal.cwd, terminal.argv, terminal.labels]),
      [
        [
          world.worktree,
          ["/opt/bin/claude"],
          {
            "nautilus.change": "NBR-0006",
            "nautilus.role": "review",
            "nautilus.axis": "spec",
            "nautilus.harness": "claude",
            "herdr.space": "nautilus-NBR-0006",
          },
        ],
        [
          world.worktree,
          ["/opt/bin/claude"],
          {
            "nautilus.change": "NBR-0006",
            "nautilus.role": "review",
            "nautilus.axis": "standards",
            "nautilus.harness": "claude",
            "herdr.space": "nautilus-NBR-0006",
          },
        ],
      ],
    );
    for (const [index, axis] of ["spec", "standards"].entries()) {
      const { sent } = axisTerminals[index];
      assert.equal(sent.length, 1);
      assert.match(sent[0], new RegExp(`/${axis}\\.md\``));
    }
    assert.deepEqual(
      report.tabs?.map((tab) => [tab.axis, tab.ok, tab.pane, tab.harness_type]),
      [
        ["spec", true, "t2", "claude"],
        ["standards", true, "t3", "claude"],
      ],
    );
    const recorded = JSON.parse(readFileSync(join(report.report!, "review.json"), "utf8")) as {
      panes: Record<string, string>;
    };
    assert.deepEqual(recorded.panes, { spec: "t2", standards: "t3" });
    world.spy.assertNoHerdr();
    assert.equal(
      world.hc.calls.some((call) => call.command === "herdr-app"),
      false,
    );
    assert.equal(hcReviewPaneState(world.hc, "t2"), "working");
    axisTerminals[0].state = "finished";
    assert.equal(hcReviewPaneState(world.hc, "t2"), "gone");
    assert.equal(hcReviewPaneState(world.hc, "t99"), "gone");
  } finally {
    world.cleanup();
  }
});

test("on herdr-core a review with a live space in the main checkout starts no repository shell", async () => {
  const world = hcWorld();
  try {
    world.hc.addTerminal({ cwd: world.repository, labels: { "herdr.space": "sp-owner" } });
    const report = await review(options({ repoPath: world.repository }), world.dependencies);
    assert.equal(report.ok, true, report.message);
    assert.equal(
      world.hc.terminals.some((terminal) => terminal.labels["nautilus.role"] === "repository"),
      false,
    );
    assert.equal(world.hc.terminals.filter((terminal) => terminal.labels["nautilus.role"] === "review").length, 2);
    world.spy.assertNoHerdr();
  } finally {
    world.cleanup();
  }
});

test("on herdr-core a failed repository shell is a warning and the review still opens its terminals", async () => {
  const world = hcWorld();
  try {
    world.hc.failures.run = {
      stderr: JSON.stringify({ error: { kind: "spawn", message: "no shell here" } }),
      times: 1,
    };
    const report = await review(options({ repoPath: world.repository }), world.dependencies);
    assert.equal(report.ok, true, report.message);
    assert.match((report.warnings ?? []).join("\n"), /repository space: no shell here/);
    assert.equal(
      world.hc.terminals.some((terminal) => terminal.labels["nautilus.role"] === "repository"),
      false,
    );
    assert.equal(world.hc.terminals.filter((terminal) => terminal.labels["nautilus.role"] === "review").length, 2);
    world.spy.assertNoHerdr();
  } finally {
    world.cleanup();
  }
});

test("on herdr-core a review without a harness type opens no terminal, because there is no picker", async () => {
  const world = hcWorld([change({ harnessType: null })]);
  try {
    const report = await review(options({ repoPath: world.repository }), world.dependencies);
    assert.equal(report.ok, false);
    assert.match(report.message, /herdr-core has no harness picker\. Pass --harness-type <pi\|claude\|copilot>/);
    assert.equal(world.hc.terminals.filter((terminal) => terminal.labels["nautilus.role"] === "review").length, 0);
  } finally {
    world.cleanup();
  }
});

test("a review from herdr-core of a worktree Herdr TUI holds goes ahead without asking Herdr", async () => {
  const herdr = new InMemoryHerdr(() => 0);
  const world = hcWorld([change()], herdr);
  try {
    herdr.addWorktree(BRANCH, world.worktree, "workspace-1");
    const report = await review(options({ repoPath: world.repository }), world.dependencies);
    assert.equal(report.ok, true, report.message);
    assert.doesNotMatch(report.message, /Herdr TUI/);
    assert.deepEqual(herdr.herdrCalls(), []);
    world.spy.assertNoHerdr();
  } finally {
    world.cleanup();
  }
});

test("a review from Herdr TUI of a change delegated on herdr-core stops and names herdr-core", async () => {
  await withWorld({}, async ({ herdr, repository, runner, dependencies }) => {
    const hc = new InMemoryHc(() => 0);
    hc.addTerminal({
      argv: ["claude"],
      status: "idle",
      labels: { "nautilus.change": "NBR-0006", "nautilus.role": "implementation" },
    });
    const routed: Runner = {
      run: (command, args) => (command === "hc" ? hc.run(command, args) : runner.run(command, args)),
    };
    const report = await review(options({ repoPath: repository }), { ...dependencies, runner: routed });
    assert.equal(report.ok, false);
    assert.equal(report.error?.code, "refused");
    assert.match(report.message, /^NBR-0006 was delegated on herdr-core\. Run this command inside herdr-core;/);
    assert.equal(herdr.tabs.length, 0);
  });
});

test("review with both HC_TERMINAL_ID and HERDR_ENV uses herdr-core, and outside both stops naming both", async () => {
  const world = hcWorld();
  try {
    const result = await runReviewCommand(
      ["NBR-0006", "--repo-path", world.repository, "--json"],
      world.hc,
      world.dependencies.environment,
      {
        logbook: world.dependencies.logbook,
        modules: NO_CHARTS,
        temporaryDirectory: world.root,
      },
    );
    assert.equal(result.kind, "report");
    if (result.kind !== "report") return;
    assert.equal(result.report.ok, true, result.report.message);
    assert.equal(world.hc.terminals.filter((terminal) => terminal.labels["nautilus.role"] === "review").length, 2);

    const outside = await review(options({ repoPath: world.repository }), { ...world.dependencies, environment: {} });
    assert.equal(outside.error?.code, "not-in-herdr");
    assert.match(outside.message, /Herdr TUI.*herdr-core/);
  } finally {
    world.cleanup();
  }
});

test("on herdr-core an unsupported hc version stops the review", async () => {
  const world = hcWorld();
  try {
    world.hc.version = "0.0.9";
    const report = await review(options({ repoPath: world.repository }), world.dependencies);
    assert.equal(report.error?.code, "external");
    assert.match(report.message, /^hc 0\.0\.9 is not supported.* Nothing was reviewed\.$/);
    assert.equal(world.hc.terminals.length, 0);
  } finally {
    world.cleanup();
  }
});

// Repository trust (NBR-0131): the settings live in the world's ~/.config,
// and Claude's file is the world's ~/.claude.json.
function writeTrustSetting(root: string, value: boolean): void {
  mkdirSync(join(root, ".config", "nautilus-bridge"), { recursive: true });
  writeFileSync(
    join(root, ".config", "nautilus-bridge", "settings.json"),
    JSON.stringify({ version: 1, trustRepository: value }),
  );
}

function claudeTrusts(root: string, path: string): boolean {
  const file = join(root, ".claude.json");
  if (!existsSync(file)) return false;
  const value = JSON.parse(readFileSync(file, "utf8")) as {
    projects?: Record<string, { hasTrustDialogAccepted?: boolean }>;
  };
  return value.projects?.[path]?.hasTrustDialogAccepted === true;
}

function copilotTrusts(root: string, path: string): boolean {
  const file = join(root, ".copilot", "config.json");
  if (!existsSync(file)) return false;
  return ((JSON.parse(readFileSync(file, "utf8")) as { trustedFolders?: string[] }).trustedFolders ?? []).includes(
    path,
  );
}

// Asserts at every tab that opens that the trust flag is already written.
function assertTrustBeforeTabs(dependencies: ReviewDependencies, root: string, path: string): { opened: number } {
  const state = { opened: 0 };
  const open = dependencies.reviewTabs.open.bind(dependencies.reviewTabs);
  dependencies.reviewTabs = {
    ...dependencies.reviewTabs,
    open: async (...args) => {
      assert.equal(claudeTrusts(root, path), true);
      state.opened += 1;
      return open(...args);
    },
  };
  return state;
}

test("with the setting on, review on Herdr TUI records Claude's trust before its tabs, also for the picker", async () => {
  for (const harnessType of ["claude", null] as const) {
    await withWorld({ changes: [change({ harnessType })] }, async ({ repository, root, dependencies }) => {
      writeTrustSetting(root, true);
      const tabs = assertTrustBeforeTabs(dependencies, root, repository);

      const report = await review(options({ repoPath: repository }), dependencies);

      // With the picker, no one picks a harness here, so the tabs time out
      // after the trust step.
      if (harnessType === "claude") assert.equal(report.ok, true, report.message);
      assert.ok(tabs.opened > 0);
      assert.equal(report.trusted_repository, repository);
      const tools = harnessType === "claude" ? "Claude" : "Claude and Copilot";
      assert.ok(reviewText(report).includes(`trusted in ${tools}: ${repository}\n`));
      assert.equal(copilotTrusts(root, repository), harnessType === null);
    });
  }
});

test("a Copilot review records only Copilot's trust, before its tabs", async () => {
  await withWorld({ changes: [change({ harnessType: "copilot" })] }, async ({ repository, root, dependencies }) => {
    writeTrustSetting(root, true);
    const open = dependencies.reviewTabs.open.bind(dependencies.reviewTabs);
    let opened = 0;
    dependencies.reviewTabs = {
      ...dependencies.reviewTabs,
      open: async (...args) => {
        assert.equal(copilotTrusts(root, repository), true);
        opened += 1;
        return open(...args);
      },
    };

    const report = await review(options({ repoPath: repository }), dependencies);

    assert.equal(report.ok, true, report.message);
    assert.ok(opened > 0);
    assert.equal(report.trusted_in, "Copilot");
    assert.ok(reviewText(report).includes(`trusted in Copilot: ${repository}\n`));
    assert.equal(existsSync(join(root, ".claude.json")), false);
  });
});

test("a Claude review writes no Copilot file and a Pi review writes neither", async () => {
  for (const harnessType of ["claude", "pi"] as const) {
    await withWorld({ changes: [change({ harnessType })] }, async ({ repository, root, dependencies }) => {
      writeTrustSetting(root, true);
      const report = await review(options({ repoPath: repository }), dependencies);
      assert.equal(report.ok, true, report.message);
      assert.equal(existsSync(join(root, ".copilot", "config.json")), false);
      assert.equal(existsSync(join(root, ".claude.json")), harnessType === "claude");
    });
  }
});

test("a failed Copilot trust write in review warns with the folder and the review goes on", async () => {
  await withWorld({ changes: [change({ harnessType: "copilot" })] }, async ({ repository, root, dependencies }) => {
    writeTrustSetting(root, true);
    mkdirSync(join(root, ".copilot", "config.json"), { recursive: true });
    const report = await review(options({ repoPath: repository }), dependencies);
    assert.equal(report.ok, true, report.message);
    assert.match(reviewText(report), /\nwarning: could not record Copilot's trust for .*repository: cannot read/);
  });
});

test("with the setting on, review on herdr-core records Claude's trust for the main checkout", async () => {
  const world = hcWorld();
  try {
    writeTrustSetting(world.root, true);
    const tabs = assertTrustBeforeTabs(world.dependencies, world.root, world.repository);

    const report = await review(options({ repoPath: world.worktree }), world.dependencies);

    assert.equal(report.ok, true, report.message);
    assert.ok(tabs.opened > 0);
    assert.equal(report.trusted_repository, world.repository);
    assert.equal(claudeTrusts(world.root, world.worktree), false);
  } finally {
    world.cleanup();
  }
});

test("review writes no Claude trust for Pi or with the setting off", async () => {
  for (const [harnessType, setting] of [
    ["pi", true],
    ["claude", false],
  ] as const) {
    await withWorld({ changes: [change({ harnessType })] }, async ({ repository, root, dependencies }) => {
      writeTrustSetting(root, setting);

      const report = await review(options({ repoPath: repository }), dependencies);

      assert.equal(report.ok, true, report.message);
      assert.equal(report.trusted_repository, undefined);
      assert.equal(existsSync(join(root, ".claude.json")), false);
      assert.equal(reviewText(report).includes("trusted in Claude"), false);
    });
  }
});

test("a failed trust write in review prints a warning and the review goes on", async () => {
  await withWorld({}, async ({ repository, root, dependencies }) => {
    writeTrustSetting(root, true);
    // A folder where Claude's file should be: the read fails.
    mkdirSync(join(root, ".claude.json"));

    const report = await review(options({ repoPath: repository }), dependencies);

    assert.equal(report.ok, true, report.message);
    assert.equal(report.trusted_repository, undefined);
    assert.ok(report.tabs?.every((tab) => tab.ok));
    assert.match(reviewText(report), /\nwarning: could not record Claude's trust for .*repository: cannot read/);
  });
});
