import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, isAbsolute, join } from "node:path";
import { booleanOption, parseCommandArguments, stringOption } from "./arguments.ts";
import { bridgeCommand } from "./commands.ts";
import { bridgeError, type BridgeError } from "./errors.ts";
import { isMissingFile } from "./files.ts";
import { harnessModels } from "./harness-models.ts";
import { stateDirectory } from "./watcher-files.ts";
import type { Environment } from "./types.ts";

// The Bridge's per-machine settings. A missing key uses its command default.
export const DEFAULT_WATCH_SETTINGS = {
  maxAgents: 3,
  maxReviews: 1,
  interval: 300,
  harnessType: "pi",
  harnessModel: "default",
  delegateUntargeted: false,
} as const;

export type BridgeSettings = {
  trustRepository: boolean;
  deck?: string;
  maxAgents: number;
  maxReviews: number;
  interval: number;
  harnessType: "pi" | "claude";
  harnessModel: string;
  delegateUntargeted: boolean;
};
export type SettingDefaults = {
  maxAgents: boolean;
  maxReviews: boolean;
  interval: boolean;
  harnessType: boolean;
  harnessModel: boolean;
  delegateUntargeted: boolean;
};
export type WatchSettingKey = keyof SettingDefaults;
export type SettingsRead = {
  path: string;
  settings: BridgeSettings;
  defaults: SettingDefaults;
  warnings: string[];
  invalidSettings?: WatchSettingKey[];
};

export type SettingsReport = {
  ok: true;
  path: string;
  trust_repository: boolean;
  deck: string | null;
  max_agents: number;
  max_agents_default: boolean;
  max_reviews: number;
  max_reviews_default: boolean;
  interval: number;
  interval_default: boolean;
  harness_type: "pi" | "claude";
  harness_type_default: boolean;
  harness_model: string;
  harness_model_default: boolean;
  delegate_untargeted: boolean;
  delegate_untargeted_default: boolean;
  changed: boolean;
  warnings: string[];
};

export type SettingsCommandResult =
  | { kind: "help" }
  | { kind: "report"; json: boolean; report: SettingsReport }
  | { kind: "error"; json: boolean; error: BridgeError };

const SETTINGS_VERSION = 1;
const WATCH_SETTING_KEYS: WatchSettingKey[] = [
  "maxAgents",
  "maxReviews",
  "interval",
  "harnessType",
  "harnessModel",
  "delegateUntargeted",
];

export function settingsPath(environment: Environment = process.env, home = homedir()): string {
  const configHome = environment.XDG_CONFIG_HOME || join(home, ".config");
  return join(configHome, "nautilus-bridge", "settings.json");
}

// Reads the settings. An unreadable or invalid file means every setting is
// off, with a warning that names the file.
export function readSettings(environment: Environment = process.env, home = homedir()): SettingsRead {
  const path = settingsPath(environment, home);
  const defaults = defaultSettings();
  let content: string;
  try {
    content = readFileSync(path, "utf8");
  } catch (error) {
    if (isMissingFile(error)) return { path, settings: defaults, defaults: defaultFlags(), warnings: [] };
    return {
      path,
      settings: defaults,
      defaults: defaultFlags(),
      warnings: [`Cannot read Bridge settings ${path}: ${errorText(error)}; using defaults.`],
      invalidSettings: [...WATCH_SETTING_KEYS],
    };
  }
  const parsed = parseSettings(content);
  if (!parsed.ok) {
    return {
      path,
      settings: defaults,
      defaults: defaultFlags(),
      warnings: [`Bridge settings ${path} are invalid: ${parsed.reason}; using defaults.`],
      invalidSettings: [...WATCH_SETTING_KEYS],
    };
  }
  if (!parsed.invalidSettings.includes("harnessType")) {
    const models = harnessModels(environment, home).models[parsed.settings.harnessType];
    if (!models.includes(parsed.settings.harnessModel) && !parsed.defaults.harnessModel) {
      parsed.settings.harnessModel = DEFAULT_WATCH_SETTINGS.harnessModel;
      parsed.defaults.harnessModel = true;
      parsed.invalidSettings.push("harnessModel");
      parsed.warnings.push('invalid "harnessModel" for harnessType; using default.');
    }
  }
  return {
    path,
    settings: parsed.settings,
    defaults: parsed.defaults,
    warnings: parsed.warnings.map((warning) => `Bridge settings ${path}: ${warning}`),
    ...(parsed.invalidSettings.length > 0 ? { invalidSettings: parsed.invalidSettings } : {}),
  };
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
    "       [--harness-type <pi|claude|default>] [--model <name|default>] [--trust-repository <on|off>]",
    "       [--delegate-untargeted <on|off>] [--json]",
    "",
    "Shows this machine's Bridge settings, or changes one.",
    "  --max-agents <n|default>     Maximum changes held by this machine (at least 1).",
    "  --max-reviews <n|default>    Maximum reviews running on this machine (at least 1).",
    "  --interval <seconds|default> Poll interval in seconds (at least 60).",
    "  --harness-type <type|default> Default delegation harness: pi or claude.",
    "  --model <name|default>       Default model for the saved harness type.",
    "  --trust-repository <on|off>  Record Claude's repository trust before Claude starts.",
    "  --delegate-untargeted <on|off> Let the watcher delegate changes queued without a target machine.",
    "  --json                       Print the result as JSON.",
  ].join("\n");
}

