import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, isAbsolute, join } from "node:path";
import { booleanOption, parseCommandArguments, stringOption } from "./arguments.ts";
import { bridgeCommand } from "./commands.ts";
import { bridgeError, type BridgeError } from "./errors.ts";
import { isMissingFile } from "./files.ts";
import type { Environment } from "./types.ts";

// The Bridge's per-machine settings. A missing key uses its command default.
export type BridgeSettings = {
  trustRepository: boolean;
  deck?: string;
  maxAgents?: number;
  maxReviews?: number;
  interval?: number;
  harnessType?: "pi" | "claude";
  harnessModel?: string;
};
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
    "Usage: bridge settings [--max-agents <n|default>] [--max-reviews <n|default>] [--interval <seconds|default>]",
    "       [--harness-type <pi|claude|default>] [--model <name|default>] [--trust-repository <on|off>] [--json]",
    "",
    "Shows this machine's Bridge settings, or changes one.",
    "  --max-agents <n|default>     Maximum changes held by this machine (at least 1).",
    "  --max-reviews <n|default>    Maximum reviews running on this machine (at least 1).",
    "  --interval <seconds|default> Poll interval in seconds (at least 60).",
    "  --harness-type <type|default> Default delegation harness: pi or claude.",
    "  --model <name|default>       Default model for the saved harness type.",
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
  const updates: Record<string, unknown> = {};
  const removals: string[] = [];
  const trust = stringOption(parsed.options, "trust-repository");
  if (trust !== undefined) updates.trustRepository = trust === "on";
  for (const [option, key, minimum] of [
    ["max-agents", "maxAgents", 1],
    ["max-reviews", "maxReviews", 1],
    ["interval", "interval", 60],
  ] as const) {
    const value = stringOption(parsed.options, option);
    if (value === undefined) continue;
    if (value === "default") removals.push(key);
    else {
      const number = settingNumber(option, value, minimum);
      if (typeof number === "string") return { kind: "error", json, error: bridgeError("usage", number) };
      updates[key] = number;
    }
  }
  for (const [option, key] of [
    ["harness-type", "harnessType"],
    ["model", "harnessModel"],
  ] as const) {
    const value = stringOption(parsed.options, option);
    if (value === undefined) continue;
    if (value === "default") removals.push(key);
    else updates[key] = value;
  }
  const path = settingsPath(environment, home);
  let changed = false;
  let warnings: string[] = [];
  if (Object.keys(updates).length > 0 || removals.length > 0) {
    try {
      ({ changed, warnings } = writeSettings(updates, removals, environment, home));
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
  const maxAgents = readIntegerSetting(settings, "maxAgents", 1);
  if (!maxAgents.ok) return maxAgents;
  const maxReviews = readIntegerSetting(settings, "maxReviews", 1);
  if (!maxReviews.ok) return maxReviews;
  const interval = readIntegerSetting(settings, "interval", 60);
  if (!interval.ok) return interval;
  const harnessType = settings.harnessType;
  if (harnessType !== undefined && harnessType !== "pi" && harnessType !== "claude") {
    return { ok: false, reason: 'expected "harnessType" to be pi or claude' };
  }
  const harnessModel = settings.harnessModel;
  if (harnessModel !== undefined && (typeof harnessModel !== "string" || harnessModel.length === 0)) {
    return { ok: false, reason: 'expected "harnessModel" to be a non-empty name' };
  }
  return {
    ok: true,
    settings: {
      trustRepository: trust === true,
      ...(deck !== undefined ? { deck } : {}),
      ...(maxAgents.value !== undefined ? { maxAgents: maxAgents.value } : {}),
      ...(maxReviews.value !== undefined ? { maxReviews: maxReviews.value } : {}),
      ...(interval.value !== undefined ? { interval: interval.value } : {}),
      ...(harnessType !== undefined ? { harnessType } : {}),
      ...(harnessModel !== undefined ? { harnessModel } : {}),
    },
  };
}

// Sets one key. Nothing is written when a valid file already holds the value.
function writeSetting<Key extends keyof BridgeSettings>(
  key: Key,
  value: NonNullable<BridgeSettings[Key]>,
  environment: Environment,
  home: string,
): { changed: boolean; warnings: string[] } {
  return writeSettings({ [key]: value }, [], environment, home);
}

// Applies all changes in one temporary-file-and-rename write.
function writeSettings(
  updates: Record<string, unknown>,
  removals: string[],
  environment: Environment,
  home: string,
): { changed: boolean; warnings: string[] } {
  const current = readSettings(environment, home);
  const valid = current.warnings.length === 0;
  const existing = valid ? existingObject(current.path) : {};
  const next: Record<string, unknown> = { ...existing, version: SETTINGS_VERSION, ...updates };
  for (const key of removals) delete next[key];
  if (valid && JSON.stringify(next) === JSON.stringify(existing)) return { changed: false, warnings: [] };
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
  return { changed: true, warnings };
}

function settingNumber(option: string, value: string, minimum: number): number | string {
  if (!/^[0-9]+$/.test(value) || Number(value) < minimum || !Number.isSafeInteger(Number(value))) {
    return `--${option} must be a whole number at least ${minimum}, or default`;
  }
  return Number(value);
}

function readIntegerSetting(
  settings: Record<string, unknown>,
  key: string,
  minimum: number,
): { ok: true; value?: number } | { ok: false; reason: string } {
  const value = settings[key];
  if (value === undefined) return { ok: true };
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < minimum) {
    return { ok: false, reason: `expected "${key}" to be a whole number at least ${minimum}` };
  }
  return { ok: true, value };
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
