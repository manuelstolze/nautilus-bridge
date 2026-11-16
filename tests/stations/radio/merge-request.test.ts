import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import type { CommandResult, Runner } from "../../../src/shared/types.ts";
import { runMergeRequest } from "../../../src/stations/radio/merge-request.ts";

type Statuses = { spec: string; plan: string; tasks: string };
type Change = {
  id: string;
  repository: string;
  slug: string;
  remote: string | null;
  branch: string | null;
  merge_request: string | null;
  merge_request_status: string | null;
  statuses: Statuses;
};

const GITHUB = "https://github.com/example/demo.git";
const GITLAB = "git@gitlab.example:group/demo.git";
const URL_ONE = "https://github.com/example/demo/pull/7";

function change(overrides: Partial<Change> = {}): Change {
  return {
    id: "NBR-0006",
    repository: "demo",
    slug: "sample",
    remote: GITHUB,
    branch: "feat/NBR-0006-sample",
    merge_request: null,
    merge_request_status: null,
    statuses: { spec: "approved", plan: "approved", tasks: "approved" },
    ...overrides,
  };
}

function folder(item: Change): string {
  return `${item.repository}/${item.id}-${item.slug}`;
}

// What `logbook show` and `logbook list` return for a change.
function logbookRecord(item: Change): Record<string, unknown> {
  const path = `changes/${folder(item)}`;
  return {
    id: item.id,
    key: item.id.split("-")[0],
    ticket: null,
    remote: item.remote,
    branch: item.branch,
    merge_request: item.merge_request,
    merge_request_status: item.merge_request_status,
    repository: item.repository,
    number: item.id.split("-")[1],
    slug: item.slug,
    path,
    documents: Object.fromEntries((["spec", "plan", "tasks"] as const).map((kind) => [
      kind, { status: item.statuses[kind], path: `${path}/${kind}.md` },
    ])),
  };
}

function specText(item: Change): string {
  const lines = [`status: ${item.statuses.spec}`, "approved: 2026-11-12"];
  if (item.remote) lines.push(`remote: ${item.remote}`);
  if (item.branch) lines.push(`branch: ${item.branch}`);
  if (item.merge_request) lines.push(`merge-request: ${item.merge_request}`);
  if (item.merge_request_status) lines.push(`merge-request-status: ${item.merge_request_status}`);
  return `---\n${lines.join("\n")}\n---\n\n# Specification: Sample\n\nBody.\n`;
}

class HostRunner implements Runner {
  readonly calls: Array<{ command: string; args: string[] }> = [];
  // Host output per branch: a JSON list, or a failure.
  readonly host = new Map<string, unknown[] | { error: string }>();
  // Errors `logbook check` reports before every write, and the errors a write
  // adds after it.
  existingErrors: string[] = [];
  checkErrors: string[] = [];
  private checks = 0;

  constructor(readonly logbook: string, readonly changes: Change[]) {}

  run(command: string, args: string[]): CommandResult {
    this.calls.push({ command, args });
    if (command === "git") {
      const git = spawnSync("git", args, { encoding: "utf8" });
      return { code: git.status ?? 1, stdout: git.stdout, stderr: git.stderr };
    }
    if (command === "npm") {
      const commandArgs = args.slice(args.indexOf("--") + 1);
      if (commandArgs[0] === "list") return ok(JSON.stringify(this.changes.map(logbookRecord)));
      if (commandArgs[0] === "show") {
        const item = this.changes.find((candidate) => candidate.id === commandArgs[1]);
        return item ? ok(JSON.stringify(logbookRecord(item))) : failed(`Change not found: ${commandArgs[1]}`);
      }
      if (commandArgs[0] === "check") {
        const errors = this.checks++ % 2 === 0 ? this.existingErrors : [...this.existingErrors, ...this.checkErrors];
        const passed = errors.length === 0;
        return { code: passed ? 0 : 1, stdout: JSON.stringify({ ok: passed, errors, warnings: [] }), stderr: "" };
      }
      return failed("unexpected npm call");
    }
    if (command === "gh" || command === "glab") {
      const flag = command === "gh" ? "--head" : "--source-branch";
      const branch = args[args.indexOf(flag) + 1];
      const output = this.host.get(branch) ?? [];
      if (!Array.isArray(output)) return failed(output.error);
      return ok(JSON.stringify(output));
    }
    return failed(`unexpected command ${command}`);
  }

