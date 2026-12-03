import assert from "node:assert/strict";
import { mkdtemp, mkdir, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createInMemoryLogbook, type InMemoryLogbook } from "../../shared/in-memory-logbook.ts";
import type { Change, LogbookVolume } from "../../../src/shared/logbook.ts";
import type { CommandResult, JsonRecord, ModuleDiscovery, Runner } from "../../../src/shared/types.ts";
import { runPrepare } from "../../../src/stations/chart-table/prepare.ts";

const CHARTS = { command: "charts", args: [], available: true, overridden: false };
const LOGBOOK = { command: "logbook", args: [], available: true, overridden: false };

function change(overrides: Partial<Change> = {}): Change {
  return {
    id: "NBR-0007",
    volume: "private",
    repository: "demo",
    slug: "sample",
    ticket: null,
    remote: null,
    branch: null,
    documents: { spec: "approved", plan: "approved", tasks: "approved" },
    mergeRequest: null,
    mergeRequestStatus: null,
    prerequisites: [],
    queued: false,
    claimedBy: null,
    harnessType: null,
    harnessModel: null,
    reviewRequest: false,
    targetMachine: null,
    ...overrides,
  };
}

const DEFAULT_ENTRY: JsonRecord = {
  type: "repository",
  id: "demo",
  name: "Demo",
  key: "NBR",
  local_path_status: "ok",
  resolved_ticket_key: "ABC",
};

type RunnerOptions = {
  entries?: JsonRecord[];
  catalogEntries?: Record<string, JsonRecord[]>;
  catalogNames?: string[];
  searchResults?: Record<string, JsonRecord[]>;
  failCharts?: string[];
  failGit?: boolean;
  chartsAvailable?: boolean;
  logbookAvailable?: boolean;
  chartsVersion?: string;
  logbookVersion?: string;
  logbookChanges?: Change[];
  logbookVolumes?: LogbookVolume[];
  logbookWarnings?: string[];
};

class FakeRunner implements Runner {
  readonly calls: Array<{ command: string; args: string[] }> = [];
  readonly modules: ModuleDiscovery;
  readonly entries: JsonRecord[];
  readonly searches: Map<string, JsonRecord[]>;
  readonly catalogEntries: Map<string, JsonRecord[]>;
  readonly catalogNames: string[];
  readonly failures: Set<string>;
  readonly chartsVersion: string;
  readonly logbookVersion: string;
  readonly failGit: boolean;
  readonly repositoryPath: string;
  readonly logbookChanges: Change[];
  readonly logbookVolumes: LogbookVolume[];
  readonly logbookWarnings: string[];

  constructor(repositoryPath: string, options: RunnerOptions = {}) {
    this.repositoryPath = repositoryPath;
    this.entries = (options.entries ?? [{ ...DEFAULT_ENTRY, local_path: repositoryPath }])
      .map((entry) => entry.local_path === undefined ? { ...entry, local_path: repositoryPath } : entry);
    this.searches = new Map(Object.entries(options.searchResults ?? {}));
    this.catalogNames = options.catalogNames ?? ["private", "work"];
    this.catalogEntries = new Map(Object.entries(options.catalogEntries ?? {
      [this.catalogNames[0] ?? "private"]: this.entries,
    }));
    this.failures = new Set(options.failCharts ?? []);
    this.chartsVersion = options.chartsVersion ?? "3.0.0";
    this.logbookVersion = options.logbookVersion ?? "2.0.0";
    this.failGit = options.failGit ?? false;
    this.logbookChanges = options.logbookChanges ?? [];
    this.logbookVolumes = options.logbookVolumes ?? [{ name: "private" }];
    this.logbookWarnings = options.logbookWarnings ?? [];
    this.modules = {
      charts: { ...CHARTS, available: options.chartsAvailable ?? true },
      logbook: { ...LOGBOOK, available: options.logbookAvailable ?? true },
      lookout: { command: "lookout", args: [], available: true, overridden: false },
    };
  }

