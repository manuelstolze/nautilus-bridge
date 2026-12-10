import { realpathSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, resolve, sep } from "node:path";
import { booleanOption, parseCommandArguments } from "./arguments.ts";
import { bridgeCommand } from "./commands.ts";
import { deckFiles, type DeckFiles } from "./deck-files.ts";
import { bridgeError, type BridgeError } from "./errors.ts";
import { writeDeck } from "./settings.ts";
import { templatePath } from "./templates.ts";
import type { Environment } from "./types.ts";

// The deck is the folder where Nautilus agent sessions start (ADR 0043). It
// links only consumer material of the Bridge: the guide, the templates, and
// the workflow skills, at the paths the skills name, and holds a copy of the
// session rules (ADR 0046).

export type LinkState = "created" | "repaired" | "ok" | "removed";
export type FileState = "written" | "kept" | "replaced" | "unchanged";

export type DeckReport = {
  ok: true;
  path: string;
  bridge_root: string;
  // Paths are relative to the deck.
  links: Array<{ path: string; state: LinkState }>;
  files: Array<{ path: string; state: FileState }>;
  trust: "written" | "already";
  warnings: string[];
};

// Records Claude's trust for a folder. The helm station implements it.
export type FolderTrust = (folder: string) => { result: "written" | "already" } | { result: "failed"; reason: string };

export type DeckDependencies = {
  environment: Environment;
  home?: string;
  // The running Bridge's entry file.
  entryPath: string;
  trust: FolderTrust;
  files?: DeckFiles;
};

export type DeckCommandResult =
  | { kind: "help" }
  | { kind: "report"; json: boolean; report: DeckReport }
  | { kind: "error"; json: boolean; error: BridgeError };

export const DEFAULT_DECK_NAME = "nautilus";
export const BRIDGE_ROOT_VARIABLE = "NAUTILUS_BRIDGE_ROOT";

export const SESSION_RULES_START = "<!-- nautilus-bridge:session-rules:start -->";
export const SESSION_RULES_END = "<!-- nautilus-bridge:session-rules:end -->";

// The skills on the deck, with their paths in the Bridge root. The package
// check compares the package with this list.
export const DECK_SKILLS = [
  { name: "bridge-charts", path: ".agents/skills/bridge-charts" },
  { name: "bridge-charts-onboard", path: ".agents/skills/bridge-charts-onboard" },
  { name: "bridge-delegate", path: ".agents/skills/bridge-delegate" },
  { name: "bridge-specify", path: ".agents/skills/bridge-specify" },
  { name: "bridge-tasks", path: ".agents/skills/bridge-tasks" },
  { name: "domain-modeling", path: ".agents/skills/engineering/domain-modeling" },
  { name: "grill-me", path: ".agents/skills/engineering/grill-me" },
  { name: "grill-with-docs", path: ".agents/skills/engineering/grill-with-docs" },
  { name: "grilling", path: ".agents/skills/engineering/grilling" },
] as const;

// What the deck links from the Bridge root, besides the skills.
export const DECK_LINKS = ["guide", "templates"];
export const RULES_FILE = "RULES.md";
// Links that earlier versions made and that the deck no longer has.
const EARLIER_LINKS = ["docs", "CONSTITUTION.md", "src"];

const SKILLS_FOLDER = join(".agents", "skills");
const CLAUDE_SKILLS_FOLDER = join(".claude", "skills");
// A real folder, because bridge-specify names its skills at this path, while
// the Bridge root's folder holds development skills too.
const ENGINEERING_FOLDER = join(SKILLS_FOLDER, "engineering");
// The folders that hold skill links, and the skills each holds.
const SKILL_FOLDERS = [SKILLS_FOLDER, ENGINEERING_FOLDER, CLAUDE_SKILLS_FOLDER];
// Folders the deck owns. A link in their place could lead writes into the
// Bridge or another folder.
const DECK_FOLDERS = [".agents", ".claude", ...SKILL_FOLDERS];
const DECK_SKILL_ENTRIES = DECK_SKILLS.flatMap((skill) => [
  { entry: skill.path, folder: dirname(skill.path), name: skill.name, target: skill.path },
  { entry: join(CLAUDE_SKILLS_FOLDER, skill.name), folder: CLAUDE_SKILLS_FOLDER, name: skill.name, target: skill.path },
]);
const BRIDGE_PACKAGE = "nautilus-bridge";

