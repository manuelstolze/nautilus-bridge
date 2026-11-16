import type { CommandResult, JsonRecord } from "./types.ts";

export function record(value: unknown): JsonRecord | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? value as JsonRecord
    : undefined;
}

export function parseJson(output: string, label: string): unknown {
  try {
    return JSON.parse(output) as unknown;
  } catch {
    throw new Error(`${label} returned invalid JSON`);
  }
}

export function successful(result: CommandResult, label: string): string {
  if (result.code !== 0) {
    const detail = (result.stderr || result.stdout).trim();
    throw new Error(detail ? `${label} failed: ${detail}` : `${label} failed with exit code ${result.code}`);
  }
  return result.stdout.trim();
}

export function requireObject(value: unknown, message: string): JsonRecord {
  const result = record(value);
  if (!result) throw new Error(message);
  return result;
}