  run(command: string, args: string[]): CommandResult {
    this.calls.push({ command, args });
    if (args[0] === "--version") {
      const module = command === "charts" ? "charts" : "logbook";
      const version = module === "charts" ? this.chartsVersion : this.logbookVersion;
      return { code: 0, stdout: JSON.stringify({ module, version }), stderr: "" };
    }
    if (command === "git" && args.includes("rev-parse")) {
      return this.failGit
        ? { code: 128, stdout: "", stderr: "not a Git worktree" }
        : { code: 0, stdout: `${this.repositoryPath}\n`, stderr: "" };
    }
    if (command === "logbook" && args[0] === "list") {
      const changes = this.logbookChanges.map((item) => ({
        id: item.id,
        repository: item.repository,
        slug: item.slug,
        volume: item.volume,
        ticket: item.ticket,
        remote: item.remote,
        branch: item.branch,
        documents: Object.fromEntries(Object.entries(item.documents).map(([name, status]) => [name, { status }])),
      }));
      return { code: 0, stdout: JSON.stringify(changes), stderr: "" };
    }
    if (command === "logbook" && args[0] === "volumes") {
      return { code: 0, stdout: JSON.stringify(this.logbookVolumes), stderr: "" };
    }
    if (command === "logbook" && args[0] === "check") {
      return {
        code: 0,
        stdout: JSON.stringify({ ok: true, errors: [], warnings: this.logbookWarnings }),
        stderr: "",
      };
    }
    if (command === "charts" && args[0] === "catalog" && args[1] === "list") {
      if (this.failures.has("catalog:list")) return this.chartFailure();
      return {
        code: 0,
        stdout: JSON.stringify({
          catalogs: this.catalogNames.map((name) => ({ name, path: `/catalogs/${name}`, remote: `git@example.test:${name}.git` })),
        }),
        stderr: "",
      };
    }
    if (command === "charts" && args[0] === "show") {
      const id = args[1];
      if (this.failures.has(`show:${id}`)) return this.chartFailure();
      const entry = this.entries.find((candidate) => candidate.id === id);
      return entry
        ? { code: 0, stdout: JSON.stringify(entry), stderr: "" }
        : { code: 2, stdout: JSON.stringify({ error: { code: "entry-not-found", message: "not listed" } }), stderr: "" };
    }
    if (command === "charts" && args[0] === "find") {
      const catalogIndex = args.indexOf("--catalog");
      if (catalogIndex < 0 || !this.catalogNames.includes(args[catalogIndex + 1])) {
        return {
          code: 1,
          stdout: JSON.stringify({ error: { code: "usage", message: "find requires --catalog" } }),
          stderr: "",
        };
      }
      const text = args[1] === "--catalog" ? undefined : args[1];
      if (text && this.failures.has(`find:${text}`)) return this.chartFailure();
      const name = args[catalogIndex + 1];
      const matches = text && this.searches.has(text)
        ? (name === this.catalogNames[0] ? this.searches.get(text) ?? [] : [])
        : (this.catalogEntries.get(name) ?? []).filter((entry) =>
          text === undefined || JSON.stringify(entry).toLowerCase().includes(text.toLowerCase()));
      return { code: 0, stdout: JSON.stringify({ entries: matches }), stderr: "" };
    }
    throw new Error(`unexpected command: ${command} ${args.join(" ")}`);
  }

  private chartFailure(): CommandResult {
    return {
      code: 1,
      stdout: JSON.stringify({ error: { code: "charts-error", message: "Charts is down" } }),
      stderr: "",
    };
  }
}

async function repositoryFixture(): Promise<{ root: string; repositoryPath: string }> {
  const root = await mkdtemp(join(tmpdir(), "bridge-prepare-"));
  const repositoryPath = join(root, "demo");
  await mkdir(repositoryPath);
  await writeFile(join(repositoryPath, "CONSTITUTION.md"), "not returned\n");
  await writeFile(join(repositoryPath, "AGENTS.md"), "not returned\n");
  await writeFile(join(repositoryPath, "CLAUDE.md"), "not returned\n");
  return { root, repositoryPath };
}

type ScenarioOptions = RunnerOptions & {
  args?: string[];
  changes?: Change[];
  volumes?: LogbookVolume[];
  checkWarnings?: string[];
  withLogbook?: boolean;
  logbookListFailure?: boolean;
  useRepositoryPath?: boolean;
  useRepoPathOption?: boolean;
};
type ScenarioResult = {
  code: number;
  stdout: string;
  stderr: string;
  runner: FakeRunner;
  logbook?: InMemoryLogbook;
};