const AGENTS_FILE = { path: "AGENTS.md", template: templatePath("deck-agents.md") };
const SETTINGS_FILE = { path: join(".claude", "settings.json"), template: templatePath("deck-claude-settings.json") };
const CLAUDE_LINK = { path: "CLAUDE.md", target: AGENTS_FILE.path };

export function deckUsage(): string {
  return [
    "Usage: bridge deck init [path] [--force] [--json]",
    "",
    `Sets up a deck, the folder where Nautilus agent sessions start, at the path or ~/${DEFAULT_DECK_NAME},`,
    "and saves it in the Bridge settings. It links guide/, templates/, and the workflow skills, and keeps",
    "RULES.md current. Running it again adds and repairs links, replaces only the Bridge block of RULES.md,",
    "and removes links to Bridge folders that the deck no longer has.",
    "",
    "Options:",
    "  --force     Replace AGENTS.md, CLAUDE.md, .claude/settings.json, and RULES.md that differ from the Bridge's.",
    "  --json      Print the result as JSON.",
    "  -h, --help  Show this help.",
  ].join("\n");
}

export function runDeckCommand(args: string[], dependencies: DeckDependencies): DeckCommandResult {
  const json = args.includes("--json");
  const [subcommand, ...rest] = args;
  if (subcommand === "--help" || subcommand === "-h") return { kind: "help" };
  if (subcommand !== "init") {
    const message = subcommand === undefined ? "missing deck command: init" : `unknown deck command: ${subcommand}`;
    return { kind: "error", json, error: bridgeError("usage", message) };
  }
  const parsed = parseCommandArguments(bridgeCommand("deck init"), rest);
  if (parsed.ok && parsed.help) return { kind: "help" };
  if (!parsed.ok) return { kind: "error", json, error: bridgeError("usage", parsed.message) };
  const home = dependencies.home ?? homedir();
  const path = resolve(parsed.positionals[0] ?? join(home, DEFAULT_DECK_NAME));
  const result = initDeck(path, booleanOption(parsed.options, "force"), dependencies);
  if (!result.ok) return { kind: "error", json, error: result.error };
  return { kind: "report", json: booleanOption(parsed.options, "json"), report: result };
}

// Sets up or repairs the deck. Every conflict is found before anything
// changes. Each step leaves a state that the next run completes, so a failed
// run needs no undo.
export function initDeck(
  path: string,
  force: boolean,
  dependencies: DeckDependencies,
): DeckReport | { ok: false; error: BridgeError } {
  const files = dependencies.files ?? deckFiles;
  try {
    const realFolder = bridgeCheckout(dependencies.entryPath);
    const root = bridgeRoot(dependencies.environment, realFolder, files);
    const needed = [...DECK_LINKS, RULES_FILE, ...DECK_SKILLS.map((skill) => skill.path)];
    const missing = needed.filter((entry) => !files.exists(join(root, entry)));
    if (missing.length > 0) {
      const message = `${root} is not a Bridge folder: it has no ${missing.join(", ")}. Nothing was changed.`;
      return { ok: false, error: bridgeError("external", message, { bridge_root: root }) };
    }
    const bridge = bridgeFolders(path, root, realFolder, files);
    const conflicts = deckConflicts(path, force, bridge, files);
    if (conflicts.length > 0) {
      const message =
        `The deck ${path} has entries that init does not replace: ${conflicts.join(", ")}. ` +
        "Move them away and run bridge deck init again. Nothing was changed.";
      return { ok: false, error: bridgeError("deck-conflict", message, { path, entries: conflicts }) };
    }
    return setUpDeck(path, force, root, bridge, { ...dependencies, files });
  } catch (error) {
    const message = `Could not set up the deck ${path}: ${errorText(error)}. Run bridge deck init again.`;
    return { ok: false, error: bridgeError("external", message, { path }) };
  }
}

// The Bridge checkout that holds the entry file, through any symlink to it,
// such as ~/.local/bin/bridge.
export function bridgeCheckout(entryPath: string): string {
  return dirname(dirname(realpathSync(entryPath)));
}

