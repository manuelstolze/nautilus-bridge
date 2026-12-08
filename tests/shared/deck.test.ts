import assert from "node:assert/strict";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import {
  bridgeCheckout,
  deckText,
  runDeckCommand,
  type DeckDependencies,
  type DeckReport,
} from "../../src/shared/deck.ts";
import { deckFiles } from "../../src/shared/deck-files.ts";
import { readSettings, settingsPath } from "../../src/shared/settings.ts";
import { recordFolderTrust, claudeTrustFiles } from "../../src/stations/helm/claude-trust.ts";

const REPOSITORY_ROOT = realpathSync(fileURLToPath(new URL("../..", import.meta.url)));
const ENTRY_PATH = join(REPOSITORY_ROOT, "scripts", "bridge.ts");
const WHOLE_LINKS = ["docs", "CONSTITUTION.md", "src"];
const SKILL_FOLDERS = [".agents/skills", ".claude/skills"];

type World = {
  home: string;
  deck: string;
  dependencies: DeckDependencies;
};

function withWorld(body: (world: World) => void): void {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "bridge-deck-")));
  try {
    body({
      home,
      deck: join(home, "nautilus"),
      dependencies: {
        environment: {},
        home,
        entryPath: ENTRY_PATH,
        trust: (folder) => recordFolderTrust(folder, claudeTrustFiles(home)),
      },
    });
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
}

function init(world: World, args: string[] = [], environment: Record<string, string> = {}): DeckReport {
  const result = runDeckCommand(["init", ...args], { ...world.dependencies, environment });
  assert.ok(result.kind === "report", result.kind === "error" ? result.error.message : result.kind);
  return result.report;
}

function conflict(world: World, args: string[] = []): string[] {
  const result = runDeckCommand(["init", ...args], world.dependencies);
  assert.ok(result.kind === "error");
  assert.equal(result.error.code, "deck-conflict", result.error.message);
  return result.error.details.entries as string[];
}

function states(entries: Array<{ path: string; state: string }>): Record<string, string> {
  return Object.fromEntries(entries.map(({ path, state }) => [path, state]));
}

// A minimal Bridge folder with one skill, as a package or an earlier checkout.
function fakeBridge(root: string, skills = ["bridge-specify"]): string {
  mkdirSync(join(root, "docs"), { recursive: true });
  mkdirSync(join(root, "src"));
  writeFileSync(join(root, "CONSTITUTION.md"), "");
  writeFileSync(join(root, "package.json"), JSON.stringify({ name: "nautilus-bridge" }));
  for (const folder of SKILL_FOLDERS) {
    mkdirSync(join(root, folder), { recursive: true });
    for (const skill of skills) mkdirSync(join(root, folder, skill));
  }
  return root;
}

function assertDeckLinks(deck: string, root: string): void {
  for (const entry of WHOLE_LINKS) assert.equal(readlinkSync(join(deck, entry)), join(root, entry), entry);
  for (const folder of SKILL_FOLDERS) {
    assert.equal(lstatSync(join(deck, folder)).isDirectory(), true, folder);
    const names = readdirSync(join(root, folder));
    assert.deepEqual(readdirSync(join(deck, folder)).sort(), names.sort(), folder);
    for (const name of names) {
      assert.equal(readlinkSync(join(deck, folder, name)), join(root, folder, name), name);
    }
  }
}

test("init sets up ~/nautilus with the files and links, saves the deck, and records trust", () => {
  withWorld((world) => {
    const report = init(world);
    assert.equal(report.path, world.deck);
    assert.equal(report.bridge_root, REPOSITORY_ROOT);
    assertDeckLinks(world.deck, REPOSITORY_ROOT);
    assert.equal(
      readFileSync(join(world.deck, "AGENTS.md"), "utf8"),
      readFileSync(join(REPOSITORY_ROOT, "templates", "deck-agents.md"), "utf8"),
    );
    assert.equal(readlinkSync(join(world.deck, "CLAUDE.md")), "AGENTS.md");
    const settings = JSON.parse(readFileSync(join(world.deck, ".claude", "settings.json"), "utf8")) as {
      permissions: { allow: string[] };
    };
    assert.deepEqual(
      settings.permissions.allow,
      ["bridge", "logbook", "charts", "library", "lookout"].map((tool) => `Bash(${tool}:*)`),
    );
    assert.equal(
      report.links.every(({ state }) => state === "created"),
      true,
    );
    assert.deepEqual(states(report.files), {
      "AGENTS.md": "written",
      "CLAUDE.md": "written",
      ".claude/settings.json": "written",
    });
    assert.equal(report.trust, "written");
    assert.deepEqual(report.warnings, []);
    assert.equal(readSettings({}, world.home).settings.deck, world.deck);
    const claude = JSON.parse(readFileSync(join(world.home, ".claude.json"), "utf8")) as {
      projects: Record<string, { hasTrustDialogAccepted: boolean }>;
    };
    assert.equal(claude.projects[world.deck]?.hasTrustDialogAccepted, true);
  });
});

