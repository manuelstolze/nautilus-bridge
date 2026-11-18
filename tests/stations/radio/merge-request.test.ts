import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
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

// Deprecated paths are present on purpose. The Bridge must ignore them.
function logbookRecord(item: Change): Record<string, unknown> {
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
    path: "../deprecated-path-must-not-be-read",
    documents: Object.fromEntries(( ["spec", "plan", "tasks"] as const).map((kind) => [
      kind, { status: item.statuses[kind], path: `../deprecated/${kind}.md` },
    ])),
  };
}

class HostRunner implements Runner {
  readonly calls: Array<{ command: string; args: string[] }> = [];
  readonly host = new Map<string, unknown[] | { error: string }>();
  readonly writes: string[][] = [];
  recordError?: string;
  doneError?: string;

  constructor(readonly logbook: string, readonly changes: Change[]) {}

  run(command: string, args: string[]): CommandResult {
    this.calls.push({ command, args });
    if (command === "npm") {
      const commandArgs = args.slice(args.indexOf("--") + 1);
      if (commandArgs[0] === "list") return ok(JSON.stringify(this.changes.map(logbookRecord)));
      if (commandArgs[0] === "show") {
        const item = this.changes.find((candidate) => candidate.id === commandArgs[1]);
        return item ? ok(JSON.stringify(logbookRecord(item))) : failed(`Change not found: ${commandArgs[1]}`);
      }
      if (commandArgs[0] === "record") {
        this.writes.push(commandArgs);
        if (this.recordError) return failed(this.recordError);
        const item = this.changes.find((candidate) => candidate.id === commandArgs[1]);
        if (!item) return failed(`Change not found: ${commandArgs[1]}`);
        const value = (flag: string) => {
          const index = commandArgs.indexOf(flag);
          return index < 0 ? undefined : commandArgs[index + 1];
        };
        item.merge_request = value("--merge-request") ?? item.merge_request;
        item.merge_request_status = value("--merge-request-status") ?? item.merge_request_status;
        return ok(JSON.stringify({ id: item.id, sync: { warnings: [] } }));
      }
      if (commandArgs[0] === "done") {
        this.writes.push(commandArgs);
        if (this.doneError) return failed(this.doneError);
        const item = this.changes.find((candidate) => candidate.id === commandArgs[1]);
        if (!item) return failed(`Change not found: ${commandArgs[1]}`);
        item.statuses.spec = "done";
        return ok(JSON.stringify({ id: item.id, statuses: { spec: "done" } }));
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

  writeKinds(): string[] {
    return this.writes.map((args) => args[0]);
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
  await mkdir(logbook, { recursive: true });
  try {
    await run({ root, logbook, changesRoot, runner: new HostRunner(logbook, changes) });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

function spec(item: Change): string {
  const lines = [`status: ${item.statuses.spec}`, "approved: 2026-11-12"];
  if (item.remote) lines.push(`remote: ${item.remote}`);
  if (item.branch) lines.push(`branch: ${item.branch}`);
  if (item.merge_request) lines.push(`merge-request: ${item.merge_request}`);
  if (item.merge_request_status) lines.push(`merge-request-status: ${item.merge_request_status}`);
  return `---\n${lines.join("\n")}\n---\n\n# Specification: Sample\n\nBody.\n`;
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
    const code = runMergeRequest(args, {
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

function assertNoChangesGit(fixture: Fixture): void {
  assert.equal(fixture.runner.calls.some((call) =>
    call.command === "git" && call.args[0] === "-C" && call.args[1] === fixture.changesRoot,
  ), false);
}

function assertRecorded(fixture: Fixture, item: Change, status: string, url: string): void {
  assert.equal(item.merge_request, url);
  assert.equal(item.merge_request_status, status);
  assert.match(spec(item), /^status: approved$/m);
  assert.deepEqual(fixture.runner.writeKinds(), ["record"]);
  assertNoChangesGit(fixture);
}

test("records draft, open, and closed from gh", async () => {
  for (const [host, status] of [[gh("OPEN", true), "draft"], [gh("OPEN"), "open"], [gh("CLOSED"), "closed"]] as const) {
    const item = change();
    await withLogbook([item], async (fixture) => {
      fixture.runner.host.set(item.branch!, [host]);
      const result = await refresh(fixture, [item.id]);
      assert.equal(result.code, 0, result.stderr);
      assert.equal(result.stdout, `${item.id}: ${status} ${URL_ONE}\n`);
      assertRecorded(fixture, item, status, URL_ONE);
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
      assertRecorded(fixture, item, status, url);
    });
  }
});

test("a merged merge request records its fields and then marks the change done", async () => {
  const item = change();
  await withLogbook([item], async (fixture) => {
    fixture.runner.host.set(item.branch!, [gh("MERGED")]);
    const result = await refresh(fixture, [item.id]);
    assert.equal(result.code, 0, result.stderr);
    assert.equal(result.stdout, `${item.id}: merged ${URL_ONE}, marked done\n`);
    assert.deepEqual(fixture.runner.writeKinds(), ["record", "done"]);
    assert.deepEqual(fixture.runner.writes[0], [
      "record", item.id, "--merge-request", URL_ONE, "--merge-request-status", "merged", "--json",
    ]);
    assert.deepEqual(fixture.runner.writes[1], ["done", item.id, "--json"]);
    assert.equal(item.statuses.spec, "done");
    assert.match(spec(item), /^approved: 2026-11-12$/m);
    assertNoChangesGit(fixture);
  });
});

test("a merged merge request keeps the change approved when the task list is not approved", async () => {
  const item = change({ statuses: { spec: "approved", plan: "approved", tasks: "draft" } });
  await withLogbook([item], async (fixture) => {
    fixture.runner.host.set(item.branch!, [gh("MERGED")]);
    const result = await refresh(fixture, [item.id]);
    assert.equal(result.code, 0, result.stderr);
    assertRecorded(fixture, item, "merged", URL_ONE);
  });
});

test("an unchanged merged merge request marks an approved change done only", async () => {
  const item = change({ merge_request: URL_ONE, merge_request_status: "merged" });
  await withLogbook([item], async (fixture) => {
    fixture.runner.host.set(item.branch!, [gh("MERGED")]);
    const result = await refresh(fixture, [item.id]);
    assert.equal(result.code, 0, result.stderr);
    assert.equal(result.stdout, `${item.id}: merged ${URL_ONE}, marked done\n`);
    assert.deepEqual(fixture.runner.writeKinds(), ["done"]);
    assert.equal(item.statuses.spec, "done");
    assertNoChangesGit(fixture);
  });
});

test("a failing done call reports an error and can be retried without another record", async () => {
  const item = change();
  await withLogbook([item], async (fixture) => {
    fixture.runner.host.set(item.branch!, [gh("MERGED")]);
    fixture.runner.doneError = "cannot mark NBR-0006 done: task list is not approved";
    const failedResult = await refresh(fixture, [item.id]);
    assert.equal(failedResult.code, 1);
    assert.match(failedResult.stdout, /^NBR-0006: error: Logbook done failed: cannot mark NBR-0006 done/);
    assert.deepEqual(fixture.runner.writeKinds(), ["record", "done"]);

    fixture.runner.doneError = undefined;
    const retry = await refresh(fixture, [item.id]);
    assert.equal(retry.code, 0);
    assert.deepEqual(fixture.runner.writeKinds(), ["record", "done", "done"]);
    assert.equal(item.statuses.spec, "done");
    assertNoChangesGit(fixture);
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
    assertRecorded(fixture, item, "open", newest);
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
      assert.equal(item.merge_request_status, "open");
      assert.equal(item.statuses.spec, "approved");
      assertNoChangesGit(fixture);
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
    assert.equal(item.merge_request_status, "draft");
  });
});

test("makes no write when the recorded values are unchanged", async () => {
  const item = change({ merge_request: URL_ONE, merge_request_status: "open" });
  await withLogbook([item], async (fixture) => {
    fixture.runner.host.set(item.branch!, [gh("OPEN")]);
    const before = spec(item);
    const result = await refresh(fixture, [item.id]);
    assert.equal(result.code, 0, result.stderr);
    assert.equal(result.stdout, `${item.id}: open ${URL_ONE} (unchanged)\n`);
    assert.equal(spec(item), before);
    assert.deepEqual(fixture.runner.writes, []);
    assert.equal(fixture.runner.calls.some((call) => call.args.includes("check")), false);
  });
});

test("changes nothing without a merge request", async () => {
  const item = change();
  await withLogbook([item], async (fixture) => {
    const before = spec(item);
    const result = await refresh(fixture, [item.id]);
    assert.equal(result.code, 0, result.stderr);
    assert.equal(result.stdout, `${item.id}: no merge request\n`);
    assert.equal(spec(item), before);
    assert.deepEqual(fixture.runner.writes, []);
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

test("refreshes a document even when its deprecated path is unsafe", async () => {
  const item = change();
  await withLogbook([item], async (fixture) => {
    fixture.runner.host.set(item.branch!, [gh("OPEN")]);
    const result = await refresh(fixture, [item.id]);
    assert.equal(result.code, 0, result.stderr);
    assertRecorded(fixture, item, "open", URL_ONE);
    assertNoChangesGit(fixture);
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
    assertRecorded(fixture, other, "open", URL_ONE);
  });
});

test("reports an error for host output without a needed field", async () => {
  const item = change();
  await withLogbook([item], async (fixture) => {
    fixture.runner.host.set(item.branch!, [{ url: URL_ONE, state: "OPEN", createdAt: "2026-11-12T10:00:00Z", isCrossRepository: false }]);
    const result = await refresh(fixture, [item.id]);
    assert.equal(result.code, 1);
    assert.match(result.stdout, /^NBR-0006: skipped: gh pr list returned a merge request without isDraft/);
    assert.deepEqual(fixture.runner.writes, []);
  });
});

test("a failing record reports its Logbook error and makes no Git call", async () => {
  const item = change();
  await withLogbook([item], async (fixture) => {
    fixture.runner.host.set(item.branch!, [gh("OPEN")]);
    fixture.runner.recordError = "Logbook record refused the write";
    const result = await refresh(fixture, [item.id]);
    assert.equal(result.code, 1);
    assert.match(result.stdout, /^NBR-0006: error: Logbook record failed: Logbook record refused the write/);
    assertNoChangesGit(fixture);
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