export function deckText(report: DeckReport): string {
  const changed =
    report.trust === "written" ||
    report.links.some(({ state }) => state !== "ok") ||
    report.files.some(({ state }) => state === "written" || state === "replaced");
  const lines = [
    changed ? `Set up the deck ${report.path}.` : `The deck ${report.path} is already set up; nothing changed.`,
    `bridge root: ${report.bridge_root}`,
  ];
  for (const link of report.links) if (link.state !== "ok") lines.push(`link ${link.state}: ${link.path}`);
  for (const file of report.files) if (file.state !== "unchanged") lines.push(`file ${file.state}: ${file.path}`);
  if (report.files.some(({ state }) => state === "kept")) {
    lines.push("Kept files differ from the templates; bridge deck init --force replaces them.");
  }
  lines.push(`Claude trust: ${report.trust === "written" ? "recorded" : "already recorded"}`);
  for (const warning of report.warnings) lines.push(`warning: ${warning}`);
  return `${lines.join("\n")}\n`;
}

// NAUTILUS_BRIDGE_ROOT lets a package pass a folder that survives upgrades.
// It is used as written, without resolving links.
function bridgeRoot(environment: Environment, realFolder: string, files: DeckFiles): string {
  const named = environment[BRIDGE_ROOT_VARIABLE];
  return named && isAbsolute(named) && files.isFolder(named) ? resolve(named) : realFolder;
}

type BridgeFolders = {
  // Whether a folder is a Bridge folder: the root in use, the checkout, a root
  // that an earlier link names and that is gone, or a Bridge package.
  isBridgeRoot: (folder: string) => boolean;
  // The state of a link that is missing: created on a first setup, else repaired.
  missingState: LinkState;
};

function bridgeFolders(path: string, root: string, realFolder: string, files: DeckFiles): BridgeFolders {
  // Read before any link changes: they tell a first setup from a repair and
  // name an earlier root that is gone.
  const earlier = [...DECK_LINKS, ...EARLIER_LINKS].filter((entry) => files.kind(join(path, entry)) === "link");
  const goneRoots = earlier
    .map((entry) => dirname(resolve(path, files.readLink(join(path, entry)))))
    .filter((folder) => !files.exists(folder));
  return {
    isBridgeRoot: (folder) =>
      folder === root || folder === realFolder || goneRoots.includes(folder) || hasBridgePackage(folder, files),
    missingState: earlier.length > 0 ? "repaired" : "created",
  };
}

// The entries that init would have to replace and never does: something other
// than a folder where a deck folder belongs, a real file or folder where a
// link belongs, a folder where a file belongs, and a RULES.md without the
// Bridge block's markers.
function deckConflicts(path: string, force: boolean, bridge: BridgeFolders, files: DeckFiles): string[] {
  if (files.exists(path) && !files.isFolder(path)) return [path];
  if (files.kind(path) === "link" && !files.exists(path)) return [path];
  const isReal = (entry: string) => ["file", "folder"].includes(files.kind(join(path, entry)));
  // An earlier version linked the engineering folder; the deck replaces that link.
  const isEarlierLink = (folder: string) =>
    folder === ENGINEERING_FOLDER &&
    files.kind(join(path, folder)) === "link" &&
    bridgeSkillTarget(join(path, folder), bridge.isBridgeRoot, files) !== undefined;
  const badFolders = DECK_FOLDERS.filter(
    (folder) => !["missing", "folder"].includes(files.kind(join(path, folder))) && !isEarlierLink(folder),
  );
  const replaced = DECK_FOLDERS.filter(isEarlierLink);
  const links = [...DECK_LINKS, ...DECK_SKILL_ENTRIES.map(({ entry }) => entry)]
    .filter((entry) => ![...badFolders, ...replaced].some((folder) => isWithin(entry, folder)))
    .filter(isReal);
  const fileFolders = [AGENTS_FILE, CLAUDE_LINK, SETTINGS_FILE, { path: RULES_FILE }]
    .map((file) => file.path)
    .filter((file) => !badFolders.some((bad) => isWithin(file, bad)) && files.kind(join(path, file)) === "folder");
  const rules = rulesConflict(path, force, files) ? [RULES_FILE] : [];
  return [...badFolders, ...links, ...fileFolders, ...rules];
}

// Whether RULES.md in the deck exists, is not the Bridge's, and has no Bridge
// block to replace, so that only --force may write it.
function rulesConflict(path: string, force: boolean, files: DeckFiles): boolean {
  const destination = join(path, RULES_FILE);
  if (force || files.kind(destination) === "missing" || files.kind(destination) === "folder") return false;
  const current = files.read(destination);
  return current !== undefined && sessionRulesBlock(current) === undefined;
}