test("init takes a path and creates the missing folders", () => {
  withWorld((world) => {
    const path = join(world.home, "work", "deck");
    assert.equal(init(world, [path]).path, path);
    assertDeckLinks(path, REPOSITORY_ROOT);
    assert.equal(readSettings({}, world.home).settings.deck, path);
    assert.equal(existsSync(world.deck), false);
  });
});

test("the skill paths of the workflow skills resolve from the deck", () => {
  withWorld((world) => {
    init(world);
    const skill = join(world.deck, ".agents", "skills", "bridge-delegate", "SKILL.md");
    assert.match(readFileSync(skill, "utf8"), /\.\.\/\.\.\/\.\.\/docs\/delegate\.md/);
    for (const path of [
      resolve(dirname(skill), "../../../docs/delegate.md"),
      join(world.deck, ".agents/skills/engineering/grilling/SKILL.md"),
      join(world.deck, ".claude/skills/bridge-specify/SKILL.md"),
    ]) {
      assert.equal(statSync(path).isFile(), true, path);
    }
  });
});

test("the links point into NAUTILUS_BRIDGE_ROOT when it names an existing absolute folder", () => {
  withWorld((world) => {
    const root = fakeBridge(join(world.home, "opt-real"));
    const stable = join(world.home, "opt");
    symlinkSync(root, stable);
    const report = init(world, [], { NAUTILUS_BRIDGE_ROOT: stable });
    assert.equal(report.bridge_root, stable);
    assertDeckLinks(world.deck, stable);
    assert.match(deckText(report), new RegExp(`^bridge root: ${stable}$`, "m"));
  });
});

test("an unset, relative, or missing NAUTILUS_BRIDGE_ROOT means the Bridge's real folder", () => {
  for (const value of [undefined, "", "relative/folder", ".", "/missing-bridge-root"]) {
    withWorld((world) => {
      const report = init(world, [], value === undefined ? {} : { NAUTILUS_BRIDGE_ROOT: value });
      assert.equal(report.bridge_root, REPOSITORY_ROOT, String(value));
      assertDeckLinks(world.deck, REPOSITORY_ROOT);
    });
  }
});

test("a NAUTILUS_BRIDGE_ROOT that is no Bridge folder fails and changes nothing", () => {
  withWorld((world) => {
    const result = runDeckCommand(["init"], {
      ...world.dependencies,
      environment: { NAUTILUS_BRIDGE_ROOT: world.home },
    });
    assert.ok(result.kind === "error");
    assert.equal(result.error.code, "external");
    assert.equal(existsSync(world.deck), false);
  });
});

test("the Bridge checkout is found from the entry file through a symlink", () => {
  withWorld((world) => {
    const link = join(world.home, "bridge");
    symlinkSync(ENTRY_PATH, link);
    assert.equal(bridgeCheckout(link), REPOSITORY_ROOT);
  });
});

