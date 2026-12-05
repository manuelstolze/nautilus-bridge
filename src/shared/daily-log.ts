import { appendFileSync, closeSync, mkdirSync, openSync, readdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { isMissingFile } from "./files.ts";
import type { LogRecord } from "./log-record.ts";

// A daily log is named by its file prefix, such as `watch`. `retiredExtensions`
// are the extensions of earlier formats, such as the watcher's `.log` days of
// Bridge 3.5 and earlier, that retention still deletes.
export type DailyLogName = { prefix: string; retiredExtensions?: readonly string[] };

// A log opened for a long-running writer.
export type DailyLog = {
  // Shows the record, appends it to the file of its UTC day, and runs retention
  // at the first write and before the first write of each new UTC day. Throws
  // DailyLogWriteError when an append fails, after the record was shown.
  write(record: LogRecord): void;
};

// A failed append: `message` is `cannot write the log <path>: <reason>`.
export class DailyLogWriteError extends Error {
  readonly path: string;

  constructor(path: string, cause: unknown) {
    super(`cannot write the log ${path}: ${errorMessage(cause)}`, { cause });
    this.name = "DailyLogWriteError";
    this.path = path;
  }
}

// Opens a log for a long-running writer: creates the directory when needed and
// opens the file of `today`, or throws `cannot open the log <path>: <reason>`.
// `show` receives each record before it is appended; `retentionRecord` builds
// the record of a failed deletion; `deleteFile` can be replaced in tests.
export function openDailyLog(options: {
  directory: string;
  name: DailyLogName;
  today: Date;
  show?: (record: LogRecord) => void;
  retentionRecord: (reason: string, time: Date) => LogRecord;
  deleteFile?: (path: string) => void;
}): DailyLog {
  const { directory, name, show, retentionRecord } = options;
  const deleteFile = options.deleteFile ?? ((path: string) => rmSync(path));
  const path = join(directory, logFileName(name, options.today));
  try {
    mkdirSync(directory, { recursive: true });
    closeSync(openSync(path, "a"));
  } catch (error) {
    throw new Error(`cannot open the log ${path}: ${errorMessage(error)}`, { cause: error });
  }
  let lastDay: string | undefined;

  return {
    write(record: LogRecord): void {
      const time = new Date(record.Timestamp);
      const day = time.toISOString().slice(0, 10);
      const warnings: string[] = [];
      if (day !== lastDay) {
        lastDay = day;
        warnings.push(...sweepExpired(directory, name, time, deleteFile));
      }
      shownAndAppended(record);
      for (const warning of warnings) shownAndAppended(retentionRecord(warning, time));
    },
  };

  function shownAndAppended(record: LogRecord): void {
    show?.(record);
    appendRecord(directory, name, record);
  }
}

// Appends one record, as `--pause`, `--resume`, and `--stop` do beside a
// running writer: nothing is shown, no retention runs, and a failure comes
// back as the warning `cannot write the log <path>: <reason>`.
export function appendToDailyLog(directory: string, name: DailyLogName, record: LogRecord): string | undefined {
  try {
    appendRecord(directory, name, record);
    return undefined;
  } catch (error) {
    // Every append failure comes back as the warning, as documented above.
    return errorMessage(error);
  }
}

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
    if (isMissingFile(error)) return [];
    throw error;
  }
  return names
    .flatMap((fileName) => {
      const date = pattern.exec(fileName)?.[1];
      return date && validUtcDate(date) ? [date] : [];
    })
    .sort();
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
  const extensions = ["jsonl", ...(withRetired ? (name.retiredExtensions ?? []) : [])];
  return new RegExp(`^${name.prefix}-(\\d{4}-\\d{2}-\\d{2})\\.(?:${extensions.join("|")})$`);
}

function validUtcDate(value: string): boolean {
  const date = new Date(`${value}T00:00:00Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

function appendRecord(directory: string, name: DailyLogName, record: LogRecord): void {
  const path = join(directory, logFileName(name, new Date(record.Timestamp)));
  try {
    appendFileSync(path, `${JSON.stringify(record)}\n`);
  } catch (error) {
    throw new DailyLogWriteError(path, error);
  }
}

// Deletes the log's expired files and returns one reason per failure.
function sweepExpired(directory: string, name: DailyLogName, time: Date, deleteFile: (path: string) => void): string[] {
  const warnings: string[] = [];
  try {
    for (const fileName of expiredLogFiles(readdirSync(directory), name, time)) {
      try {
        deleteFile(join(directory, fileName));
      } catch (error) {
        // Retention reports each failure as a warning and never stops a writer.
        warnings.push(`cannot delete expired log ${fileName}: ${errorMessage(error)}`);
      }
    }
  } catch (error) {
    // Retention reports each failure as a warning and never stops a writer.
    warnings.push(`cannot list expired logs: ${errorMessage(error)}`);
  }
  return warnings;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