function setUpDeck(
  path: string,
  force: boolean,
  root: string,
  bridge: BridgeFolders,
  dependencies: DeckDependencies & { files: DeckFiles },
): DeckReport | { ok: false; error: BridgeError } {
  const { files, environment } = dependencies;
  const { isBridgeRoot, missingState } = bridge;
  const home = dependencies.home ?? homedir();

  // The links to the earlier root go last, so a failed run keeps them and a
  // new run still finds that root.
  const warnings: string[] = [];
  const skillLinks = setUpSkills(path, root, bridge, warnings, files);

  files.makeFolder(path);
  const wholeLinks = DECK_LINKS.map((entry) => {
    const link = join(path, entry);
    const target = join(root, entry);
    const state = linkState(link, target, missingState, files);
    if (state !== "ok") files.link(target, link);
    return { path: entry, state };
  });
  const removed = removeEarlierLinks(path, isBridgeRoot, files);

  const written = [
    writeTemplate(path, AGENTS_FILE, force, files),
    writeClaudeLink(path, force, files),
    writeTemplate(path, SETTINGS_FILE, force, files),
    writeRules(path, root, force, files),
  ];

  const saved = writeDeck(path, environment, home);
  const trusted = dependencies.trust(path);
  if (trusted.result === "failed") {
    const message =
      `The deck ${path} is set up, but Claude's trust could not be recorded: ${trusted.reason}. ` +
      "Run bridge deck init again.";
    return { ok: false, error: bridgeError("external", message, { path }) };
  }
  return {
    ok: true,
    path,
    bridge_root: root,
    links: [...wholeLinks, ...skillLinks, ...removed],
    files: written,
    trust: trusted.result,
    warnings: [...saved.warnings, ...warnings],
  };
}

// Links the deck's skills and removes the links to Bridge skills that are no
// longer on the deck. Links to anything else stay.
function setUpSkills(
  path: string,
  root: string,
  { isBridgeRoot, missingState }: BridgeFolders,
  warnings: string[],
  files: DeckFiles,
): DeckReport["links"] {
  const links: DeckReport["links"] = [];
  // The earlier engineering link goes before its folder is made.
  const engineering = join(path, ENGINEERING_FOLDER);
  if (files.kind(engineering) === "link" && bridgeSkillTarget(engineering, isBridgeRoot, files) !== undefined) {
    files.remove(engineering);
    links.push({ path: ENGINEERING_FOLDER, state: "removed" });
  }
  for (const folder of SKILL_FOLDERS) files.makeFolder(join(path, folder));
  for (const folder of SKILL_FOLDERS) {
    const wanted = DECK_SKILL_ENTRIES.filter((skill) => skill.folder === folder);
    for (const { entry, target: skillPath } of wanted) {
      const link = join(path, entry);
      const target = join(root, skillPath);
      const state = linkState(link, target, missingState, files);
      if (state === "repaired" && files.kind(link) === "link" && !bridgeSkillTarget(link, isBridgeRoot, files)) {
        warnings.push(`${entry} does not point into a Bridge folder, so it was left as it is.`);
        continue;
      }
      if (state !== "ok") files.link(target, link);
      links.push({ path: entry, state });
    }
    for (const name of files.list(join(path, folder))) {
      const entry = join(folder, name);
      const link = join(path, entry);
      if (wanted.some((skill) => skill.entry === entry) || files.kind(link) !== "link") continue;
      const bridgeEntry = bridgeSkillTarget(link, isBridgeRoot, files);
      // The owner's own name for a skill that is on the deck stays.
      if (bridgeEntry === undefined || DECK_SKILLS.some((skill) => skill.path === bridgeEntry)) continue;
      files.remove(link);
      links.push({ path: entry, state: "removed" });
    }
  }
  return links;
}

function linkState(link: string, target: string, missingState: LinkState, files: DeckFiles): LinkState {
  if (files.kind(link) === "missing") return missingState;
  return files.readLink(link) === target ? "ok" : "repaired";
}

