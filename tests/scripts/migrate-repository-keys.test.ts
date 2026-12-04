import assert from "node:assert/strict";
import test from "node:test";
import type { CommandResult, JsonRecord, ModuleDiscovery, Runner } from "../../src/shared/types.ts";
import { runKeyMigration } from "../../src/stations/chart-table/key-migration.ts";

type KeyRecord = { repository: string; volume: string; key: string; ranges: Array<{ key: string; first: number; last: number | null }> };

const MODULES: ModuleDiscovery = {
  charts: { command: "charts", args: [], available: true, overridden: false },
  logbook: { command: "logbook", args: [], available: true, overridden: false },
  lookout: { command: "lookout", args: [], available: true, overridden: false },
};
const MAP = "d3x=work,nautilus=private";

// Answers `charts` and `logbook` commands from in-memory data, and records
// each call. `logbook key add` adds a key record unless the key is listed in
// failKeys.
class FakeCommands implements Runner {
  readonly calls: string[][] = [];
  readonly catalogs: Record<string, JsonRecord[]> = {
    nautilus: [
      { type: "repository", id: "nautilus-bridge", key: "NBR" },
      { type: "repository", id: "drifted", key: "NEW" },
      { type: "system", id: "nautilus" },
    ],
    d3x: [
      { type: "repository", id: "charts-only", key: "CHO" },
      { type: "repository", id: "taken", key: "NBR" },
      { type: "repository", id: "keyless" },
    ],
  };
  readonly changes = [
    { id: "NBR-0001", repository: "nautilus-bridge", volume: "private" },
    { id: "OLD-0001", repository: "drifted", volume: "work" },
    { id: "SKP-0001", repository: "recorded", volume: "work" },
  ];
  readonly keyRecords: KeyRecord[] = [record("recorded", "SKP", "work")];
  readonly failKeys = new Set<string>();

  run(command: string, args: string[]): CommandResult {
    this.calls.push([command, ...args]);
    const json = (value: unknown, code = 0): CommandResult => ({ code, stdout: JSON.stringify(value), stderr: "" });
    if (args[0] === "--version") return json({ module: command, version: command === "charts" ? "4.0.0" : "2.0.0" });
    if (command === "charts" && args[0] === "catalog" && args[1] === "list") {
      return json({ catalogs: Object.keys(this.catalogs).map((name) => ({ name, path: `/c/${name}`, remote: null })) });
    }
    if (command === "charts" && args[0] === "find") return json({ entries: this.catalogs[args[args.indexOf("--catalog") + 1]] ?? [] });
    if (command === "logbook" && args[0] === "list") {
      return json(this.changes.map((item) => ({ ...item, slug: "sample", documents: { spec: { status: "approved" } } })));
    }
    if (command === "logbook" && args[0] === "key" && args[1] === "list") return json(this.keyRecords);
    if (command === "logbook" && args[0] === "key" && args[1] === "add") {
      const key = args[2];
      const repository = args[args.indexOf("--repo") + 1];
      const volume = args[args.indexOf("--volume") + 1];
      if (this.failKeys.has(key)) return json({ error: { code: "refused", message: `${key} is refused` } }, 3);
      const added = record(repository, key, volume);
      this.keyRecords.push(added);
      return json({ ...added, commit: "abc" });
    }
    throw new Error(`unexpected command: ${command} ${args.join(" ")}`);
  }

  writes(): string[][] {
    return this.calls.filter(([command, first, second]) => command === "logbook" && first === "key" && second === "add");
  }
}

function record(repository: string, key: string, volume: string): KeyRecord {
  return { repository, volume, key, ranges: [{ key, first: 1, last: null }] };
}

async function migrate(commands: FakeCommands, args: string[]): Promise<{ code: number; stdout: string; stderr: string }> {
  let stdout = "";
  let stderr = "";
  const code = await runKeyMigration(args, {
    runner: commands,
    modules: MODULES,
    stdout: (text) => { stdout += text; },
    stderr: (text) => { stderr += text; },
  });
  return { code, stdout, stderr };
}

