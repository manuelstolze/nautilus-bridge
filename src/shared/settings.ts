import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, isAbsolute, join } from "node:path";
import { booleanOption, parseCommandArguments, stringOption } from "./arguments.ts";
import { bridgeCommand } from "./commands.ts";
import { bridgeError, type BridgeError } from "./errors.ts";
import { isMissingFile } from "./files.ts";
import type { Environment } from "./types.ts";

// The Bridge's per-machine settings. A missing file or key means off, or that
// no deck is set.
export type BridgeSettings = { trustRepository: boolean; deck?: string };
export type SettingsRead = { path: string; settings: BridgeSettings; warnings: string[] };

export type SettingsReport = {
  ok: true;
  path: string;
  trust_repository: boolean;
  deck: string | null;
  changed: boolean;
  warnings: string[];
};

export type SettingsCommandResult =
  | { kind: "help" }
  | { kind: "report"; json: boolean; report: SettingsReport }
  | { kind: "error"; json: boolean; error: BridgeError };

const SETTINGS_VERSION = 1;

export function settingsPath(environment: Environment = process.env, home = homedir()): string {
  const configHome = environment.XDG_CONFIG_HOME || join(home, ".config");
  return join(configHome, "nautilus-bridge", "settings.json");
}

// Reads the settings. An unreadable or invalid file means every setting is
// off, with a warning that names the file.
export function readSettings(environment: Environment = process.env, home = homedir()): SettingsRead {
  const path = settingsPath(environment, home);
  const off: BridgeSettings = { trustRepository: false };
  let content: string;
  try {
    content = readFileSync(path, "utf8");
  } catch (error) {
    if (isMissingFile(error)) return { path, settings: off, warnings: [] };
    return { path, settings: off, warnings: [`Cannot read Bridge settings ${path}: ${errorText(error)}; using off.`] };
  }
  const parsed = parseSettings(content);
  if (!parsed.ok) {
    return { path, settings: off, warnings: [`Bridge settings ${path} are invalid: ${parsed.reason}; using off.`] };
  }
  return { path, settings: parsed.settings, warnings: [] };
}

// Sets `trustRepository`, creating the file when it is missing. Other keys of
// a valid file stay; an invalid file is replaced, with a warning.
export function writeTrustRepository(
  value: boolean,
  environment: Environment = process.env,
  home = homedir(),
): { changed: boolean; warnings: string[] } {
  return writeSetting("trustRepository", value, environment, home);
}

// Saves the deck's absolute path, like writeTrustRepository.
export function writeDeck(
  path: string,
  environment: Environment = process.env,
  home = homedir(),
): { changed: boolean; warnings: string[] } {
  return writeSetting("deck", path, environment, home);
}

export function settingsUsage(): string {
  return [
    "Usage: bridge settings [--trust-repository <on|off>] [--json]",
    "",
    "Shows this machine's Bridge settings, or changes one.",
    "  --trust-repository <on|off>  Record Claude's repository trust before Claude starts.",
    "  --json                       Print the result as JSON.",
  ].join("\n");
}

export function runSettingsCommand(
  args: string[],
  environment: Environment = process.env,
  home = homedir(),
): SettingsCommandResult {
  const parsed = parseCommandArguments(bridgeCommand("settings"), args);
  const json = args.includes("--json");
  if (parsed.ok && parsed.help) return { kind: "help" };
  if (!parsed.ok) return { kind: "error", json, error: bridgeError("usage", parsed.message) };
  const trust = stringOption(parsed.options, "trust-repository");
  const path = settingsPath(environment, home);
  let changed = false;
  let warnings: string[] = [];
  if (trust !== undefined) {
    try {
      ({ changed, warnings } = writeTrustRepository(trust === "on", environment, home));
    } catch (error) {
      return {
        kind: "error",
        json,
        error: bridgeError("external", `Cannot write Bridge settings ${path}: ${errorText(error)}`, { path }),
      };
    }
  }
  const current = readSettings(environment, home);
  return {
    kind: "report",
    json: booleanOption(parsed.options, "json"),
    report: {
      ok: true,
      path,
      trust_repository: current.settings.trustRepository,
      deck: current.settings.deck ?? null,
      changed,
      warnings: [...warnings, ...current.warnings],
    },
  };
}

export function settingsText(report: SettingsReport): string {
  const lines = [
    `settings: ${report.path}`,
    `trust repository: ${report.trust_repository ? "on" : "off"}`,
    `deck: ${report.deck ?? "not set"}`,
  ];
  if (report.changed) lines.unshift(`Turned trust repository ${report.trust_repository ? "on" : "off"}.`);
  for (const warning of report.warnings) lines.push(`warning: ${warning}`);
  return `${lines.join("\n")}\n`;
}

function parseSettings(content: string): { ok: true; settings: BridgeSettings } | { ok: false; reason: string } {
  let value: unknown;
  try {
    value = JSON.parse(content);
  } catch (error) {
    return { ok: false, reason: `invalid JSON (${errorText(error)})` };
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return { ok: false, reason: "expected a JSON object" };
  }
  const settings = value as Record<string, unknown>;
  if (settings.version !== SETTINGS_VERSION) return { ok: false, reason: `expected "version": ${SETTINGS_VERSION}` };
  const trust = settings.trustRepository;
  if (trust !== undefined && typeof trust !== "boolean") {
    return { ok: false, reason: 'expected "trustRepository" to be true or false' };
  }
  const deck = settings.deck;
  if (deck !== undefined && (typeof deck !== "string" || !isAbsolute(deck))) {
    return { ok: false, reason: 'expected "deck" to be an absolute path' };
  }
  return { ok: true, settings: { trustRepository: trust === true, ...(deck !== undefined ? { deck } : {}) } };
}

// Sets one key. Nothing is written when a valid file already holds the value.
function writeSetting<Key extends keyof BridgeSettings>(
  key: Key,
  value: NonNullable<BridgeSettings[Key]>,
  environment: Environment,
  home: string,
): { changed: boolean; warnings: string[] } {
  const current = readSettings(environment, home);
  const valid = current.warnings.length === 0;
  const existing = valid ? existingObject(current.path) : {};
  if (valid && existing[key] === value) return { changed: false, warnings: [] };
  const next = { ...existing, version: SETTINGS_VERSION, [key]: value };
  mkdirSync(dirname(current.path), { recursive: true });
  const temporary = `${current.path}.${process.pid}.tmp`;
  try {
    writeFileSync(temporary, `${JSON.stringify(next, null, 2)}\n`);
    renameSync(temporary, current.path);
  } catch (error) {
    try {
      rmSync(temporary, { force: true });
    } catch {
      // Preserve the write or rename error.
    }
    throw error;
  }
  const warnings = current.warnings.map((warning) => warning.replace(/; using off\.$/, "; replaced it."));
  return { changed: current.settings[key] !== value || warnings.length > 0, warnings };
}

// The keys of a settings file that readSettings found valid, or none when it
// is missing.
function existingObject(path: string): Record<string, unknown> {
  let content: string;
  try {
    content = readFileSync(path, "utf8");
  } catch (error) {
    if (isMissingFile(error)) return {};
    throw error;
  }
  try {
    return JSON.parse(content) as Record<string, unknown>;
  } catch {
    return {};
  }
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