// Removes the links in the deck's root that point into a Bridge folder and are
// no longer part of the deck, such as docs, src, and CONSTITUTION.md.
function removeEarlierLinks(
  path: string,
  isBridgeRoot: (folder: string) => boolean,
  files: DeckFiles,
): DeckReport["links"] {
  const kept = [...DECK_LINKS, AGENTS_FILE.path, CLAUDE_LINK.path, RULES_FILE];
  const removed: DeckReport["links"] = [];
  for (const name of files.list(path)) {
    const link = join(path, name);
    if (kept.includes(name) || DECK_FOLDERS.includes(name) || files.kind(link) !== "link") continue;
    if (!isBridgeRoot(dirname(resolve(path, files.readLink(link))))) continue;
    files.remove(link);
    removed.push({ path: name, state: "removed" });
  }
  return removed;
}

// For a link into the skill folders of a Bridge root, the path from that root,
// such as .agents/skills/grilling. Undefined for every other link.
function bridgeSkillTarget(
  link: string,
  isBridgeRoot: (folder: string) => boolean,
  files: DeckFiles,
): string | undefined {
  const target = resolve(dirname(link), files.readLink(link));
  for (const folder of [SKILLS_FOLDER, CLAUDE_SKILLS_FOLDER]) {
    const at = target.lastIndexOf(`${sep}${folder}${sep}`);
    if (at > 0 && isBridgeRoot(target.slice(0, at))) return target.slice(at + 1);
  }
  return undefined;
}

function hasBridgePackage(folder: string, files: DeckFiles): boolean {
  const content = files.read(join(folder, "package.json"));
  if (content === undefined) return false;
  try {
    return (JSON.parse(content) as { name?: unknown } | null)?.name === BRIDGE_PACKAGE;
  } catch {
    return false;
  }
}

function writeTemplate(
  path: string,
  file: { path: string; template: string },
  force: boolean,
  files: DeckFiles,
): { path: string; state: FileState } {
  const destination = join(path, file.path);
  const content = files.read(file.template);
  if (content === undefined) throw new Error(`the Bridge's template ${file.template} is missing`);
  const missing = files.kind(destination) === "missing";
  if (!missing && files.read(destination) === content) return { path: file.path, state: "unchanged" };
  if (!missing && !force) return { path: file.path, state: "kept" };
  files.write(destination, content);
  return { path: file.path, state: missing ? "written" : "replaced" };
}

function writeClaudeLink(path: string, force: boolean, files: DeckFiles): { path: string; state: FileState } {
  const destination = join(path, CLAUDE_LINK.path);
  const kind = files.kind(destination);
  if (kind === "link" && files.readLink(destination) === CLAUDE_LINK.target) {
    return { path: CLAUDE_LINK.path, state: "unchanged" };
  }
  if (kind !== "missing" && !force) return { path: CLAUDE_LINK.path, state: "kept" };
  files.link(CLAUDE_LINK.target, destination);
  return { path: CLAUDE_LINK.path, state: kind === "missing" ? "written" : "replaced" };
}

// Copies the Bridge's RULES.md to a new deck. On an existing one it replaces
// only the Bridge block and keeps everything outside it; --force writes the
// whole file.
function writeRules(path: string, root: string, force: boolean, files: DeckFiles): { path: string; state: FileState } {
  const destination = join(path, RULES_FILE);
  const bridge = files.read(join(root, RULES_FILE)) ?? "";
  const bridgeSpan = sessionRulesBlock(bridge);
  if (bridgeSpan === undefined) throw new Error("the Bridge's RULES.md has no session rules block");
  const kind = files.kind(destination);
  const current = kind === "missing" ? undefined : files.read(destination);
  const span = current === undefined ? undefined : sessionRulesBlock(current);
  const next =
    current === undefined || span === undefined || force
      ? bridge
      : current.slice(0, span.start) + bridge.slice(bridgeSpan.start, bridgeSpan.end) + current.slice(span.end);
  if (next === current) return { path: RULES_FILE, state: "unchanged" };
  files.write(destination, next);
  return { path: RULES_FILE, state: kind === "missing" ? "written" : "replaced" };
}

// The span from the start marker through the end marker, or undefined when
// either marker is missing or the end comes first.
function sessionRulesBlock(content: string): { start: number; end: number } | undefined {
  const start = content.indexOf(SESSION_RULES_START);
  const end = content.indexOf(SESSION_RULES_END);
  if (start < 0 || end < start) return undefined;
  return { start, end: end + SESSION_RULES_END.length };
}

function isWithin(entry: string, folder: string): boolean {
  return entry === folder || entry.startsWith(`${folder}${sep}`);
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
