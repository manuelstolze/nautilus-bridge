import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createInMemoryLogbook } from "../../shared/in-memory-logbook.ts";
import type { Change } from "../../../src/shared/logbook.ts";
import type { CommandResult, ModuleDiscovery, Runner } from "../../../src/shared/types.ts";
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
    ...overrides,
  };
}

class FakeRunner implements Runner {
  readonly calls: Array<{ command: string; args: string[] }> = [];
  readonly modules: ModuleDiscovery = { charts: CHARTS, logbook: LOGBOOK };
  readonly repositoryPath: string;
  constructor(repositoryPath: string) {
    this.repositoryPath = repositoryPath;
  }

  run(command: string, args: string[]): CommandResult {
    this.calls.push({ command, args });
    if (args[0] === "--version") {
      const module = command === "charts" ? "charts" : "logbook";
      return { code: 0, stdout: JSON.stringify({ module, version: "1.0.0" }), stderr: "" };
    }
    if (command === "git" && args.includes("rev-parse")) {
      return { code: 0, stdout: `${this.repositoryPath}\n`, stderr: "" };
    }
    if (command === "charts" && args[0] === "show" && args[1] === "demo") {
      return {
        code: 0,
        stdout: JSON.stringify({
          type: "repository",
          id: "demo",
          name: "Demo",
          key: "NBR",
          local_path: this.repositoryPath,
          local_path_status: "ok",
          resolved_ticket_key: "ABC",
        }),
        stderr: "",
      };
    }
    if (command === "charts" && args[0] === "find" && args[1] === "NBR") {
      return {
        code: 0,
        stdout: JSON.stringify({ entries: [{ type: "repository", id: "demo", name: "Demo", key: "NBR" }] }),
        stderr: "",
      };
    }
    throw new Error(`unexpected command: ${command} ${args.join(" ")}`);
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

test("returns the full resolved record and exits zero", async () => {
  const fixture = await repositoryFixture();
  try {
    const runner = new FakeRunner(fixture.repositoryPath);
    const logbook = createInMemoryLogbook({
      changes: [change()],
      checkResult: { ok: true, errors: [], warnings: ["check warning"] },
    });
    let stdout = "";
    const code = await runPrepare(["demo", "--json"], {
      runner,
      environment: {},
      homeDirectory: fixture.root,
      modules: runner.modules,
      logbook,
      stdout: (text) => { stdout += text; },
      stderr: () => {},
    });

    assert.equal(code, 0);
    assert.deepEqual(JSON.parse(stdout), {
      repository: {
        id: "demo",
        name: "Demo",
        key: "NBR",
        local_path: fixture.repositoryPath,
        local_path_status: "ok",
        resolved_ticket_key: "ABC",
      },
      candidates: [],
      instructions: {
        constitution: join(fixture.repositoryPath, "CONSTITUTION.md"),
        agents: join(fixture.repositoryPath, "AGENTS.md"),
        claude: join(fixture.repositoryPath, "CLAUDE.md"),
      },
      needs_owner: [],
      volume: "private",
      logbook_check: { warnings: ["check warning"] },
    });
  } finally {
    await rm(fixture.root, { recursive: true, force: true });
  }
});