async function runScenario(options: ScenarioOptions = {}): Promise<ScenarioResult> {
  const fixture = await repositoryFixture();
  try {
    const runner = new FakeRunner(fixture.repositoryPath, options);
    const withLogbook = options.withLogbook ?? true;
    const logbook = withLogbook ? createInMemoryLogbook({
      changes: options.changes ?? [change()],
      volumeRecords: options.volumes ?? [{ name: "private" }],
      checkResult: { ok: true, errors: [], warnings: options.checkWarnings ?? [] },
      ...(options.logbookListFailure ? { failures: { list: "Logbook list failed" } } : {}),
    }) : undefined;
    let stdout = "";
    let stderr = "";
    const args = options.args ?? (options.useRepositoryPath
      ? [fixture.repositoryPath, "--json"]
      : options.useRepoPathOption
        ? ["demo", "--repo-path", fixture.repositoryPath, "--json"]
        : ["demo", "--json"]);
    const code = await runPrepare(args, {
      runner,
      environment: {},
      homeDirectory: fixture.root,
      modules: runner.modules,
      ...(logbook ? { logbook } : {}),
      stdout: (text) => { stdout += text; },
      stderr: (text) => { stderr += text; },
    });
    return { code, stdout, stderr, runner, ...(logbook ? { logbook } : {}) };
  } finally {
    await rm(fixture.root, { recursive: true, force: true });
  }
}

async function treeSnapshot(root: string): Promise<string[]> {
  const result: string[] = [];
  const visit = async (directory: string): Promise<void> => {
    for (const name of (await readdir(directory)).sort()) {
      const path = join(directory, name);
      const info = await stat(path);
      const relative = path.slice(root.length + 1);
      result.push(`${relative}:${info.mode}:${info.size}:${info.mtimeMs}`);
      if (info.isDirectory()) await visit(path);
      else result.push(`${relative}:content:${(await readFile(path)).toString("base64")}`);
    }
  };
  await visit(root);
  return result;
}

function reportOf(result: ScenarioResult): JsonRecord {
  return JSON.parse(result.stdout) as JsonRecord;
}

function ownerItems(report: JsonRecord): Array<{ code: string; message: string; details: JsonRecord }> {
  return report.needs_owner as Array<{ code: string; message: string; details: JsonRecord }>;
}

test("returns the full resolved record and exits zero", async () => {
  const result = await runScenario({ checkWarnings: ["check warning"] });
  assert.equal(result.code, 0);
  assert.deepEqual(reportOf(result), {
    repository: {
      id: "demo",
      name: "Demo",
      key: "NBR",
      local_path: result.runner.repositoryPath,
      local_path_status: "ok",
      resolved_ticket_key: "ABC",
    },
    candidates: [],
    instructions: {
      constitution: join(result.runner.repositoryPath, "CONSTITUTION.md"),
      agents: join(result.runner.repositoryPath, "AGENTS.md"),
      claude: join(result.runner.repositoryPath, "CLAUDE.md"),
    },
    needs_owner: [],
    volume: "private",
    logbook_check: { warnings: ["check warning"] },
  });
});

test("asks the owner to choose when several repositories match", async () => {
  const candidates = [
    { type: "repository", id: "alpha", name: "Alpha" },
    { type: "repository", id: "beta", name: "Beta" },
  ];
  const result = await runScenario({
    entries: [],
    searchResults: { demo: candidates },
  });
  const report = reportOf(result);
  assert.equal(result.code, 0);
  assert.deepEqual(report.candidates, [
    { id: "alpha", name: "Alpha" },
    { id: "beta", name: "Beta" },
  ]);
  assert.deepEqual(ownerItems(report).map((item) => item.code), ["choose-repository"]);
  assert.deepEqual(ownerItems(report)[0].details.candidates, report.candidates);
});

test("resolves a repository found only in the second catalog", async () => {
  const entry = { ...DEFAULT_ENTRY, id: "second-only", name: "Demo project" };
  const result = await runScenario({
    args: ["Demo project", "--json"],
    entries: [entry],
    catalogEntries: { private: [], work: [entry] },
    changes: [],
  });
  const report = reportOf(result);
  assert.equal(result.code, 0);
  assert.equal((report.repository as JsonRecord).id, "second-only");
  assert.deepEqual(ownerItems(report).map((item) => item.code), [], JSON.stringify(ownerItems(report)));
  assert.ok(result.runner.calls
    .filter(({ command, args }) => command === "charts" && args[0] === "find")
    .every(({ args }) => args.includes("--catalog")));
});

test("never calls the Lookout, even when it is available", async () => {
  const result = await runScenario({ args: ["demo", "--json"] });
  assert.equal(result.code, 0);
  assert.equal(result.runner.modules.lookout.available, true);
  assert.deepEqual(result.runner.calls.filter(({ command }) => command === "lookout"), []);
});

