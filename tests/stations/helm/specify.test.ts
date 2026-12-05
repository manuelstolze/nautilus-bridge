import assert from "node:assert/strict";
import "../../shared/temporary-state.ts";
import {
  chmodSync,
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
import { fileURLToPath } from "node:url";
import test from "node:test";
import { main } from "../../../scripts/bridge.ts";
import type { CommandResult, ModuleDiscovery, Runner } from "../../../src/shared/types.ts";
import { createReviewTabs, type Runtime } from "../../../src/stations/helm/agent-pane.ts";
import {
  bridgeCheckout,
  runSpecifyCommand,
  SPECIFY_READINESS_TEMPLATE_PATH,
  specifyJson,
  type SpecifyDependencies,
} from "../../../src/stations/helm/specify.ts";
import { InMemoryHc } from "./in-memory-hc.ts";
import { InMemoryHerdr } from "./in-memory-herdr.ts";

const REQUEST = "Use the bridge-specify skill: make the repository demo agent-ready (readiness request).";
const CHARTS = { command: "charts", args: [], available: true, overridden: false };

type World = {
  root: string;
  repository: string;
  // The Bridge checkout the entry file lives in.
  checkout: string;
  // A symlink to the entry file, as ~/.local/bin/bridge is.
  entryLink: string;
  hc: InMemoryHc;
  herdr: InMemoryHerdr;
  runner: Runner;
  calls: Array<{ command: string; args: string[] }>;
  runtime: Runtime;
  // Answers to the harness check's status commands, by harness.
  harness: Map<string, CommandResult>;
  charts: Map<string, Record<string, unknown>>;
};

function withWorld(body: (world: World) => Promise<void>): Promise<void> {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "bridge-specify-")));
  const repository = join(root, "demo");
  mkdirSync(repository);
  const checkout = join(root, "nautilus-bridge");
  mkdirSync(join(checkout, "scripts"), { recursive: true });
  writeFileSync(join(checkout, "scripts", "bridge.ts"), "");
  mkdirSync(join(root, "bin"));
  const entryLink = join(root, "bin", "bridge");
  symlinkSync(join(checkout, "scripts", "bridge.ts"), entryLink);

  let time = 0;
  const runtime: Runtime = {
    now: () => time,
    sleep: async (milliseconds) => {
      time += milliseconds;
    },
  };
  const hc = new InMemoryHc(runtime.now);
  const herdr = new InMemoryHerdr(runtime.now);
  const harness = new Map<string, CommandResult>();
  const charts = new Map<string, Record<string, unknown>>([
    ["demo", { id: "demo", local_path: repository, local_path_status: "ok" }],
  ]);
  const calls: Array<{ command: string; args: string[] }> = [];
  const runner: Runner = {
    run(command, args) {
      calls.push({ command, args });
      if (command === "hc") return hc.run(command, args);
      if (command === "herdr") return herdr.run(command, args);
      if (command === "sh" && args[1] === 'command -v "$1"')
        return { code: 0, stdout: `/opt/bin/${args[3]}\n`, stderr: "" };
      if (command === "/opt/bin/claude") {
        return harness.get("claude") ?? { code: 0, stdout: JSON.stringify({ loggedIn: true }), stderr: "" };
      }
      if (command === "/opt/bin/pi") {
        return harness.get("pi") ?? { code: 0, stdout: "provider  model\nopencode  big-pickle\n", stderr: "" };
      }
      if (command === "charts" && args[0] === "--version") {
        return { code: 0, stdout: JSON.stringify({ module: "charts", version: "4.0.0" }), stderr: "" };
      }
      if (command === "charts" && args[0] === "show") {
        const entry = charts.get(args[1]);
        return entry
          ? { code: 0, stdout: JSON.stringify(entry), stderr: "" }
          : {
              code: 2,
              stdout: JSON.stringify({ error: { code: "entry-not-found", message: `no entry ${args[1]}` } }),
              stderr: "",
            };
      }
      return { code: 127, stdout: "", stderr: `unexpected command: ${command}` };
    },
  };
  return body({ root, repository, checkout, entryLink, hc, herdr, runner, calls, runtime, harness, charts }).finally(
    () => rmSync(root, { recursive: true, force: true }),
  );
}

function modules(chartsAvailable = true): ModuleDiscovery {
  return {
    logbook: { command: "logbook", args: [], available: false, overridden: false },
    charts: { ...CHARTS, available: chartsAvailable },
    lookout: { command: "lookout", args: [], available: true, overridden: false },
  };
}