export function runSettingsCommand(
  args: string[],
  environment: Environment = process.env,
  home = homedir(),
  notifyWatcher: (signal: NodeJS.Signals, directory: string) => void = () => {},
): SettingsCommandResult {
  const parsed = parseCommandArguments(bridgeCommand("settings"), args);
  const json = args.includes("--json");
  if (parsed.ok && parsed.help) return { kind: "help" };
  if (!parsed.ok) return { kind: "error", json, error: bridgeError("usage", parsed.message) };
  const previous = readSettings(environment, home).settings;
  const updates: Record<string, unknown> = {};
  const removals: string[] = [];
  const trust = stringOption(parsed.options, "trust-repository");
  if (trust !== undefined) updates.trustRepository = trust === "on";
  const untargeted = stringOption(parsed.options, "delegate-untargeted");
  if (untargeted !== undefined) updates.delegateUntargeted = untargeted === "on";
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
  const harnessTypeOption = stringOption(parsed.options, "harness-type");
  const modelOption = stringOption(parsed.options, "model");
  if (harnessTypeOption !== undefined || modelOption !== undefined) {
    const current = readSettings(environment, home);
    const typeValue =
      harnessTypeOption === "default"
        ? DEFAULT_WATCH_SETTINGS.harnessType
        : (harnessTypeOption ?? current.settings.harnessType);
    if (typeValue !== "pi" && typeValue !== "claude") {
      return { kind: "error", json, error: bridgeError("usage", "--harness-type must be pi, claude, or default") };
    }
    const harnessType = typeValue;
    const harnessModel = modelOption === "default" ? "default" : (modelOption ?? current.settings.harnessModel);
    const models = harnessModels(environment, home).models[harnessType];
    if (!models.includes(harnessModel)) {
      const value = modelOption ?? harnessTypeOption ?? "";
      const message =
        modelOption !== undefined
          ? `--model ${value} is not valid for ${harnessType}. Valid models: ${models.join(", ")}.`
          : `--harness-type ${value} leaves model ${harnessModel} invalid. Valid models: ${models.join(", ")}.`;
      return { kind: "error", json, error: bridgeError("usage", message) };
    }
  }
  if (harnessTypeOption !== undefined) {
    if (harnessTypeOption === "default") removals.push("harnessType");
    else updates.harnessType = harnessTypeOption;
  }
  if (modelOption !== undefined) {
    if (modelOption === "default") removals.push("harnessModel");
    else updates.harnessModel = modelOption;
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
  if (
    changed &&
    (previous.maxAgents !== current.settings.maxAgents ||
      previous.maxReviews !== current.settings.maxReviews ||
      previous.interval !== current.settings.interval ||
      previous.delegateUntargeted !== current.settings.delegateUntargeted)
  ) {
    try {
      notifyWatcher("SIGHUP", stateDirectory(environment, home));
    } catch (error) {
      return {
        kind: "error",
        json,
        error: bridgeError("external", `Cannot signal the running watcher: ${errorText(error)}`),
      };
    }
  }
  return {
    kind: "report",
    json: booleanOption(parsed.options, "json"),
    report: {
      ok: true,
      path,
      trust_repository: current.settings.trustRepository,
      deck: current.settings.deck ?? null,
      max_agents: current.settings.maxAgents,
      max_agents_default: current.defaults.maxAgents,
      max_reviews: current.settings.maxReviews,
      max_reviews_default: current.defaults.maxReviews,
      interval: current.settings.interval,
      interval_default: current.defaults.interval,
      harness_type: current.settings.harnessType,
      harness_type_default: current.defaults.harnessType,
      harness_model: current.settings.harnessModel,
      harness_model_default: current.defaults.harnessModel,
      delegate_untargeted: current.settings.delegateUntargeted,
      delegate_untargeted_default: current.defaults.delegateUntargeted,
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
    `max agents: ${report.max_agents}${report.max_agents_default ? " (default)" : ""}`,
    `max reviews: ${report.max_reviews}${report.max_reviews_default ? " (default)" : ""}`,
    `interval: ${report.interval}${report.interval_default ? " (default)" : ""}`,
    `harness type: ${report.harness_type}${report.harness_type_default ? " (default)" : ""}`,
    `harness model: ${report.harness_model}${report.harness_model_default ? " (default)" : ""}`,
    `delegate untargeted: ${report.delegate_untargeted ? "on" : "off"}${report.delegate_untargeted_default ? " (default)" : ""}`,
  ];
  if (report.changed) lines.unshift("Bridge settings changed.");
  for (const warning of report.warnings) lines.push(`warning: ${warning}`);
  return `${lines.join("\n")}\n`;
}

function parseSettings(content: string):
  | {
      ok: true;
      settings: BridgeSettings;
      defaults: SettingDefaults;
      warnings: string[];
      invalidSettings: WatchSettingKey[];
    }
  | { ok: false; reason: string } {
  let value: unknown;
  try {
    value = JSON.parse(content);
  } catch (error) {
    return { ok: false, reason: `invalid JSON (${errorText(error)})` };
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return { ok: false, reason: "expected a JSON object" };
  }
  const stored = value as Record<string, unknown>;
  if (stored.version !== SETTINGS_VERSION) return { ok: false, reason: `expected "version": ${SETTINGS_VERSION}` };
  const trust = stored.trustRepository;
  if (trust !== undefined && typeof trust !== "boolean") {
    return { ok: false, reason: 'expected "trustRepository" to be true or false' };
  }
  const deck = stored.deck;
  if (deck !== undefined && (typeof deck !== "string" || !isAbsolute(deck))) {
    return { ok: false, reason: 'expected "deck" to be an absolute path' };
  }
  const settings = defaultSettings();
  const defaults = defaultFlags();
  const warnings: string[] = [];
  const invalidSettings: WatchSettingKey[] = [];
  settings.trustRepository = trust === true;
  if (deck !== undefined) settings.deck = deck;
  readStoredInteger(stored, "maxAgents", 1, settings, defaults, warnings, invalidSettings);
  readStoredInteger(stored, "maxReviews", 1, settings, defaults, warnings, invalidSettings);
  readStoredInteger(stored, "interval", 60, settings, defaults, warnings, invalidSettings);
  readStoredHarnessType(stored, settings, defaults, warnings, invalidSettings);
  readStoredHarnessModel(stored, settings, defaults, warnings, invalidSettings);
  readStoredDelegateUntargeted(stored, settings, defaults, warnings, invalidSettings);
  return { ok: true, settings, defaults, warnings, invalidSettings };
}

function defaultSettings(): BridgeSettings {
  return { trustRepository: false, ...DEFAULT_WATCH_SETTINGS };
}

function defaultFlags(): SettingDefaults {
  return {
    maxAgents: true,
    maxReviews: true,
    interval: true,
    harnessType: true,
    harnessModel: true,
    delegateUntargeted: true,
  };
}

function readStoredInteger<Key extends "maxAgents" | "maxReviews" | "interval">(
  stored: Record<string, unknown>,
  key: Key,
  minimum: number,
  settings: BridgeSettings,
  defaults: SettingDefaults,
  warnings: string[],
  invalidSettings: WatchSettingKey[],
): void {
  const value = stored[key];
  if (value === undefined) return;
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < minimum) {
    invalidSettings.push(key);
    warnings.push(`invalid "${key}"; using ${DEFAULT_WATCH_SETTINGS[key]}.`);
    return;
  }
  settings[key] = value;
  defaults[key] = false;
}

function readStoredHarnessType(
  stored: Record<string, unknown>,
  settings: BridgeSettings,
  defaults: SettingDefaults,
  warnings: string[],
  invalidSettings: WatchSettingKey[],
): void {
  const value = stored.harnessType;
  if (value === undefined) return;
  if (value !== "pi" && value !== "claude") {
    invalidSettings.push("harnessType");
    warnings.push('invalid "harnessType"; using pi.');
    return;
  }
  settings.harnessType = value;
  defaults.harnessType = false;
}

function readStoredHarnessModel(
  stored: Record<string, unknown>,
  settings: BridgeSettings,
  defaults: SettingDefaults,
  warnings: string[],
  invalidSettings: WatchSettingKey[],
): void {
  const value = stored.harnessModel;
  if (value === undefined) return;
  if (typeof value !== "string" || value.length === 0) {
    invalidSettings.push("harnessModel");
    warnings.push('invalid "harnessModel"; using default.');
    return;
  }
  settings.harnessModel = value;
  defaults.harnessModel = false;
}

function readStoredDelegateUntargeted(
  stored: Record<string, unknown>,
  settings: BridgeSettings,
  defaults: SettingDefaults,
  warnings: string[],
  invalidSettings: WatchSettingKey[],
): void {
  const value = stored.delegateUntargeted;
  if (value === undefined) return;
  if (typeof value !== "boolean") {
    invalidSettings.push("delegateUntargeted");
    warnings.push('invalid "delegateUntargeted"; using off.');
    return;
  }
  settings.delegateUntargeted = value;
  defaults.delegateUntargeted = false;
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
  const valid = current.warnings.every(
    (warning) => !warning.startsWith("Cannot read") && !warning.includes(" are invalid:"),
  );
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
  const warnings = current.warnings.map((warning) => warning.replace(/; using (?:off|defaults)\.$/, "; replaced it."));
  return { changed: true, warnings };
}

function settingNumber(option: string, value: string, minimum: number): number | string {
  if (!/^[0-9]+$/.test(value) || Number(value) < minimum || !Number.isSafeInteger(Number(value))) {
    return `--${option} must be a whole number at least ${minimum}, or default`;
  }
  return Number(value);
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