test("reports a repository that Charts does not list and suggests its path folder", async () => {
  const result = await runScenario({
    useRepositoryPath: true,
    entries: [],
  });
  const report = reportOf(result);
  assert.equal(result.code, 0);
  assert.deepEqual(ownerItems(report).map((item) => item.code), ["not-in-charts"]);
  assert.equal(ownerItems(report)[0].details.suggested_id, "demo");
});

test("reports Charts missing as an owner item", async () => {
  const result = await runScenario({ chartsAvailable: false });
  assert.equal(result.code, 0);
  assert.deepEqual(ownerItems(reportOf(result)).map((item) => item.code), ["charts-unavailable"]);
});

test("reports an unsupported Charts version as an owner item", async () => {
  const result = await runScenario({ chartsVersion: "2.0.0" });
  assert.equal(result.code, 0);
  assert.deepEqual(ownerItems(reportOf(result)).map((item) => item.code), ["charts-unavailable"]);
});

test("reports a failing Charts search as an owner item", async () => {
  const result = await runScenario({ entries: [], failCharts: ["find:demo"] });
  assert.equal(result.code, 0);
  assert.deepEqual(ownerItems(reportOf(result)).map((item) => item.code), ["charts-unavailable"]);
});

test("reports a Charts failure while checking the repository key", async () => {
  const result = await runScenario({ failCharts: ["find:NBR"] });
  assert.equal(result.code, 0);
  assert.deepEqual(ownerItems(reportOf(result)).map((item) => item.code), ["charts-unavailable"]);
  assert.equal(ownerItems(reportOf(result))[0].details.phase, "check-key-conflict");
});

test("reports an unusable local path", async () => {
  const result = await runScenario({
    entries: [{ ...DEFAULT_ENTRY, local_path: "/missing/repository", local_path_status: "missing" }],
  });
  assert.equal(result.code, 0);
  assert.deepEqual(ownerItems(reportOf(result)).map((item) => item.code), ["local-path-unusable"]);
});

test("marks a Charts path unusable when it is not a Git worktree", async () => {
  const result = await runScenario({ failGit: true });
  const report = reportOf(result);
  assert.equal(result.code, 0);
  assert.deepEqual(ownerItems(report).map((item) => item.code), ["local-path-unusable"]);
  assert.equal((report.repository as JsonRecord).local_path, null);
  assert.equal((report.repository as JsonRecord).local_path_status, "unusable");
});

test("uses a usable --repo-path when Charts has no usable path", async () => {
  const result = await runScenario({
    useRepoPathOption: true,
    entries: [{ ...DEFAULT_ENTRY, local_path: null, local_path_status: "missing" }],
  });
  const report = reportOf(result);
  assert.equal(result.code, 0);
  assert.equal((report.repository as JsonRecord).local_path, result.runner.repositoryPath);
  assert.equal((report.repository as JsonRecord).local_path_status, "ok");
  assert.deepEqual(ownerItems(report), []);
});

test("reports a missing repository key", async () => {
  const result = await runScenario({ entries: [{ ...DEFAULT_ENTRY, key: undefined }] });
  assert.equal(result.code, 0);
  assert.deepEqual(ownerItems(reportOf(result)).map((item) => item.code), ["key-missing"]);
});

test("reports a key used by another Charts repository", async () => {
  const result = await runScenario({
    searchResults: {
      NBR: [
        { type: "repository", id: "demo", name: "Demo", key: "NBR" },
        { type: "repository", id: "other", name: "Other", key: "NBR" },
      ],
    },
  });
  const items = ownerItems(reportOf(result));
  assert.equal(result.code, 0);
  assert.deepEqual(items.map((item) => item.code), ["key-conflict"]);
  assert.equal(items[0].details.key, "NBR");
});

test("reports an exact key conflict from the second catalog", async () => {
  const conflict = { type: "repository", id: "other", name: "Other", key: "NBR" };
  const result = await runScenario({
    entries: [DEFAULT_ENTRY, conflict],
    catalogEntries: { private: [DEFAULT_ENTRY], work: [conflict] },
  });
  const items = ownerItems(reportOf(result));
  assert.equal(result.code, 0);
  assert.deepEqual(items.map((item) => item.code), ["key-conflict"]);
  assert.deepEqual(items[0].details.repositories, [{ id: "other", name: "Other" }]);
});

