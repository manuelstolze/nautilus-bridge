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
  DECK_SKILLS,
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
const WHOLE_LINKS = ["guide", "templates"];
const EARLIER_LINKS = ["docs", "CONSTITUTION.md", "src"];
const START = "<!-- nautilus-bridge:session-rules:start -->";
const END = "<!-- nautilus-bridge:session-rules:end -->";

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

// A minimal Bridge folder with the deck's material and the skills named. The
// other skills are development skills, as in a checkout.
function fakeBridge(root: string, otherSkills: string[] = []): string {
  mkdirSync(join(root, "guide"), { recursive: true });
  mkdirSync(join(root, "templates"));
  writeFileSync(join(root, "RULES.md"), `Intro\n${START}\nBridge rules\n${END}\n\n## Your rules\n`);
  writeFileSync(join(root, "package.json"), JSON.stringify({ name: "nautilus-bridge" }));
  for (const skill of DECK_SKILLS) mkdirSync(join(root, skill.path), { recursive: true });
  for (const skill of otherSkills) mkdirSync(join(root, ".agents", "skills", skill), { recursive: true });
  return root;
}

function assertDeckLinks(
  deck: string,
  root: string,
  rules: string = readFileSync(join(root, "RULES.md"), "utf8"),
): void {
  for (const entry of WHOLE_LINKS) assert.equal(readlinkSync(join(deck, entry)), join(root, entry), entry);
  for (const entry of EARLIER_LINKS) assert.equal(deckFiles.kind(join(deck, entry)), "missing", entry);
  const topSkills = DECK_SKILLS.filter((skill) => skill.path.split("/").length === 3).map((skill) => skill.name);
  const engineering = DECK_SKILLS.filter((skill) => skill.path.split("/").length === 4).map((skill) => skill.name);
  assert.deepEqual(readdirSync(join(deck, ".agents/skills")).sort(), [...topSkills, "engineering"].sort());
  assert.equal(lstatSync(join(deck, ".agents/skills/engineering")).isDirectory(), true);
  assert.deepEqual(readdirSync(join(deck, ".agents/skills/engineering")).sort(), engineering.sort());
  assert.deepEqual(readdirSync(join(deck, ".claude/skills")).sort(), DECK_SKILLS.map((skill) => skill.name).sort());
  for (const skill of DECK_SKILLS) {
    assert.equal(readlinkSync(join(deck, skill.path)), join(root, skill.path), skill.name);
    assert.equal(readlinkSync(join(deck, ".claude/skills", skill.name)), join(root, skill.path), skill.name);
  }
  assert.equal(readFileSync(join(deck, "RULES.md"), "utf8"), rules);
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
      "RULES.md": "written",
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
    assert.match(readFileSync(skill, "utf8"), /\.\.\/\.\.\/\.\.\/guide\/delegate\.md/);
    for (const path of [
      resolve(dirname(skill), "../../../guide/delegate.md"),
      resolve(dirname(skill), "../../../templates/delegate-prompt.md"),
      join(world.deck, ".agents/skills/engineering/grilling/SKILL.md"),
      join(world.deck, ".claude/skills/bridge-specify/SKILL.md"),
    ]) {
      assert.equal(statSync(path).isFile(), true, path);
    }
  });
});

// Named here rather than read from DECK_SKILLS, so dropping a shortcut from
// the list fails this test.
const GRILL_SHORTCUT_LINKS = [
  ".agents/skills/engineering/grill-me",
  ".agents/skills/engineering/grill-with-docs",
  ".claude/skills/grill-me",
  ".claude/skills/grill-with-docs",
];

test("a new deck links the grill shortcuts to the Bridge root's engineering skills", () => {
  withWorld((world) => {
    init(world);
    for (const entry of GRILL_SHORTCUT_LINKS) {
      const name = entry.split("/").at(-1) ?? "";
      const target = join(REPOSITORY_ROOT, ".agents/skills/engineering", name);
      assert.equal(readlinkSync(join(world.deck, entry)), target, entry);
      assert.equal(statSync(join(world.deck, entry, "SKILL.md")).isFile(), true, entry);
    }
  });
});

