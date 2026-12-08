import { realpathSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { booleanOption, parseCommandArguments } from "./arguments.ts";
import { bridgeCommand } from "./commands.ts";
import { deckFiles, type DeckFiles } from "./deck-files.ts";
import { bridgeError, type BridgeError } from "./errors.ts";
import { writeDeck } from "./settings.ts";
import type { Environment } from "./types.ts";

// The deck is the folder where Nautilus agent sessions start (ADR 0043). It
// mirrors the Bridge's layout through links, so every relative path in the
// workflow skills resolves from it.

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

const WHOLE_LINKS = ["docs", "CONSTITUTION.md", "src"];
const SKILL_FOLDERS = [join(".agents", "skills"), join(".claude", "skills")];
// Folders the deck owns. A link in their place could lead writes into the
// Bridge or another folder.
const DECK_FOLDERS = [".agents", ".claude", ...SKILL_FOLDERS];
const BRIDGE_PACKAGE = "nautilus-bridge";

const AGENTS_FILE = { path: "AGENTS.md", template: templatePath("deck-agents.md") };
const SETTINGS_FILE = { path: join(".claude", "settings.json"), template: templatePath("deck-claude-settings.json") };
const CLAUDE_LINK = { path: "CLAUDE.md", target: AGENTS_FILE.path };

export function deckUsage(): string {
  return [
    "Usage: bridge deck init [path] [--force] [--json]",
    "",
    `Sets up a deck, the folder where Nautilus agent sessions start, at the path or ~/${DEFAULT_DECK_NAME},`,
    "and saves it in the Bridge settings. Running it again adds and repairs links.",
    "",
    "Options:",
    "  --force     Replace AGENTS.md, CLAUDE.md, and .claude/settings.json that differ from the templates.",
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
    const missing = [...WHOLE_LINKS, ...SKILL_FOLDERS].filter((entry) => !files.exists(join(root, entry)));
    if (missing.length > 0) {
      const message = `${root} is not a Bridge folder: it has no ${missing.join(", ")}. Nothing was changed.`;
      return { ok: false, error: bridgeError("external", message, { bridge_root: root }) };
    }
    const conflicts = deckConflicts(path, root, files);
    if (conflicts.length > 0) {
      const message =
        `The deck ${path} has entries that init does not replace: ${conflicts.join(", ")}. ` +
        "Move them away and run bridge deck init again. Nothing was changed.";
      return { ok: false, error: bridgeError("deck-conflict", message, { path, entries: conflicts }) };
    }
    return setUpDeck(path, force, root, realFolder, { ...dependencies, files });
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

// The entries that init would have to replace and never does: something other
// than a folder where a deck folder belongs, a real file or folder where a
// link belongs, and a folder where a file belongs.
function deckConflicts(path: string, root: string, files: DeckFiles): string[] {
  if (files.exists(path) && !files.isFolder(path)) return [path];
  if (files.kind(path) === "link" && !files.exists(path)) return [path];
  const isReal = (entry: string) => ["file", "folder"].includes(files.kind(join(path, entry)));
  const badFolders = DECK_FOLDERS.filter((folder) => !["missing", "folder"].includes(files.kind(join(path, folder))));
  const wholeLinks = WHOLE_LINKS.filter(isReal);
  const skillLinks = SKILL_FOLDERS.filter((folder) => !badFolders.some((bad) => isWithin(folder, bad))).flatMap(
    (folder) =>
      skillEntries(root, folder, files)
        .map((name) => join(folder, name))
        .filter(isReal),
  );
  const fileFolders = [AGENTS_FILE, CLAUDE_LINK, SETTINGS_FILE]
    .map((file) => file.path)
    .filter((file) => !badFolders.some((bad) => isWithin(file, bad)) && files.kind(join(path, file)) === "folder");
  return [...badFolders, ...wholeLinks, ...skillLinks, ...fileFolders];
}

function setUpDeck(
  path: string,
  force: boolean,
  root: string,
  realFolder: string,
  dependencies: DeckDependencies & { files: DeckFiles },
): DeckReport | { ok: false; error: BridgeError } {
  const { files, environment } = dependencies;
  const home = dependencies.home ?? homedir();
  // Read before any link changes: they tell a first setup from a repair and
  // name an earlier root that is gone.
  const earlier = WHOLE_LINKS.filter((entry) => files.kind(join(path, entry)) === "link");
  const missingState: LinkState = earlier.length > 0 ? "repaired" : "created";
  const goneRoots = earlier
    .map((entry) => dirname(resolve(path, files.readLink(join(path, entry)))))
    .filter((folder) => !files.exists(folder));
  const isBridgeRoot = (folder: string) =>
    folder === root || folder === realFolder || goneRoots.includes(folder) || hasBridgePackage(folder, files);

  files.makeFolder(path);
  for (const folder of SKILL_FOLDERS) files.makeFolder(join(path, folder));

  // Skill links come first, so a failed run keeps the whole links that name
  // the earlier root.
  const warnings: string[] = [];
  const skillLinks: DeckReport["links"] = [];
  for (const folder of SKILL_FOLDERS) {
    const names = skillEntries(root, folder, files);
    for (const name of names) {
      const entry = join(folder, name);
      const link = join(path, entry);
      const target = join(root, folder, name);
      const state = linkState(link, target, missingState, files);
      if (state === "repaired" && files.kind(link) === "link" && !bridgeSkillTarget(link, isBridgeRoot, files)) {
        warnings.push(`${entry} does not point into a Bridge folder, so it was left as it is.`);
        continue;
      }
      if (state !== "ok") files.link(target, link);
      skillLinks.push({ path: entry, state });
    }
    for (const name of files.list(join(path, folder))) {
      const entry = join(folder, name);
      const link = join(path, entry);
      if (names.includes(name) || files.kind(link) !== "link") continue;
      const bridgeEntry = bridgeSkillTarget(link, isBridgeRoot, files);
      if (bridgeEntry === undefined || files.exists(join(root, bridgeEntry))) continue;
      files.remove(link);
      skillLinks.push({ path: entry, state: "removed" });
    }
  }

  const wholeLinks = WHOLE_LINKS.map((entry) => {
    const link = join(path, entry);
    const target = join(root, entry);
    const state = linkState(link, target, missingState, files);
    if (state !== "ok") files.link(target, link);
    return { path: entry, state };
  });

  const written = [
    writeTemplate(path, AGENTS_FILE, force, files),
    writeClaudeLink(path, force, files),
    writeTemplate(path, SETTINGS_FILE, force, files),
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
    links: [...wholeLinks, ...skillLinks],
    files: written,
    trust: trusted.result,
    warnings: [...saved.warnings, ...warnings],
  };
}

// The Bridge's top-level skill entries, without hidden files.
function skillEntries(root: string, folder: string, files: DeckFiles): string[] {
  return files.list(join(root, folder)).filter((name) => !name.startsWith("."));
}

function linkState(link: string, target: string, missingState: LinkState, files: DeckFiles): LinkState {
  if (files.kind(link) === "missing") return missingState;
  return files.readLink(link) === target ? "ok" : "repaired";
}

// For a link into the skill folders of a Bridge root, the path from that root,
// such as .agents/skills/grilling. Undefined for every other link.
function bridgeSkillTarget(
  link: string,
  isBridgeRoot: (folder: string) => boolean,
  files: DeckFiles,
): string | undefined {
  const target = resolve(dirname(link), files.readLink(link));
  for (const folder of SKILL_FOLDERS) {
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

function isWithin(entry: string, folder: string): boolean {
  return entry === folder || entry.startsWith(`${folder}${sep}`);
}

function templatePath(name: string): string {
  return fileURLToPath(new URL(`../../templates/${name}`, import.meta.url));
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
