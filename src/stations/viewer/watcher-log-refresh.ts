// Loads the watcher log of the day that the log screen shows, and steps
// between the days that have a log.

import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { listLogDays, logFileName } from "../../shared/daily-log.ts";
import { isMissingFile } from "../../shared/files.ts";
import { WATCHER_LOG } from "../../shared/watch-events.ts";
import { applyLog, errorMessage, type ViewState } from "./view.ts";

export type WatcherLogRefreshOptions = {
  directory: string;
  now: () => Date;
  read?: ((date: Date) => Promise<string | undefined>) | undefined;
  state: () => ViewState;
  update: (state: ViewState) => void;
};

export function createWatcherLogRefresh(options: WatcherLogRefreshOptions): (step?: -1 | 1) => Promise<void> {
  const read = options.read ?? ((date: Date) => readLogFile(options.directory, date));
  // Only the newest load may reach the screen.
  let latest = 0;

  return async (step) => {
    if (options.state().screen !== "log") return;
    const today = options.now();
    const todayName = today.toISOString().slice(0, 10);
    let day = options.state().logDay ?? "today";
    if (step !== undefined) {
      const currentName = day === "today" ? todayName : day;
      let days: string[];
      try {
        days = listLogDays(options.directory, WATCHER_LOG).filter((value) => value < todayName);
      } catch (error) {
        options.update({ ...options.state(), logError: errorMessage(error) });
        return;
      }
      const target =
        step < 0
          ? days.filter((value) => value < currentName).at(-1)
          : (days.find((value) => value > currentName) ?? (day === "today" ? undefined : "today"));
      if (!target) return;
      day = target;
    }
    const date = day === "today" ? today : new Date(`${day}T00:00:00Z`);
    const name = date.toISOString().slice(0, 10);
    const load = ++latest;
    options.update({ ...options.state(), logDay: day });
    const isCurrent = () => load === latest && options.state().screen === "log" && options.state().logDay === day;
    try {
      const text = await read(date);
      if (isCurrent()) options.update(applyLog(options.state(), name, text));
    } catch (error) {
      if (isCurrent()) options.update(applyLog(options.state(), name, undefined, errorMessage(error)));
    }
  };
}

async function readLogFile(directory: string, date: Date): Promise<string | undefined> {
  try {
    return await readFile(join(directory, logFileName(WATCHER_LOG, date)), "utf8");
  } catch (error) {
    if (isMissingFile(error)) return undefined;
    throw error;
  }
}
