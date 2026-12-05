import { closeSync, existsSync, openSync, readSync, statSync } from "node:fs";
import { join } from "node:path";
import { parseLogRecord } from "../../shared/log-record.ts";
import { logFileName } from "../../shared/daily-log.ts";
import { toLine, WATCHER_LOG } from "../../shared/watch-events.ts";

// `bridge watch --log` (ADR 0037): prints a daily watcher log as the readable
// lines of the watcher's standard output, or its stored JSON records. It
// reads only the state directory, so it needs no lock, Herdr, Logbook,
// Charts, gh, or glab.

export type WatchLogOptions = { date?: string; follow: boolean; json: boolean };

export type WatchLogDependencies = {
  directory: string;
  now(): Date;
  stdout(text: string): void;
  stderr(text: string): void;
  // Waits the time, or less when the signal aborts.
  sleep(milliseconds: number, signal: AbortSignal): Promise<void>;
  // Calls the handler on SIGINT or SIGTERM, and returns a function that stops listening.
  onSignal(handler: () => void): () => void;
};

// The outcome: printed, a usage error, or a file that cannot be read.
export type WatchLogResult = { ok: true } | { usage: string } | { external: string };

export const FOLLOW_POLL_MS = 500;

// Prints the day's file. With --follow it then checks the file size every
// 500 ms, prints each new whole line, and moves to the next day's file when
// the UTC date changes, until it is interrupted.
export async function printWatchLog(
  options: WatchLogOptions,
  dependencies: WatchLogDependencies,
): Promise<WatchLogResult> {
  const day = options.date ?? utcDay(dependencies.now());
  if (options.date !== undefined && !existsSync(dayPath(dependencies.directory, day))) {
    return { usage: `no watcher log for ${day}` };
  }
  const reader = newReader(dependencies.directory, day);
  const print = (line: string, number: number): void => printLine(line, number, options.json, dependencies);
  try {
    readNew(reader, print);
    if (!options.follow) return { ok: true };
    await follow(reader, print, dependencies);
  } catch (error) {
    return { external: `cannot read the log ${dayPath(dependencies.directory, reader.day)}: ${errorMessage(error)}` };
  }
  return { ok: true };
}

function utcDay(date: Date): string {
  return date.toISOString().slice(0, 10);
}

function dayPath(directory: string, day: string): string {
  return join(directory, logFileName(WATCHER_LOG, new Date(`${day}T00:00:00Z`)));
}

// Where the reader stands in a day's file: the bytes it has read, the start
// of a line not yet ended, and the number of the last whole line.
type Reader = { directory: string; day: string; offset: number; partial: string; lines: number };

function newReader(directory: string, day: string): Reader {
  return { directory, day, offset: 0, partial: "", lines: 0 };
}

// A broken line prints as `<unreadable line N>`; with --json on standard
// error, so that standard output stays JSON Lines.
function printLine(line: string, number: number, json: boolean, dependencies: WatchLogDependencies): void {
  const record = parseLogRecord(line);
  if (record === "unreadable") {
    (json ? dependencies.stderr : dependencies.stdout)(`<unreadable line ${number}>\n`);
    return;
  }
  dependencies.stdout(json ? `${line}\n` : toLine(record));
}

// Reads what the file holds after the reader's offset and prints each whole
// line. A missing file holds nothing yet.
function readNew(reader: Reader, print: (line: string, number: number) => void): void {
  const path = dayPath(reader.directory, reader.day);
  if (!existsSync(path)) return;
  const size = statSync(path).size;
  if (size <= reader.offset) return;
  const buffer = Buffer.alloc(size - reader.offset);
  const descriptor = openSync(path, "r");
  try {
    readSync(descriptor, buffer, 0, buffer.length, reader.offset);
  } finally {
    closeSync(descriptor);
  }
  reader.offset = size;
  const pieces = (reader.partial + buffer.toString("utf8")).split("\n");
  reader.partial = pieces.pop() ?? "";
  for (const piece of pieces) {
    reader.lines += 1;
    const line = piece.replace(/\r$/, "");
    if (line.trim() !== "") print(line, reader.lines);
  }
}

async function follow(
  reader: Reader,
  print: (line: string, number: number) => void,
  dependencies: WatchLogDependencies,
): Promise<void> {
  const interrupt = new AbortController();
  const stopListening = dependencies.onSignal(() => interrupt.abort());
  try {
    while (!interrupt.signal.aborted) {
      await dependencies.sleep(FOLLOW_POLL_MS, interrupt.signal);
      if (interrupt.signal.aborted) return;
      readNew(reader, print);
      const today = utcDay(dependencies.now());
      if (today === reader.day) continue;
      // The last events of the old day may have come after the read above.
      readNew(reader, print);
      Object.assign(reader, newReader(reader.directory, today));
      readNew(reader, print);
    }
  } finally {
    stopListening();
  }
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
