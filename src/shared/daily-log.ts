import { readdirSync } from "node:fs";

// A daily log is named by its file prefix, such as `watch`. `retiredExtensions`
// are the extensions of earlier formats, such as the watcher's `.log` days of
// Bridge 3.5 and earlier, that retention still deletes.
export type DailyLogName = { prefix: string; retiredExtensions?: readonly string[] };

// The file of a log for the UTC day of a time: `<prefix>-YYYY-MM-DD.jsonl`.
export function logFileName(name: DailyLogName, date: Date): string {
  checkName(name);
  return `${name.prefix}-${date.toISOString().slice(0, 10)}.jsonl`;
}

// The sorted UTC days that have a valid `.jsonl` file of this log in the
// directory; a missing directory has none.
export function listLogDays(directory: string, name: DailyLogName): string[] {
  const pattern = dayPattern(name, false);
  let names: string[];
  try {
    names = readdirSync(directory);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
  return names.flatMap((fileName) => {
    const date = pattern.exec(fileName)?.[1];
    return date && validUtcDate(date) ? [date] : [];
  }).sort();
}

// The files of this log, and only this log, whose UTC day is older than the
// last `days` days, today included. Retired extensions count too.
export function expiredLogFiles(names: string[], name: DailyLogName, today: Date, days = 14): string[] {
  const pattern = dayPattern(name, true);
  if (!Number.isSafeInteger(days) || days < 1) throw new RangeError("days must be a whole number of at least 1");
  const cutoff = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate() - days + 1))
    .toISOString()
    .slice(0, 10);
  return names.flatMap((fileName) => {
    const date = pattern.exec(fileName)?.[1];
    return date && validUtcDate(date) && date < cutoff ? [fileName] : [];
  });
}

// The prefix and the retired extensions are lowercase names, so they cannot
// widen a file pattern.
function checkName(name: DailyLogName): void {
  if (!/^[a-z][a-z0-9-]*$/.test(name.prefix)) throw new RangeError(`invalid daily log prefix: ${name.prefix}`);
  for (const extension of name.retiredExtensions ?? []) {
    if (!/^[a-z]+$/.test(extension)) throw new RangeError(`invalid daily log extension: ${extension}`);
  }
}

function dayPattern(name: DailyLogName, withRetired: boolean): RegExp {
  checkName(name);
  const extensions = ["jsonl", ...(withRetired ? name.retiredExtensions ?? [] : [])];
  return new RegExp(`^${name.prefix}-(\\d{4}-\\d{2}-\\d{2})\\.(?:${extensions.join("|")})$`);
}

function validUtcDate(value: string): boolean {
  const date = new Date(`${value}T00:00:00Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}