test("a link in the skill folders that points outside a Bridge folder stays, also with --force", () => {
  withWorld((world) => {
    init(world);
    const other = join(world.home, "charts", ".agents", "skills", "charts");
    mkdirSync(other, { recursive: true });
    writeFileSync(join(world.home, "charts", "package.json"), JSON.stringify({ name: "nautilus-charts" }));
    const charts = join(world.deck, ".agents", "skills", "charts");
    symlinkSync(other, charts);
    const dangling = join(world.deck, ".agents", "skills", "gone");
    symlinkSync(join(world.home, "elsewhere", ".agents", "skills", "gone"), dangling);
    const own = join(world.deck, ".claude", "skills", "mine");
    mkdirSync(own);
    // A Bridge skill's name that the owner points elsewhere is theirs too.
    const shadowed = join(world.deck, ".claude", "skills", "grilling");
    unlinkSync(shadowed);
    symlinkSync(other, shadowed);
    for (const args of [[], ["--force"]]) {
      const report = init(world, args);
      assert.equal(readlinkSync(charts), other);
      assert.equal(lstatSync(dangling).isSymbolicLink(), true);
      assert.equal(lstatSync(own).isDirectory(), true);
      assert.equal(readlinkSync(shadowed), other);
      assert.deepEqual(report.warnings, [
        ".claude/skills/grilling does not point into a Bridge folder, so it was left as it is.",
      ]);
    }
  });
});

test("a link to a Bridge entry that no longer exists is removed", () => {
  withWorld((world) => {
    init(world);
    const link = join(world.deck, ".agents", "skills", "retired");
    symlinkSync(join(REPOSITORY_ROOT, ".agents", "skills", "retired"), link);
    // The owner's own name for an entry that still exists stays.
    const alias = join(world.deck, ".agents", "skills", "my-grilling");
    symlinkSync(join(REPOSITORY_ROOT, ".agents", "skills", "engineering", "grilling"), alias);
    const report = init(world);
    assert.equal(states(report.links)[".agents/skills/retired"], "removed");
    assert.equal(deckFiles.kind(link), "missing");
    assert.equal(lstatSync(alias).isSymbolicLink(), true);
  });
});

test("links into an earlier Bridge folder are repaired or removed, whether it still exists or not", () => {
  for (const deleted of [false, true]) {
    withWorld((world) => {
      const earlier = fakeBridge(join(world.home, "earlier"), ["bridge-specify", "retired"]);
      init(world, [], { NAUTILUS_BRIDGE_ROOT: earlier });
      if (deleted) rmSync(earlier, { recursive: true });
      const report = init(world);
      const found = states(report.links);
      assert.equal(found[".agents/skills/retired"], "removed", `deleted: ${deleted}`);
      assert.equal(found[".agents/skills/bridge-specify"], "repaired", `deleted: ${deleted}`);
      assert.equal(found.docs, "repaired");
      assertDeckLinks(world.deck, REPOSITORY_ROOT);
      assert.deepEqual(report.warnings, []);
    });
  }
});

test("a second init changes nothing and says so", () => {
  withWorld((world) => {
    init(world);
    const report = init(world);
    assert.equal(
      report.links.every(({ state }) => state === "ok"),
      true,
    );
    assert.equal(
      report.files.every(({ state }) => state === "unchanged"),
      true,
    );
    assert.equal(report.trust, "already");
    assert.match(deckText(report), /is already set up; nothing changed\./);
  });
});

test("init repairs deleted and misdirected links, and keeps an edited file until --force", () => {
  withWorld((world) => {
    init(world);
    unlinkSync(join(world.deck, "docs"));
    unlinkSync(join(world.deck, "src"));
    symlinkSync(world.home, join(world.deck, "src"));
    unlinkSync(join(world.deck, ".agents/skills/bridge-tasks"));
    unlinkSync(join(world.deck, ".claude/skills/bridge-specify"));
    symlinkSync(
      join(REPOSITORY_ROOT, ".claude/skills/bridge-tasks"),
      join(world.deck, ".claude/skills/bridge-specify"),
    );
    writeFileSync(join(world.deck, "AGENTS.md"), "mine\n");
    unlinkSync(join(world.deck, "CLAUDE.md"));
    writeFileSync(join(world.deck, "CLAUDE.md"), "also mine\n");

    const report = init(world);
    const found = states(report.links);
    for (const path of ["docs", "src", ".agents/skills/bridge-tasks", ".claude/skills/bridge-specify"]) {
      assert.equal(found[path], "repaired", path);
    }
    assertDeckLinks(world.deck, REPOSITORY_ROOT);
    assert.deepEqual(states(report.files), {
      "AGENTS.md": "kept",
      "CLAUDE.md": "kept",
      ".claude/settings.json": "unchanged",
    });
    assert.match(deckText(report), /^file kept: AGENTS\.md$/m);
    assert.equal(readFileSync(join(world.deck, "AGENTS.md"), "utf8"), "mine\n");

    const forced = init(world, ["--force"]);
    assert.equal(states(forced.files)["AGENTS.md"], "replaced");
    assert.equal(states(forced.files)["CLAUDE.md"], "replaced");
    assert.equal(readlinkSync(join(world.deck, "CLAUDE.md")), "AGENTS.md");
    assert.notEqual(readFileSync(join(world.deck, "AGENTS.md"), "utf8"), "mine\n");
  });
});