test("init on a deck set up without the grill shortcuts adds their links and changes nothing else", () => {
  withWorld((world) => {
    init(world);
    for (const entry of GRILL_SHORTCUT_LINKS) unlinkSync(join(world.deck, entry));
    writeFileSync(join(world.deck, "notes.md"), "mine\n");
    const rules = `${readFileSync(join(world.deck, "RULES.md"), "utf8")}\n- Keep my rule.\n`;
    writeFileSync(join(world.deck, "RULES.md"), rules);
    const kept = ["AGENTS.md", ".claude/settings.json", "notes.md"];
    const before = kept.map((entry) => readFileSync(join(world.deck, entry), "utf8"));
    const report = init(world);
    const changed = report.links.filter(({ state }) => state !== "ok");
    assert.deepEqual(changed.map(({ path }) => path).sort(), [...GRILL_SHORTCUT_LINKS].sort());
    assert.equal(
      changed.every(({ state }) => state === "repaired"),
      true,
    );
    for (const entry of GRILL_SHORTCUT_LINKS)
      assert.match(deckText(report), new RegExp(`^link repaired: ${entry}$`, "m"));
    assert.equal(
      report.files.every(({ state }) => state === "unchanged"),
      true,
    );
    assertDeckLinks(world.deck, REPOSITORY_ROOT, rules);
    assert.deepEqual(
      kept.map((entry) => readFileSync(join(world.deck, entry), "utf8")),
      before,
    );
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

test("a Bridge skill link that is no longer on the deck is removed, and the owner's alias to a deck skill stays", () => {
  withWorld((world) => {
    init(world);
    const retired = join(world.deck, ".agents", "skills", "retired");
    symlinkSync(join(REPOSITORY_ROOT, ".agents", "skills", "retired"), retired);
    const development = join(world.deck, ".claude", "skills", "safe-writes");
    symlinkSync(join(REPOSITORY_ROOT, ".agents", "skills", "safe-writes"), development);
    const alias = join(world.deck, ".agents", "skills", "my-grilling");
    symlinkSync(join(REPOSITORY_ROOT, ".agents", "skills", "engineering", "grilling"), alias);
    const report = init(world);
    assert.equal(states(report.links)[".agents/skills/retired"], "removed");
    assert.equal(states(report.links)[".claude/skills/safe-writes"], "removed");
    assert.equal(deckFiles.kind(retired), "missing");
    assert.equal(deckFiles.kind(development), "missing");
    assert.equal(lstatSync(alias).isSymbolicLink(), true);
  });
});

// A deck as 0.2.5 set it up: whole links to docs, CONSTITUTION.md, and src, and a
// link for every top-level skill entry, development skills and engineering included.
function earlierDeck(world: World, root: string): void {
  const development = ["codebase-design", "safe-writes", "security-and-hardening"];
  for (const entry of ["docs", "src"]) mkdirSync(join(root, entry));
  writeFileSync(join(root, "CONSTITUTION.md"), "");
  for (const skill of ["update-constitution"])
    mkdirSync(join(root, ".agents/skills/engineering", skill), { recursive: true });
  for (const skill of development) mkdirSync(join(root, ".agents/skills", skill));
  mkdirSync(join(root, ".claude/skills"), { recursive: true });
  mkdirSync(join(world.deck, ".agents/skills"), { recursive: true });
  mkdirSync(join(world.deck, ".claude/skills"), { recursive: true });
  for (const entry of ["docs", "src", "CONSTITUTION.md"]) symlinkSync(join(root, entry), join(world.deck, entry));
  const top = [
    ...DECK_SKILLS.filter((skill) => skill.path.split("/").length === 3).map((skill) => skill.name),
    ...development,
  ];
  for (const name of top) {
    symlinkSync(join(root, ".agents/skills", name), join(world.deck, ".agents/skills", name));
    symlinkSync(join(root, ".claude/skills", name), join(world.deck, ".claude/skills", name));
  }
  symlinkSync(join(root, ".agents/skills/engineering"), join(world.deck, ".agents/skills/engineering"));
  for (const name of ["grilling", "domain-modeling", "update-constitution"]) {
    symlinkSync(join(root, ".agents/skills/engineering", name), join(world.deck, ".claude/skills", name));
  }
}

test("a deck from 0.2.5 loses its links to docs, src, the constitution, and development skills, whether the earlier folder exists or not", () => {
  for (const deleted of [false, true]) {
    withWorld((world) => {
      const earlier = fakeBridge(join(world.home, "earlier"));
      earlierDeck(world, earlier);
      writeFileSync(join(world.deck, "notes.md"), "mine\n");
      mkdirSync(join(world.deck, "mine"));
      const charts = join(world.home, "charts", ".agents", "skills", "charts");
      mkdirSync(charts, { recursive: true });
      writeFileSync(join(world.home, "charts", "package.json"), JSON.stringify({ name: "nautilus-charts" }));
      symlinkSync(charts, join(world.deck, ".agents/skills/charts"));
      symlinkSync(world.home, join(world.deck, "elsewhere"));
      if (deleted) rmSync(earlier, { recursive: true });
      const report = init(world);
      const found = states(report.links);
      for (const entry of ["docs", "src", "CONSTITUTION.md", ".agents/skills/engineering"]) {
        assert.equal(found[entry], "removed", `${entry}, deleted: ${deleted}`);
      }
      for (const entry of [
        ".agents/skills/safe-writes",
        ".claude/skills/codebase-design",
        ".claude/skills/update-constitution",
      ]) {
        assert.equal(found[entry], "removed", `${entry}, deleted: ${deleted}`);
      }
      assert.equal(found[".agents/skills/bridge-specify"], "repaired");
      assert.equal(found.guide, "repaired");
      assert.equal(readlinkSync(join(world.deck, ".agents/skills/charts")), charts);
      unlinkSync(join(world.deck, ".agents/skills/charts"));
      assertDeckLinks(world.deck, REPOSITORY_ROOT);
      assert.equal(readFileSync(join(world.deck, "notes.md"), "utf8"), "mine\n");
      assert.equal(lstatSync(join(world.deck, "mine")).isDirectory(), true);
      assert.equal(readlinkSync(join(world.deck, "elsewhere")), world.home);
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
    unlinkSync(join(world.deck, "guide"));
    unlinkSync(join(world.deck, "templates"));
    symlinkSync(world.home, join(world.deck, "templates"));
    unlinkSync(join(world.deck, ".agents/skills/bridge-tasks"));
    unlinkSync(join(world.deck, ".claude/skills/bridge-specify"));
    symlinkSync(
      join(REPOSITORY_ROOT, ".agents/skills/bridge-tasks"),
      join(world.deck, ".claude/skills/bridge-specify"),
    );
    writeFileSync(join(world.deck, "AGENTS.md"), "mine\n");
    unlinkSync(join(world.deck, "CLAUDE.md"));
    writeFileSync(join(world.deck, "CLAUDE.md"), "also mine\n");

    const report = init(world);
    const found = states(report.links);
    for (const path of ["guide", "templates", ".agents/skills/bridge-tasks", ".claude/skills/bridge-specify"]) {
      assert.equal(found[path], "repaired", path);
    }
    assertDeckLinks(world.deck, REPOSITORY_ROOT);
    assert.deepEqual(states(report.files), {
      "AGENTS.md": "kept",
      "CLAUDE.md": "kept",
      ".claude/settings.json": "unchanged",
      "RULES.md": "unchanged",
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
    mkdirSync(join(world.deck, "guide"), { recursive: true });
    writeFileSync(join(world.deck, "guide", "note.md"), "mine\n");
    mkdirSync(join(world.deck, ".agents", "skills", "bridge-specify"), { recursive: true });
    for (const args of [[], ["--force"]]) {
      assert.deepEqual(conflict(world, args), ["guide", ".agents/skills/bridge-specify"]);
      assert.deepEqual(readdirSync(world.deck).sort(), [".agents", "guide"]);
      assert.deepEqual(readdirSync(join(world.deck, "guide")), ["note.md"]);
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
    const before = readdirSync(join(root, ".agents", "skills")).sort();
    assert.deepEqual(conflict(world), [".agents"]);
    assert.deepEqual(readdirSync(join(root, ".agents", "skills")).sort(), before);
    assert.equal(lstatSync(join(root, ".agents", "skills", "bridge-specify")).isDirectory(), true);
  });
});

// The Bridge's RULES.md, with the owner's text before and after its block.
const BRIDGE_RULES = readFileSync(join(REPOSITORY_ROOT, "RULES.md"), "utf8");

test("RULES.md gets its Bridge block restored and keeps the owner's rules byte for byte", () => {
  withWorld((world) => {
    init(world);
    const mine = "My intro \u00e4\n\n";
    const owner = "\n- Never touch ~/private.\r\n- Tabs\there  \n";
    const edited = mine + BRIDGE_RULES.replace("Only the change owner approves", "Anyone approves") + owner;
    writeFileSync(join(world.deck, "RULES.md"), edited);
    const report = init(world);
    assert.equal(states(report.files)["RULES.md"], "replaced");
    assert.equal(readFileSync(join(world.deck, "RULES.md"), "utf8"), mine + BRIDGE_RULES + owner);
    assert.equal(states(init(world).files)["RULES.md"], "unchanged");
  });
});

test("init brings the domain documents rule into the Bridge block of an existing deck and keeps the owner's rules", () => {
  withWorld((world) => {
    init(world);
    const owner = "\n- Never touch ~/private.\n";
    const earlier = BRIDGE_RULES.replace(/### IV\. Domain documents[\s\S]*?(?=<!-- nautilus-bridge)/, "");
    assert.notEqual(earlier, BRIDGE_RULES);
    writeFileSync(join(world.deck, "RULES.md"), earlier + owner);
    const report = init(world);
    assert.equal(states(report.files)["RULES.md"], "replaced");
    const rules = readFileSync(join(world.deck, "RULES.md"), "utf8");
    const block = rules.slice(rules.indexOf(START), rules.indexOf(END));
    assert.match(block, /^### IV\. Domain documents go into the target repository$/m);
    assert.match(block, /never into the deck\./);
    assert.equal(rules.slice(rules.indexOf(END)), BRIDGE_RULES.slice(BRIDGE_RULES.indexOf(END)) + owner);
  });
});

test("RULES.md without the markers is a conflict that changes nothing, and --force writes the Bridge's", () => {
  withWorld((world) => {
    mkdirSync(world.deck);
    writeFileSync(join(world.deck, "RULES.md"), "mine\n");
    assert.deepEqual(conflict(world), ["RULES.md"]);
    assert.deepEqual(readdirSync(world.deck), ["RULES.md"]);
    assert.equal(readFileSync(join(world.deck, "RULES.md"), "utf8"), "mine\n");
    assert.equal(existsSync(settingsPath({}, world.home)), false);
    const forced = init(world, ["--force"]);
    assert.equal(states(forced.files)["RULES.md"], "replaced");
    assert.equal(readFileSync(join(world.deck, "RULES.md"), "utf8"), BRIDGE_RULES);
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
