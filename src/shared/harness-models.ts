import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

export type HarnessType = "claude" | "pi";
export type HarnessModels = Record<HarnessType, string[]>;
export type HarnessModelsResult = { models: HarnessModels; warnings: string[] };
export type HarnessModelReader = (path: string) => string;

const CLAUDE_MODELS = ["default", "opus", "sonnet", "haiku"];

export function harnessModels(
  environment: NodeJS.ProcessEnv = process.env,
  home = homedir(),
  read: HarnessModelReader = (path) => readFileSync(path, "utf8"),
): HarnessModelsResult {
  const configHome = environment.XDG_CONFIG_HOME || join(home, ".config");
  const configPath = join(configHome, "nautilus-bridge", "harness-models.json");
  const warnings: string[] = [];
  let piModels: string[] = [];

  try {
    const config = parsePiModels(read(configPath));
    if (!config.ok) {
      warnings.push(`Harness model config ${configPath} is invalid: ${config.reason}; using default for pi.`);
    } else {
      piModels = config.models;
    }
  } catch (error) {
    if (!isMissingFile(error)) {
      const reason = error instanceof Error ? error.message : String(error);
      warnings.push(`Cannot read harness model config ${configPath}: ${reason}; using default for pi.`);
    }
  }

  return {
    models: { claude: [...CLAUDE_MODELS], pi: ["default", ...piModels] },
    warnings,
  };
}

export function isKnownModel(
  type: HarnessType,
  name: string,
  models = harnessModels().models,
): boolean {
  return models[type].includes(name);
}

function parsePiModels(content: string): { ok: true; models: string[] } | { ok: false; reason: string } {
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
  const pi = (value as Record<string, unknown>).pi;
  if (!Array.isArray(pi) || !pi.every(isModelId)) {
    return { ok: false, reason: 'expected "pi" to be an array of non-empty model IDs' };
  }
  return { ok: true, models: [...new Set(pi.filter((model) => model !== "default"))] };
}

function isModelId(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.trim() === value && !/\s/.test(value);
}

function isMissingFile(error: unknown): boolean {
  return typeof error === "object" && error !== null && "code" in error && error.code === "ENOENT";
}