test("does not report a conflict for a partially matching key in the second catalog", async () => {
  const partial = { type: "repository", id: "other", name: "Other", key: "NBR-EXTRA" };
  const result = await runScenario({
    entries: [DEFAULT_ENTRY, partial],
    catalogEntries: { private: [DEFAULT_ENTRY], work: [partial] },
  });
  assert.equal(result.code, 0);
  assert.deepEqual(ownerItems(reportOf(result)), []);
});

test("reports Charts unavailable for an empty or failing catalog list", async () => {
  const empty = await runScenario({ catalogNames: [], entries: [] });
  const emptyItem = ownerItems(reportOf(empty))[0];
  assert.equal(emptyItem.code, "charts-unavailable");
  assert.match(emptyItem.message, /charts catalog create/);
  assert.match(emptyItem.message, /charts catalog clone/);

  const failed = await runScenario({ failCharts: ["catalog:list"] });
  const failedItem = ownerItems(reportOf(failed))[0];
  assert.equal(failedItem.code, "charts-unavailable");
  assert.match(failedItem.message, /Charts is down/);
});

test("reports a key used by Logbook changes for another repository", async () => {
  const result = await runScenario({
    changes: [change(), change({ id: "NBR-0010", repository: "other", slug: "other" })],
  });
  const items = ownerItems(reportOf(result));
  assert.equal(result.code, 0);
  assert.deepEqual(items.map((item) => item.code), ["key-conflict"]);
  assert.deepEqual(items[0].details.repositories, ["other"]);
});

test("reports key drift with both the Charts and Logbook keys", async () => {
  const result = await runScenario({ changes: [change({ id: "OLD-0001" })] });
  const items = ownerItems(reportOf(result));
  assert.equal(result.code, 0);
  assert.deepEqual(items.map((item) => item.code), ["key-drift"]);
  assert.deepEqual(items[0].details, { charts_key: "NBR", logbook_key: "OLD" });
});

test("reports a Charts key of 2 or 6 characters as key-invalid and skips its conflict and drift checks", async () => {
  for (const key of ["NB", "NBRIDG"]) {
    const other = { type: "repository", id: "other", name: "Other", key };
    const result = await runScenario({
      entries: [{ ...DEFAULT_ENTRY, key: ` ${key} ` }, other],
      searchResults: { [key]: [{ ...DEFAULT_ENTRY, key }, other] },
      changes: [change({ id: "OLD-0001" }), change({ id: `${key}-0002`, repository: "other", slug: "other" })],
    });
    const items = ownerItems(reportOf(result));
    assert.equal(result.code, 0);
    assert.deepEqual(items.map((item) => item.code), ["key-invalid"], key);
    assert.deepEqual(items[0].details, { repository: "demo", key });
    assert.equal(result.runner.calls.some(({ command, args }) => command === "charts" && args.includes(key)), false, key);
    assert.equal(result.logbook?.calls.some(({ operation }) => operation === "record"), false, key);
  }
});

test("does not report key-invalid for Charts keys of 3, 4, or 5 characters", async () => {
  for (const key of ["NBR", "NBRI", "NBRID"]) {
    const result = await runScenario({
      entries: [{ ...DEFAULT_ENTRY, key }],
      changes: [change({ id: `${key}-0001` })],
    });
    assert.equal(result.code, 0);
    assert.deepEqual(ownerItems(reportOf(result)), [], key);
  }
});

test("does not read a key from Logbook change IDs with 2- or 6-character keys", async () => {
  const result = await runScenario({ changes: [change(), change({ id: "NB-0002" }), change({ id: "NBRIDG-0003" })] });
  assert.equal(result.code, 0);
  assert.deepEqual(ownerItems(reportOf(result)), []);
});

test("asks the owner to choose among volumes already used by the repository", async () => {
  const result = await runScenario({ changes: [change(), change({ id: "NBR-0008", volume: "work" })] });
  const items = ownerItems(reportOf(result));
  assert.equal(result.code, 0);
  assert.deepEqual(items.map((item) => item.code), ["choose-volume"]);
  assert.deepEqual(items[0].details.volumes, ["private", "work"]);
});

test("asks the owner to choose among registered volumes", async () => {
  const result = await runScenario({ changes: [], volumes: [{ name: "private" }, { name: "work" }] });
  const items = ownerItems(reportOf(result));
  assert.equal(result.code, 0);
  assert.deepEqual(items.map((item) => item.code), ["choose-volume"]);
  assert.deepEqual(items[0].details.volumes, ["private", "work"]);
});

