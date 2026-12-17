import assert from "node:assert/strict";
import "../../shared/temporary-state.ts";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { main } from "../../../scripts/bridge.ts";
import type { CommandResult, ModuleDiscovery, Runner } from "../../../src/shared/types.ts";
import { writeDeck } from "../../../src/shared/settings.ts";
import { createReviewTabs, type Runtime } from "../../../src/stations/helm/agent-pane.ts";
import type { ClaudeTrust } from "../../../src/stations/helm/claude-trust.ts";
import {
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
  // The deck that the settings in root name.
  deck: string;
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
  const deck = join(root, "nautilus");
  mkdirSync(deck);
  writeDeck(deck, {}, root);
  mkdirSync(join(root, "bin"));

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
      if (command === "/opt/bin/copilot") return { code: 0, stdout: "GitHub Copilot CLI 1.0.128.\n", stderr: "" };
      if (command === "/opt/bin/pi") {
        return harness.get("pi") ?? { code: 0, stdout: "provider  model\nopencode  big-pickle\n", stderr: "" };
      }
      if (command === "charts" && args[0] === "--version") {
        return { code: 0, stdout: JSON.stringify({ module: "charts", version: "0.1.0" }), stderr: "" };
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
  return body({ root, repository, deck, hc, herdr, runner, calls, runtime, harness, charts }).finally(() =>
    rmSync(root, { recursive: true, force: true }),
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
    homeDirectory: world.root,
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
    assert.equal(result.report.message, "--readiness is required");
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

test("on herdr-core, the session is a terminal in the repository space, on the deck, with no change label", async () => {
  await withWorld(async (world) => {
    const result = await runSpecifyCommand(["demo", "--readiness"], dependencies(world, "hc"));
    assert.equal(result.kind, "report");
    if (result.kind !== "report") return;
    assert.equal(result.report.ok, true, result.report.message);
    const sessions = world.hc.terminals.filter((terminal) => terminal.labels["nautilus.role"] === "specify");
    assert.equal(sessions.length, 1);
    const [session] = sessions;
    assert.equal(session.cwd, world.deck);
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

test("on Herdr TUI, the session is a tab in the repository workspace, on the deck, without a worktree", async () => {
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
    assert.equal(args[args.indexOf("--cwd") + 1], world.deck);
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

// Claude trust files that record each write, with the hc terminals open then.
function recordedTrust(world: World, trustRepository: boolean) {
  const writes: Array<{ content: string; terminals: number }> = [];
  let content: string | undefined;
  let pending = "";
  const trust: ClaudeTrust = {
    settings: () => ({
      path: "settings.json",
      settings: {
        trustRepository,
        maxAgents: 3,
        maxReviews: 1,
        interval: 300,
        harnessType: "pi",
        harnessModel: "default",
        delegateUntargeted: false,
      },
      defaults: {
        maxAgents: true,
        maxReviews: true,
        interval: true,
        harnessType: true,
        harnessModel: true,
        delegateUntargeted: true,
      },
      warnings: [],
    }),
    files: {
      path: "/claude.json",
      read() {
        if (content === undefined) throw Object.assign(new Error("ENOENT"), { code: "ENOENT" });
        return content;
      },
      write(_path, next) {
        pending = next;
      },
      rename() {
        content = pending;
        const terminals = world.hc.terminals.filter((item) => item.labels["nautilus.role"] === "specify").length;
        writes.push({ content, terminals });
      },
      remove() {},
    },
  };
  return { trust, writes };
}

test("with trustRepository on, specify records trust for the deck before Claude starts", async () => {
  await withWorld(async (world) => {
    const { trust, writes } = recordedTrust(world, true);
    const result = await runSpecifyCommand(["demo", "--readiness"], dependencies(world, "hc", { trust }));
    assert.equal(result.kind === "report" && result.report.ok, true);
    assert.equal(writes.length, 1);
    assert.equal(writes[0].terminals, 0);
    assert.deepEqual(JSON.parse(writes[0].content), { projects: { [world.deck]: { hasTrustDialogAccepted: true } } });
  });
});

test("a Copilot specify session starts with --allow-all-tools and Copilot's trust for the deck, never Claude's", async () => {
  await withWorld(async (world) => {
    const { trust: claudeTrust, writes: claudeWrites } = recordedTrust(world, true);
    const files = new Map<string, string>();
    const copilotTrust = {
      settings: claudeTrust.settings,
      files: {
        path: "/copilot/config.json",
        read: (path: string) => {
          const content = files.get(path);
          if (content === undefined) throw Object.assign(new Error("ENOENT"), { code: "ENOENT" });
          return content;
        },
        write: (path: string, content: string) => void files.set(path, content),
        rename: (from: string, to: string) => {
          files.set(to, files.get(from) ?? "");
          files.delete(from);
        },
        remove: (path: string) => void files.delete(path),
      },
    };
    const result = await runSpecifyCommand(
      ["demo", "--readiness", "--harness-type", "copilot"],
      dependencies(world, "hc", { trust: claudeTrust, copilotTrust }),
    );
    assert.equal(result.kind === "report" && result.report.ok, true);
    const session = world.hc.terminals.find((terminal) => terminal.labels["nautilus.role"] === "specify");
    assert.deepEqual(session?.argv, ["/opt/bin/copilot", "--allow-all-tools"]);
    assert.equal(session?.labels["nautilus.harness"], "copilot");
    assert.deepEqual(claudeWrites, []);
    assert.deepEqual(JSON.parse(files.get("/copilot/config.json") ?? "{}"), { trustedFolders: [world.deck] });
  });
});

test("on Herdr TUI, a Copilot specify tab starts the picker with NAUTILUS_HARNESS_ALLOW_ALL=1", async () => {
  await withWorld(async (world) => {
    world.herdr.addRepositoryWorkspace("workspace-demo", world.repository);
    world.herdr.newTabPane = { content: "shell", agent: undefined };
    const result = await runSpecifyCommand(
      ["demo", "--readiness", "--harness-type", "copilot"],
      dependencies(world, "herdr"),
    );
    assert.equal(result.kind === "report" && result.report.ok, true);
    const pane = world.herdr.panes.find((item) => item.id === world.herdr.tabs[0].paneId);
    assert.match(pane?.sent[0] ?? "", /^NAUTILUS_HARNESS_ALLOW_ALL=1 '.*start-agent\.sh'$/);
    assert.deepEqual(pane?.keys, ["g"]);
  });
});

test("with trustRepository off, or with Pi, specify records no trust", async () => {
  await withWorld(async (world) => {
    for (const [on, harness] of [
      [false, "claude"],
      [true, "pi"],
    ] as const) {
      const { trust, writes } = recordedTrust(world, on);
      const result = await runSpecifyCommand(
        ["demo", "--readiness", "--harness-type", harness],
        dependencies(world, "hc", { trust }),
      );
      assert.equal(result.kind === "report" && result.report.ok, true);
      assert.deepEqual(writes, []);
    }
  });
});

test("a failed trust write is a warning, and the session still opens", async () => {
  await withWorld(async (world) => {
    const { trust } = recordedTrust(world, true);
    trust.files.rename = () => {
      throw new Error("EACCES");
    };
    const result = await runSpecifyCommand(["demo", "--readiness"], dependencies(world, "hc", { trust }));
    assert.ok(result.kind === "report");
    assert.equal(result.report.ok, true);
    assert.match(result.report.warnings?.[0] ?? "", /could not record Claude's trust for .*EACCES/);
  });
});

test("without a deck, or with its folder deleted, specify gives deck-missing and opens nothing", async () => {
  await withWorld(async (world) => {
    const attempts = [
      { homeDirectory: join(world.root, "empty-home"), message: /^No deck is set up\./ },
      { homeDirectory: world.root, message: /^The deck's folder .* is missing\./ },
    ];
    rmSync(world.deck, { recursive: true });
    for (const { homeDirectory, message } of attempts) {
      for (const backend of ["hc", "herdr"] as const) {
        const result = await runSpecifyCommand(
          ["demo", "--readiness"],
          dependencies(world, backend, { homeDirectory }),
        );
        assert.ok(result.kind === "report");
        assert.equal(result.report.error?.code, "deck-missing");
        assert.equal(result.code, 3);
        assert.match(result.report.message, message);
        assert.match(result.report.message, /Run bridge deck init\./);
      }
    }
    assertNothingOpened(world);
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
        XDG_CONFIG_HOME: join(world.root, ".config"),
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
    assert.equal(session?.cwd, world.deck);
    assert.deepEqual(session?.sent, [REQUEST]);
  });
});
