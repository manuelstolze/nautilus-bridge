import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { Environment } from "./types.ts";

const DAILY_LOG_PATTERN = /^watch-(\d{4}-\d{2}-\d{2})\.log$/;
const TIMESTAMP_PATTERN = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?Z)(?:\s|$)/;

export function stateDirectory(environment: Environment, homeDirectory: string): string {
  const base = environment.XDG_STATE_HOME?.trim() || join(homeDirectory, ".local", "state");
  return join(base, "nautilus-bridge");
}

export function watcherLockPath(directory: string): string {
  return join(directory, "watch.lock");
}

export function watcherRunning(directory: string, isAlive: (processId: number) => boolean): boolean {
  let owner: number;
  try {
    const text = readFileSync(watcherLockPath(directory), "utf8").trim();
    if (!/^\d+$/.test(text)) return false;
    owner = Number(text);
  } catch {
    return false;
  }
  return isAlive(owner);
}

export function logFileName(date: Date): string {
  return `watch-${date.toISOString().slice(0, 10)}.log`;
}

function validUtcDate(value: string): boolean {
  const date = new Date(`${value}T00:00:00Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

export function expiredLogFiles(names: string[], today: Date, days = 14): string[] {
  if (!Number.isSafeInteger(days) || days < 1) throw new RangeError("days must be a whole number of at least 1");
  const cutoff = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate() - days + 1))
    .toISOString()
    .slice(0, 10);
  return names.flatMap((name) => {
    const date = DAILY_LOG_PATTERN.exec(name)?.[1];
    return date && validUtcDate(date) && date < cutoff ? [name] : [];
  });
}

export function legacyLogDate(text: string, modified: Date): string {
  const lines = text.split(/\r?\n/);
  for (let index = lines.length - 1; index >= 0; index -= 1) {
    const timestamp = TIMESTAMP_PATTERN.exec(lines[index])?.[1];
    if (!timestamp) continue;
    const day = timestamp.slice(0, 10);
    if (!validUtcDate(day)) continue;
    const parsed = new Date(timestamp);
    if (Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === day) return day;
  }
  return modified.toISOString().slice(0, 10);
}