test("reports the Logbook setup hint when no volume exists", async () => {
  const result = await runScenario({ changes: [], volumes: [] });
  const items = ownerItems(reportOf(result));
  assert.equal(result.code, 0);
  assert.deepEqual(items.map((item) => item.code), ["no-volume"]);
  assert.equal(items[0].details.hint, "logbook init Demo");
});

test("reports the Logbook as unavailable for recorded changes", async () => {
  const result = await runScenario({ logbookAvailable: false, withLogbook: false });
  assert.equal(result.code, 0);
  assert.deepEqual(ownerItems(reportOf(result)).map((item) => item.code), ["logbook-unavailable"]);
});

test("checks the Charts key even when Logbook is unavailable", async () => {
  const result = await runScenario({
    logbookAvailable: false,
    withLogbook: false,
    searchResults: {
      NBR: [
        { type: "repository", id: "demo", name: "Demo", key: "NBR" },
        { type: "repository", id: "other", name: "Other", key: "NBR" },
      ],
    },
  });
  assert.equal(result.code, 0);
  assert.deepEqual(ownerItems(reportOf(result)).map((item) => item.code), ["logbook-unavailable", "key-conflict"]);
});

test("unrecorded results omit key and Logbook fields when Logbook is available", async () => {
  const result = await runScenario({ args: ["demo", "--unrecorded", "--json"] });
  const report = reportOf(result);
  assert.equal(result.code, 0);
  assert.equal("key" in (report.repository as JsonRecord), false);
  assert.equal("volume" in report, false);
  assert.equal("logbook_check" in report, false);
  assert.deepEqual(ownerItems(report), []);
  assert.deepEqual(result.logbook?.calls, []);
});

test("unrecorded results have no Logbook item when Logbook is missing", async () => {
  const result = await runScenario({
    args: ["demo", "--unrecorded", "--json"],
    logbookAvailable: false,
    withLogbook: false,
  });
  const report = reportOf(result);
  assert.equal(result.code, 0);
  assert.equal("volume" in report, false);
  assert.equal("logbook_check" in report, false);
  assert.deepEqual(ownerItems(report), []);
});

test("returns the Logbook's typed version error and exit code", async () => {
  const result = await runScenario({ logbookVersion: "1.3.0" });
  assert.equal(result.code, 4);
  const body = JSON.parse(result.stdout) as JsonRecord;
  assert.equal((body.error as JsonRecord).code, "module-version-unsupported");
});

test("does not report a key conflict when the search text matches only a name", async () => {
  const result = await runScenario({
    searchResults: {
      NBR: [
        { type: "repository", id: "demo", name: "Demo", key: "NBR" },
        { type: "repository", id: "other", name: "NBR", key: "OTHER" },
      ],
    },
  });
  assert.equal(result.code, 0);
  assert.deepEqual(ownerItems(reportOf(result)), []);
});

test("returns an external error when a required Logbook read fails", async () => {
  const result = await runScenario({ logbookListFailure: true });
  assert.equal(result.code, 4);
  const body = JSON.parse(result.stdout) as JsonRecord;
  assert.equal((body.error as JsonRecord).code, "external");
});

test("runs only read commands and leaves the target repository unchanged", async () => {
  const fixture = await repositoryFixture();
  try {
    const before = await treeSnapshot(fixture.root);
    const runner = new FakeRunner(fixture.repositoryPath, {
      logbookChanges: [],
      logbookVolumes: [{ name: "private" }],
    });
    let stdout = "";
    const code = await runPrepare(["demo", "--json"], {
      runner,
      environment: {},
      homeDirectory: fixture.root,
      modules: runner.modules,
      stdout: (text) => { stdout += text; },
      stderr: () => {},
    });

    const after = await treeSnapshot(fixture.root);
    assert.equal(code, 0);
    assert.deepEqual(after, before);
    assert.equal(stdout.includes("not returned"), false);
    assert.ok(runner.calls.every(({ command, args }) => {
      if (command === "git") {
        return args[0] === "-C" && args[1] === fixture.repositoryPath &&
          args[2] === "rev-parse" && args[3] === "--show-toplevel";
      }
      if (command === "charts") return ["--version", "show", "find", "catalog"].includes(args[0]);
      if (command === "logbook") return ["--version", "list", "volumes", "check"].includes(args[0]);
      return false;
    }), "prepare ran a command outside the read-only allowlist");
  } finally {
    await rm(fixture.root, { recursive: true, force: true });
  }
});