function dependencies(
  world: World,
  backend: "hc" | "herdr",
  overrides: Partial<SpecifyDependencies> = {},
): SpecifyDependencies {
  return {
    runner: world.runner,
    environment: {},
    entryPath: world.entryLink,
    modules: modules(),
    backend,
    tabs: createReviewTabs({ runner: world.runner, runtime: world.runtime }),
    runtime: world.runtime,
    timeoutMs: 5_000,
    ...overrides,
  };
}

// No pane, tab, terminal, or workspace was opened on either backend.
function assertNothingOpened(world: World): void {
  assert.deepEqual(
    world.calls.filter(({ command }) => command === "hc" || command === "herdr"),
    [],
  );
  assert.equal(world.hc.terminals.length, 0);
  assert.equal(world.herdr.tabs.length, 0);
}

test("without --readiness, specify gives a usage error and opens nothing", async () => {
  await withWorld(async (world) => {
    const result = await runSpecifyCommand(["demo"], dependencies(world, "hc"));
    assert.equal(result.kind, "report");
    if (result.kind !== "report") return;
    assert.equal(result.code, 1);
    assert.equal(result.report.error?.code, "usage");
    assert.equal(result.report.message, "specify requires --readiness; it opens only readiness requests");
    assert.deepEqual(world.calls, []);
    assertNothingOpened(world);
  });
});

test("a repository that Charts does not list gives unknown-repository and opens nothing", async () => {
  await withWorld(async (world) => {
    const result = await runSpecifyCommand(["missing", "--readiness"], dependencies(world, "hc"));
    assert.equal(result.kind, "report");
    if (result.kind !== "report") return;
    assert.equal(result.report.error?.code, "unknown-repository");
    assert.equal(result.code, 2);
    assert.equal(result.report.message, "Charts lists no repository with ID missing. No session was opened.");
    assertNothingOpened(world);
  });
});