test("a dry run prints every kind of plan line and writes nothing", async () => {
  const commands = new FakeCommands();
  const result = await migrate(commands, ["--map", MAP]);

  assert.equal(result.code, 0, result.stderr);
  assert.deepEqual(result.stdout.trimEnd().split("\n"), [
    "add-from-folders drifted OLD volume=work",
    "mismatch drifted folders=OLD charts=NEW; the folder key is added",
    "add-from-folders nautilus-bridge NBR volume=private",
    "skip recorded SKP: already recorded",
    "add-from-charts charts-only CHO volume=work catalog=d3x",
    "conflict taken NBR: nautilus-bridge already holds NBR; skipped",
    "Dry run: 3 keys to add. Nothing was written; run again with --apply to add them.",
  ]);
  assert.deepEqual(commands.writes(), []);
  assert.ok(commands.calls.every(([command]) => command === "charts" || command === "logbook"));
});

test("--apply adds exactly the planned keys with their volumes, and a second run plans nothing", async () => {
  const commands = new FakeCommands();
  const applied = await migrate(commands, ["--map", MAP, "--apply"]);

  assert.equal(applied.code, 0, applied.stderr);
  assert.deepEqual(commands.writes(), [
    ["logbook", "key", "add", "OLD", "--repo", "drifted", "--volume", "work", "--json"],
    ["logbook", "key", "add", "NBR", "--repo", "nautilus-bridge", "--volume", "private", "--json"],
    ["logbook", "key", "add", "CHO", "--repo", "charts-only", "--volume", "work", "--json"],
  ]);
  assert.match(applied.stdout, /Added 3 keys; 0 failed\./);

  commands.calls.length = 0;
  const again = await migrate(commands, ["--map", MAP, "--apply"]);
  assert.equal(again.code, 0, again.stderr);
  assert.deepEqual(commands.writes(), []);
  const planned = again.stdout.trimEnd().split("\n").filter((line) => !line.startsWith("Added"));
  assert.ok(planned.every((line) => line.startsWith("skip ") || line.startsWith("conflict taken ")), planned.join("\n"));
});

test("a missing catalog mapping refuses before any write", async () => {
  const commands = new FakeCommands();
  const result = await migrate(commands, ["--map", "nautilus=private", "--apply"]);

  assert.equal(result.code, 1);
  assert.match(result.stderr, /no volume for catalog d3x/);
  assert.equal(result.stdout, "");
  assert.deepEqual(commands.writes(), []);
});

test("one failed add makes the exit code 3 while the other adds still run", async () => {
  const commands = new FakeCommands();
  commands.failKeys.add("NBR");
  const result = await migrate(commands, ["--map", MAP, "--apply"]);

  assert.equal(result.code, 3);
  assert.equal(commands.writes().length, 3);
  assert.match(result.stderr, /^failed nautilus-bridge NBR: .*NBR is refused/m);
  assert.match(result.stdout, /^added drifted OLD volume=work$/m);
  assert.match(result.stdout, /^added charts-only CHO volume=work$/m);
  assert.match(result.stdout, /Added 2 keys; 1 failed\./);
});

test("usage errors exit 1 and run no command; an unsupported module exits 4", async () => {
  for (const args of [[], ["--map", "d3x"], ["--apply"], ["--map", MAP, "--bogus"]]) {
    const commands = new FakeCommands();
    const result = await migrate(commands, args);
    assert.equal(result.code, 1, JSON.stringify(args));
    assert.match(result.stderr, /Usage: npm run migrate-keys/);
    assert.deepEqual(commands.calls, []);
  }

  const commands = new FakeCommands();
  const run = commands.run.bind(commands);
  commands.run = (command, args) => command === "logbook" && args[0] === "--version"
    ? { code: 0, stdout: JSON.stringify({ module: "logbook", version: "1.3.0" }), stderr: "" }
    : run(command, args);
  const result = await migrate(commands, ["--map", MAP]);
  assert.equal(result.code, 4);
  assert.match(result.stderr, /\^2\.0/);
  assert.deepEqual(commands.writes(), []);
});