test("a real folder where a link belongs is a conflict that changes nothing, also with --force", () => {
  withWorld((world) => {
    mkdirSync(join(world.deck, "docs"), { recursive: true });
    writeFileSync(join(world.deck, "docs", "note.md"), "mine\n");
    mkdirSync(join(world.deck, ".agents", "skills", "bridge-specify"), { recursive: true });
    for (const args of [[], ["--force"]]) {
      assert.deepEqual(conflict(world, args), ["docs", ".agents/skills/bridge-specify"]);
      assert.deepEqual(readdirSync(world.deck).sort(), [".agents", "docs"]);
      assert.deepEqual(readdirSync(join(world.deck, "docs")), ["note.md"]);
      assert.equal(existsSync(settingsPath({}, world.home)), false);
      assert.equal(existsSync(join(world.home, ".claude.json")), false);
    }
  });
});

test("a linked skill folder is a conflict, so nothing is written through it", () => {
  withWorld((world) => {
    const root = fakeBridge(join(world.home, "bridge"));
    mkdirSync(world.deck);
    symlinkSync(join(root, ".agents"), join(world.deck, ".agents"));
    assert.deepEqual(conflict(world), [".agents"]);
    assert.deepEqual(readdirSync(join(root, ".agents", "skills")), ["bridge-specify"]);
    assert.equal(lstatSync(join(root, ".agents", "skills", "bridge-specify")).isDirectory(), true);
  });
});

test("a file as the deck path, or a folder where a file belongs, is a conflict", () => {
  withWorld((world) => {
    writeFileSync(world.deck, "");
    assert.deepEqual(conflict(world), [world.deck]);
    unlinkSync(world.deck);
    mkdirSync(join(world.deck, "AGENTS.md"), { recursive: true });
    assert.deepEqual(conflict(world, ["--force"]), ["AGENTS.md"]);
  });
});

test("a failed trust write is an external error, and the next run finishes the job", () => {
  withWorld((world) => {
    const failed = runDeckCommand(["init"], {
      ...world.dependencies,
      trust: () => ({ result: "failed", reason: "no access" }),
    });
    assert.ok(failed.kind === "error");
    assert.equal(failed.error.code, "external");
    assert.match(failed.error.message, /no access/);
    assert.equal(init(world).trust, "written");
  });
});

test("a failed file write is an external error without a temporary file, and the next run finishes", () => {
  withWorld((world) => {
    const failed = runDeckCommand(["init"], {
      ...world.dependencies,
      files: {
        ...deckFiles,
        write: () => {
          throw new Error("disk full");
        },
      },
    });
    assert.ok(failed.kind === "error");
    assert.equal(failed.error.code, "external");
    assert.equal(existsSync(settingsPath({}, world.home)), false);
    assert.equal(states(init(world).files)["AGENTS.md"], "written");
    assert.deepEqual(
      readdirSync(world.deck).filter((name) => name.endsWith(".tmp")),
      [],
    );
  });
});

test("deck without init, or with an unknown command or option, is a usage error", () => {
  withWorld((world) => {
    for (const args of [[], ["remove"], ["init", "--other"], ["init", "a", "b"]]) {
      const result = runDeckCommand(args, world.dependencies);
      assert.ok(result.kind === "error", args.join(" "));
      assert.equal(result.error.code, "usage", args.join(" "));
    }
    assert.equal(runDeckCommand(["init", "--help"], world.dependencies).kind, "help");
    assert.equal(existsSync(world.deck), false);
  });
});