test("without Charts, specify gives the Charts-unavailable error and opens nothing", async () => {
  await withWorld(async (world) => {
    const result = await runSpecifyCommand(
      ["demo", "--readiness"],
      dependencies(world, "herdr", { modules: modules(false) }),
    );
    assert.equal(result.kind, "report");
    if (result.kind !== "report") return;
    assert.equal(result.report.error?.code, "repository-unavailable");
    assert.equal(result.code, 4);
    assert.match(result.report.message, /^Charts is required to find the repository's space, but it is unavailable: /);
    assertNothingOpened(world);
  });
});

test("a failed harness check stops with its message before anything opens", async () => {
  await withWorld(async (world) => {
    world.harness.set("claude", { code: 0, stdout: JSON.stringify({ loggedIn: false }), stderr: "" });
    for (const backend of ["hc", "herdr"] as const) {
      const result = await runSpecifyCommand(["demo", "--readiness"], dependencies(world, backend));
      assert.equal(result.kind, "report");
      if (result.kind !== "report") return;
      assert.equal(result.report.ok, false);
      assert.notEqual(result.code, 0);
      assert.match(result.report.message, /^Claude is not logged in .*claude auth status reports loggedIn: false/);
      assert.equal(result.report.harness_type, "claude");
    }
    assertNothingOpened(world);
  });
});

test("on herdr-core, the session is a terminal in the repository space, in the Bridge checkout, with no change label", async () => {
  await withWorld(async (world) => {
    const result = await runSpecifyCommand(["demo", "--readiness"], dependencies(world, "hc"));
    assert.equal(result.kind, "report");
    if (result.kind !== "report") return;
    assert.equal(result.report.ok, true, result.report.message);
    const sessions = world.hc.terminals.filter((terminal) => terminal.labels["nautilus.role"] === "specify");
    assert.equal(sessions.length, 1);
    const [session] = sessions;
    assert.equal(session.cwd, world.checkout);
    assert.equal(session.labels["herdr.space"], "nautilus-repo-demo");
    assert.equal(session.labels["nautilus.harness"], "claude");
    assert.deepEqual(session.argv, ["/opt/bin/claude"]);
    assert.equal("nautilus.change" in session.labels, false);
    assert.deepEqual(session.sent, [REQUEST]);
    // The repository space is the repository's own shell in its main checkout.
    const repositoryShell = world.hc.terminals.find((terminal) => terminal.labels["nautilus.role"] === "repository");
    assert.equal(repositoryShell?.cwd, world.repository);
    assert.deepEqual(specifyJson(result.report), {
      repository: "demo",
      backend: "hc",
      harness_type: "claude",
      space: "nautilus-repo-demo",
    });
    assert.match(result.report.message, /^Specify session for demo opened in herdr-app space nautilus-repo-demo/);
    assert.equal(
      world.calls.some(({ command }) => command === "herdr"),
      false,
    );
  });
});

test("on herdr-core, an existing labelled terminal in the main checkout names the repository space", async () => {
  await withWorld(async (world) => {
    world.hc.addTerminal({ cwd: world.repository, labels: { "herdr.space": "owner-space" } });
    const result = await runSpecifyCommand(["demo", "--readiness"], dependencies(world, "hc"));
    assert.equal(result.kind === "report" && result.report.ok, true);
    const session = world.hc.terminals.find((terminal) => terminal.labels["nautilus.role"] === "specify");
    assert.equal(session?.labels["herdr.space"], "owner-space");
  });
});

test("--harness-type pi starts Pi instead of the default Claude", async () => {
  await withWorld(async (world) => {
    const result = await runSpecifyCommand(["demo", "--readiness", "--harness-type", "pi"], dependencies(world, "hc"));
    assert.equal(result.kind === "report" && result.report.ok, true);
    const session = world.hc.terminals.find((terminal) => terminal.labels["nautilus.role"] === "specify");
    assert.deepEqual(session?.argv, ["/opt/bin/pi"]);
    assert.equal(session?.labels["nautilus.harness"], "pi");
  });
});

test("on Herdr TUI, the session is a tab in the repository workspace, in the Bridge checkout, without a worktree", async () => {
  await withWorld(async (world) => {
    world.herdr.addRepositoryWorkspace("workspace-demo", world.repository);
    world.herdr.newTabPane = { content: "agent", agent: "claude" };
    const result = await runSpecifyCommand(["demo", "--readiness"], dependencies(world, "herdr"));
    assert.equal(result.kind, "report");
    if (result.kind !== "report") return;
    assert.equal(result.report.ok, true, result.report.message);
    const created = world.calls.filter(
      ({ command, args }) => command === "herdr" && args[0] === "tab" && args[1] === "create",
    );
    assert.equal(created.length, 1);
    const args = created[0].args;
    assert.equal(args[args.indexOf("--workspace") + 1], "workspace-demo");
    assert.equal(args[args.indexOf("--cwd") + 1], world.checkout);
    assert.equal(
      world.calls.some(
        ({ command, args: herdrArgs }) => command === "herdr" && herdrArgs[0] === "worktree" && herdrArgs[1] !== "list",
      ),
      false,
    );
    const pane = world.herdr.panes.find((item) => item.id === world.herdr.tabs[0].paneId);
    assert.deepEqual(pane?.sent, [REQUEST]);
    assert.deepEqual(specifyJson(result.report), {
      repository: "demo",
      backend: "herdr",
      harness_type: "claude",
      space: "workspace-demo",
    });
    assert.match(result.report.message, /^Specify session for demo opened in Herdr TUI workspace workspace-demo/);
    assert.equal(
      world.calls.some(({ command }) => command === "hc"),
      false,
    );
  });
});

test("the Bridge checkout is found from the entry file through a symlink", async () => {
  await withWorld(async (world) => {
    assert.equal(bridgeCheckout(world.entryLink), world.checkout);
    const repositoryRoot = realpathSync(fileURLToPath(new URL("../../..", import.meta.url)));
    assert.equal(bridgeCheckout(fileURLToPath(new URL("../../../scripts/bridge.ts", import.meta.url))), repositoryRoot);
  });
});

test("the prompt template is the one-line readiness request", () => {
  assert.equal(
    readFileSync(SPECIFY_READINESS_TEMPLATE_PATH, "utf8").trim(),
    "Use the bridge-specify skill: make the repository {{repository}} agent-ready (readiness request).",
  );
});

test("bridge specify --json prints exactly the repository, backend, harness type, and space", async () => {
  await withWorld(async (world) => {
    // Discovery finds `charts` on this PATH; the runner answers it.
    writeFileSync(join(world.root, "bin", "charts"), "#!/bin/sh\nexit 0\n");
    chmodSync(join(world.root, "bin", "charts"), 0o755);
    let stdout = "";
    const original = process.stdout.write;
    process.stdout.write = ((chunk: string | Uint8Array) => {
      stdout += String(chunk);
      return true;
    }) as typeof process.stdout.write;
    let code: number;
    try {
      code = await main(["specify", "demo", "--readiness", "--json"], world.runner, {
        PATH: join(world.root, "bin"),
        HC_TERMINAL_ID: "t0",
      });
    } finally {
      process.stdout.write = original;
    }
    assert.equal(code, 0, stdout);
    assert.deepEqual(JSON.parse(stdout), {
      repository: "demo",
      backend: "hc",
      harness_type: "claude",
      space: "nautilus-repo-demo",
    });
    const session = world.hc.terminals.find((terminal) => terminal.labels["nautilus.role"] === "specify");
    assert.equal(session?.cwd, realpathSync(fileURLToPath(new URL("../../..", import.meta.url))));
    assert.deepEqual(session?.sent, [REQUEST]);
  });
});