  hostCalls(): Array<{ command: string; args: string[] }> {
    return this.calls.filter((call) => call.command === "gh" || call.command === "glab");
  }
}

function ok(stdout: string): CommandResult {
  return { code: 0, stdout, stderr: "" };
}

function failed(stderr: string): CommandResult {
  return { code: 1, stdout: "", stderr };
}

function gh(state: string, isDraft = false, createdAt = "2026-11-12T10:00:00Z", url = URL_ONE): Record<string, unknown> {
  return { url, state, isDraft, createdAt, isCrossRepository: false };
}

function glab(state: string, draft = false, createdAt = "2026-11-12T10:00:00Z", url = "https://gitlab.example/group/demo/-/merge_requests/3"): Record<string, unknown> {
  return { web_url: url, state, draft, created_at: createdAt, source_project_id: 5, target_project_id: 5 };
}

type Fixture = { root: string; logbook: string; changesRoot: string; runner: HostRunner };

async function withLogbook(changes: Change[], run: (fixture: Fixture) => Promise<void>): Promise<void> {
  const root = await mkdtemp(join(tmpdir(), "bridge-merge-request-"));
  const logbook = join(root, "logbook");
  const changesRoot = join(logbook, "changes");
  try {
    for (const item of changes) {
      const path = join(changesRoot, folder(item));
      await mkdir(path, { recursive: true });
      await writeFile(join(path, "spec.md"), specText(item));
      for (const kind of ["plan", "tasks"] as const) {
        await writeFile(join(path, `${kind}.md`), `---\nstatus: ${item.statuses[kind]}\n---\n`);
      }
    }
    await mkdir(changesRoot, { recursive: true });
    git(changesRoot, "init", "-q");
    git(changesRoot, "config", "user.name", "Test");
    git(changesRoot, "config", "user.email", "test@example.com");
    git(changesRoot, "add", ".");
    git(changesRoot, "commit", "-q", "--allow-empty", "-m", "seed");
    await run({ root, logbook, changesRoot, runner: new HostRunner(logbook, changes) });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

function git(cwd: string, ...args: string[]): string {
  const result = spawnSync("git", ["-C", cwd, ...args], { encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
  return result.stdout.trim();
}

function spec(fixture: Fixture, item: Change): Promise<string> {
  return readFile(join(fixture.changesRoot, folder(item), "spec.md"), "utf8");
}

async function refresh(fixture: Fixture, args: string[]): Promise<{ code: number; stdout: string; stderr: string }> {
  let stdout = "";
  let stderr = "";
  const out = process.stdout.write;
  const err = process.stderr.write;
  process.stdout.write = ((chunk: string | Uint8Array) => {
    stdout += String(chunk);
    return true;
  }) as typeof process.stdout.write;
  process.stderr.write = ((chunk: string | Uint8Array) => {
    stderr += String(chunk);
    return true;
  }) as typeof process.stderr.write;
  try {
    const code = await runMergeRequest(args, {
      runner: fixture.runner,
      environment: { NAUTILUS_LOGBOOK: fixture.logbook, NAUTILUS_HOME: fixture.root },
      homeDirectory: fixture.root,
    });
    return { code, stdout, stderr };
  } finally {
    process.stdout.write = out;
    process.stderr.write = err;
  }
}

function commits(fixture: Fixture): number {
  return Number(git(fixture.changesRoot, "rev-list", "--count", "HEAD"));
}

async function assertRecorded(fixture: Fixture, item: Change, status: string, url: string): Promise<void> {
  const text = await spec(fixture, item);
  assert.match(text, new RegExp(`^merge-request: ${url.replaceAll(/[./]/g, "\\$&")}$`, "m"));
  assert.match(text, new RegExp(`^merge-request-status: ${status}$`, "m"));
  assert.match(text, /^status: approved$/m);
  assert.equal(commits(fixture), 2);
  assert.equal(git(fixture.changesRoot, "log", "-1", "--format=%s"), `🔗 chore(logbook): record ${item.id} merge request`);
  assert.equal(git(fixture.changesRoot, "show", "--name-only", "--format=", "HEAD"), `${folder(item)}/spec.md`);
}

test("records draft, open, and closed from gh", async () => {
  for (const [host, status] of [[gh("OPEN", true), "draft"], [gh("OPEN"), "open"], [gh("CLOSED"), "closed"]] as const) {
    const item = change();
    await withLogbook([item], async (fixture) => {
      fixture.runner.host.set(item.branch!, [host]);
      const result = await refresh(fixture, [item.id]);
      assert.equal(result.code, 0, result.stderr);
      assert.equal(result.stdout, `${item.id}: ${status} ${URL_ONE}\n`);
      await assertRecorded(fixture, item, status, URL_ONE);
    });
  }
});

test("records draft, open, and closed from glab, with locked as closed", async () => {
  const url = "https://gitlab.example/group/demo/-/merge_requests/3";
  for (const [host, status] of [
    [glab("opened", true), "draft"],
    [glab("opened"), "open"],
    [glab("closed"), "closed"],
    [glab("locked"), "closed"],
  ] as const) {
    const item = change({ remote: GITLAB });
    await withLogbook([item], async (fixture) => {
      fixture.runner.host.set(item.branch!, [host]);
      const result = await refresh(fixture, [item.id]);
      assert.equal(result.code, 0, result.stderr);
      await assertRecorded(fixture, item, status, url);
    });
  }
});

test("a merged merge request with approved plan and tasks marks the change done", async () => {
  const item = change();
  await withLogbook([item], async (fixture) => {
    fixture.runner.host.set(item.branch!, [gh("MERGED")]);
    const result = await refresh(fixture, [item.id]);
    assert.equal(result.code, 0, result.stderr);
    assert.equal(result.stdout, `${item.id}: merged ${URL_ONE}, marked done\n`);
    const text = await spec(fixture, item);
    assert.match(text, /^status: done$/m);
    assert.match(text, /^approved: 2026-11-12$/m);
    assert.match(text, /^merge-request-status: merged$/m);
    assert.equal(git(fixture.changesRoot, "log", "-1", "--format=%s"), `✅ chore(logbook): mark ${item.id} done`);
    assert.equal(git(fixture.changesRoot, "show", "--name-only", "--format=", "HEAD"), `${folder(item)}/spec.md`);
  });
});

test("a merged merge request keeps the change approved when the task list is not approved", async () => {
  const item = change({ statuses: { spec: "approved", plan: "approved", tasks: "draft" } });
  await withLogbook([item], async (fixture) => {
    fixture.runner.host.set(item.branch!, [gh("MERGED")]);
    const result = await refresh(fixture, [item.id]);
    assert.equal(result.code, 0, result.stderr);
    await assertRecorded(fixture, item, "merged", URL_ONE);
  });
});

test("takes the newest of several merge requests", async () => {
  const item = change();
  const newest = "https://github.com/example/demo/pull/9";
  await withLogbook([item], async (fixture) => {
    fixture.runner.host.set(item.branch!, [
      gh("CLOSED", false, "2026-11-10T10:00:00Z"),
      gh("OPEN", false, "2026-11-12T09:00:00Z", newest),
      gh("CLOSED", false, "2026-11-11T10:00:00Z"),
    ]);
    const result = await refresh(fixture, [item.id]);
    assert.equal(result.code, 0, result.stderr);
    await assertRecorded(fixture, item, "open", newest);
  });
});

test("ignores merge requests from a fork's branch of the same name", async () => {
  for (const remote of [GITHUB, GITLAB]) {
    const item = change({ remote });
    const fork = "https://example.test/fork/1";
    await withLogbook([item], async (fixture) => {
      fixture.runner.host.set(item.branch!, remote === GITHUB
        ? [gh("OPEN"), { ...gh("MERGED", false, "2026-11-13T10:00:00Z", fork), isCrossRepository: true }]
        : [glab("opened"), { ...glab("merged", false, "2026-11-13T10:00:00Z", fork), source_project_id: 9 }]);
      const result = await refresh(fixture, [item.id]);
      assert.equal(result.code, 0, result.stderr);
      const text = await spec(fixture, item);
      assert.match(text, /^merge-request-status: open$/m);
      assert.match(text, /^status: approved$/m);
      assert.doesNotMatch(text, /fork/);
    });
  }
});

test("reads a GitLab draft from work_in_progress when draft is missing", async () => {
  const item = change({ remote: GITLAB });
  await withLogbook([item], async (fixture) => {
    const { draft: _draft, ...older } = glab("opened");
    fixture.runner.host.set(item.branch!, [{ ...older, work_in_progress: true }]);
    const result = await refresh(fixture, [item.id]);
    assert.equal(result.code, 0, result.stderr);
    assert.match(await spec(fixture, item), /^merge-request-status: draft$/m);
  });
});

test("makes no commit when the recorded values are unchanged", async () => {
  const item = change({ merge_request: URL_ONE, merge_request_status: "open" });
  await withLogbook([item], async (fixture) => {
    fixture.runner.host.set(item.branch!, [gh("OPEN")]);
    const before = await spec(fixture, item);
    const result = await refresh(fixture, [item.id]);
    assert.equal(result.code, 0, result.stderr);
    assert.equal(result.stdout, `${item.id}: open ${URL_ONE} (unchanged)\n`);
    assert.equal(await spec(fixture, item), before);
    assert.equal(commits(fixture), 1);
    assert.equal(fixture.runner.calls.some((call) => call.args.includes("check")), false);
  });
});

test("changes nothing without a merge request", async () => {
  const item = change();
  await withLogbook([item], async (fixture) => {
    const before = await spec(fixture, item);
    const result = await refresh(fixture, [item.id]);
    assert.equal(result.code, 0, result.stderr);
    assert.equal(result.stdout, `${item.id}: no merge request\n`);
    assert.equal(await spec(fixture, item), before);
    assert.equal(commits(fixture), 1);
  });
});

test("uses gh for github.com and glab for every other host", async () => {
  for (const [remote, command, repo] of [
    [GITHUB, "gh", "github.com/example/demo"],
    ["git@github.com:example/demo.git", "gh", "github.com/example/demo"],
    ["https://gitlab.example/group/demo.git", "glab", "https://gitlab.example/group/demo"],
    ["ssh://git@gitlab.example:2222/group/demo.git", "glab", "https://gitlab.example/group/demo"],
    [GITLAB, "glab", "https://gitlab.example/group/demo"],
  ] as const) {
    const item = change({ remote });
    await withLogbook([item], async (fixture) => {
      const result = await refresh(fixture, [item.id]);
      assert.equal(result.code, 0, result.stderr);
      const [call] = fixture.runner.hostCalls();
      assert.equal(call.command, command);
      const expected = command === "gh"
        ? ["pr", "list", "--repo", repo, "--head", item.branch!, "--state", "all", "--json", "url,state,isDraft,createdAt,isCrossRepository"]
        : ["mr", "list", "--repo", repo, "--source-branch", item.branch!, "--all", "--output", "json"];
      assert.deepEqual(call.args, expected);
    });
  }
});

test("without a change ID, refreshes only approved changes with a recorded branch", async () => {
  const tracked = change();
  const noBranch = change({ id: "NBR-0007", slug: "untracked", remote: null, branch: null });
  const done = change({ id: "NBR-0008", slug: "finished", branch: "feat/NBR-0008", statuses: { spec: "done", plan: "approved", tasks: "approved" } });
  const draft = change({ id: "NBR-0009", slug: "drafted", branch: "feat/NBR-0009", statuses: { spec: "draft", plan: "draft", tasks: "draft" } });
  await withLogbook([tracked, noBranch, done, draft], async (fixture) => {
    fixture.runner.host.set(tracked.branch!, [gh("OPEN")]);
    const result = await refresh(fixture, []);
    assert.equal(result.code, 0, result.stderr);
    assert.equal(result.stdout, `${tracked.id}: open ${URL_ONE}\n`);
    assert.deepEqual(fixture.runner.hostCalls().map((call) => call.args[call.args.indexOf("--head") + 1]), [tracked.branch]);
  });
});

test("skips a change with uncommitted edits in spec.md", async () => {
  const item = change();
  await withLogbook([item], async (fixture) => {
    const path = join(fixture.changesRoot, folder(item), "spec.md");
    await writeFile(path, `${await readFile(path, "utf8")}\nEdited.\n`);
    fixture.runner.host.set(item.branch!, [gh("OPEN")]);
    const result = await refresh(fixture, [item.id]);
    assert.equal(result.code, 1);
    assert.equal(result.stdout, `${item.id}: skipped: spec.md has uncommitted edits\n`);
    assert.equal(fixture.runner.hostCalls().length, 0);
    assert.equal(commits(fixture), 1);
  });
});

test("skips a given change that records no branch", async () => {
  const item = change({ remote: null, branch: null });
  await withLogbook([item], async (fixture) => {
    const result = await refresh(fixture, [item.id]);
    assert.equal(result.code, 1);
    assert.match(result.stdout, /^NBR-0006: skipped: spec\.md records no branch/);
    assert.equal(fixture.runner.hostCalls().length, 0);
  });
});

test("continues after a failing gh call and exits 1", async () => {
  const failing = change();
  const other = change({ id: "NBR-0007", slug: "other", branch: "feat/NBR-0007-other" });
  await withLogbook([failing, other], async (fixture) => {
    fixture.runner.host.set(failing.branch!, { error: "gh: not logged in" });
    fixture.runner.host.set(other.branch!, [gh("OPEN")]);
    const result = await refresh(fixture, []);
    assert.equal(result.code, 1);
    assert.equal(result.stdout, `${failing.id}: skipped: gh pr list failed: gh: not logged in\n${other.id}: open ${URL_ONE}\n`);
    await assertRecorded(fixture, other, "open", URL_ONE);
  });
});

test("reports an error for host output without a needed field", async () => {
  const item = change();
  await withLogbook([item], async (fixture) => {
    fixture.runner.host.set(item.branch!, [{ url: URL_ONE, state: "OPEN", createdAt: "2026-11-12T10:00:00Z", isCrossRepository: false }]);
    const result = await refresh(fixture, [item.id]);
    assert.equal(result.code, 1);
    assert.match(result.stdout, /^NBR-0006: skipped: gh pr list returned a merge request without isDraft/);
    assert.equal(commits(fixture), 1);
  });
});

test("restores spec.md and reports an error when logbook check fails", async () => {
  const item = change();
  await withLogbook([item], async (fixture) => {
    fixture.runner.host.set(item.branch!, [gh("OPEN")]);
    fixture.runner.checkErrors = ["spec.md: merge-request is not valid"];
    const before = await readFile(join(fixture.changesRoot, folder(item), "spec.md"));
    const result = await refresh(fixture, [item.id]);
    assert.equal(result.code, 1);
    assert.match(result.stdout, /^NBR-0006: error: Logbook check failed after writing spec\.md: spec\.md: merge-request is not valid\. spec\.md was restored\.\n$/);
    assert.deepEqual(await readFile(join(fixture.changesRoot, folder(item), "spec.md")), before);
    assert.equal(commits(fixture), 1);
    assert.equal(git(fixture.changesRoot, "status", "--porcelain"), "");
  });
});

test("errors the Logbook already had do not stop the refresh", async () => {
  const item = change();
  await withLogbook([item], async (fixture) => {
    fixture.runner.host.set(item.branch!, [gh("OPEN")]);
    fixture.runner.existingErrors = ["changes/other/NBR-0011-x: task list requires an approved specification and plan"];
    const result = await refresh(fixture, [item.id]);
    assert.equal(result.code, 0, result.stderr);
    await assertRecorded(fixture, item, "open", URL_ONE);
  });
});

test("an unknown change ID, a malformed one, and a missing Logbook are errors", async () => {
  await withLogbook([change()], async (fixture) => {
    const unknown = await refresh(fixture, ["NBR-0099"]);
    assert.equal(unknown.code, 1);
    assert.match(unknown.stderr, /Change not found: NBR-0099/);

    const malformed = await refresh(fixture, ["nbr-1"]);
    assert.equal(malformed.code, 2);
    assert.match(malformed.stderr, /<KEY>-<NNNN>/);

    await rm(fixture.logbook, { recursive: true, force: true });
    const missing = await refresh(fixture, []);
    assert.equal(missing.code, 1);
    assert.match(missing.stderr, /Logbook is required but was not found/);
    assert.equal(fixture.runner.hostCalls().length, 0);
  });
});

test("--json prints one record per change", async () => {
  const merged = change();
  const none = change({ id: "NBR-0007", slug: "other", branch: "feat/NBR-0007-other" });
  await withLogbook([merged, none], async (fixture) => {
    fixture.runner.host.set(merged.branch!, [gh("MERGED")]);
    const result = await refresh(fixture, ["--json"]);
    assert.equal(result.code, 0, result.stderr);
    assert.deepEqual(JSON.parse(result.stdout), [
      { change: merged.id, outcome: "done", status: "merged", merge_request: URL_ONE },
      { change: none.id, outcome: "none", status: null, merge_request: null },
    ]);
  });
});

test("--help prints the usage", async () => {
  await withLogbook([], async (fixture) => {
    const result = await refresh(fixture, ["--help"]);
    assert.equal(result.code, 0);
    assert.match(result.stdout, /Usage: bridge merge-request \[<change-id>\] \[--json\]/);
  });
});
