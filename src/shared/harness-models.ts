import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { isMissingFile } from "./files.ts";
import type { HarnessType } from "./harness-names.ts";

export type { HarnessType };
export type HarnessModels = Record<HarnessType, string[]>;
export type HarnessModelsResult = { models: HarnessModels; warnings: string[] };
export type HarnessModelReader = (path: string) => string;

// The harness types whose model list comes from harness-models.json. The "pi"
// array is required as before; "copilot" is optional, so a file written for
// pi alone stays valid.
const LISTED_HARNESS_TYPES = ["pi", "copilot"] as const;
type ListedHarness = (typeof LISTED_HARNESS_TYPES)[number];

const CLAUDE_MODELS = ["default", "opus", "sonnet", "haiku"];

export function harnessModels(
  environment: NodeJS.ProcessEnv = process.env,
  home = homedir(),
  read: HarnessModelReader = (path) => readFileSync(path, "utf8"),
): HarnessModelsResult {
  const configHome = environment.XDG_CONFIG_HOME || join(home, ".config");
  const configPath = join(configHome, "nautilus-bridge", "harness-models.json");
  const warnings: string[] = [];
  const listed: Record<ListedHarness, string[]> = { pi: [], copilot: [] };
  const fallback = LISTED_HARNESS_TYPES.join(" and ");

  try {
    const file = parseConfig(read(configPath));
    if (!file.ok) {
      warnings.push(`Harness model config ${configPath} is invalid: ${file.reason}; using default for ${fallback}.`);
    } else {
      for (const key of LISTED_HARNESS_TYPES) {
        const list = parseModelList(file.config, key);
        if (list.ok) listed[key] = list.models;
        else warnings.push(`Harness model config ${configPath} is invalid: ${list.reason}; using default for ${key}.`);
      }
    }
  } catch (error) {
    if (!isMissingFile(error)) {
      const reason = error instanceof Error ? error.message : String(error);
      warnings.push(`Cannot read harness model config ${configPath}: ${reason}; using default for ${fallback}.`);
    }
  }

  return {
    models: { claude: [...CLAUDE_MODELS], pi: ["default", ...listed.pi], copilot: ["default", ...listed.copilot] },
    warnings,
  };
}

export function isKnownModel(type: HarnessType, name: string, models = harnessModels().models): boolean {
  return models[type].includes(name);
}

function parseConfig(content: string): { ok: true; config: Record<string, unknown> } | { ok: false; reason: string } {
  let value: unknown;
  try {
    value = JSON.parse(content);
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    return { ok: false, reason: `invalid JSON (${reason})` };
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return { ok: false, reason: 'expected an object with a "pi" array' };
  }
  return { ok: true, config: value as Record<string, unknown> };
}

function parseModelList(
  config: Record<string, unknown>,
  key: ListedHarness,
): { ok: true; models: string[] } | { ok: false; reason: string } {
  const list = config[key];
  if (list === undefined && key !== "pi") return { ok: true, models: [] };
  if (!Array.isArray(list) || !list.every(isModelId)) {
    return { ok: false, reason: `expected "${key}" to be an array of non-empty model IDs` };
  }
  return { ok: true, models: [...new Set(list.filter((model) => model !== "default"))] };
}

function isModelId(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.trim() === value && !/\s/.test(value);
}
