import type { BridgeSettings, SettingsRead } from "../../shared/settings.ts";
import { watchEvent, type WatchEvent } from "../../shared/watch-events.ts";
import type { Backoff } from "./backoff.ts";

export type SettingsReader = () => SettingsRead;
export type SettingsLogger = (event: WatchEvent) => void;
export type SettingsNote = (event: WatchEvent, key?: string) => void;

export function refreshWatcherSettings(
  current: BridgeSettings,
  read: SettingsReader,
  now: () => Date,
  backoff: Backoff | undefined,
  log: SettingsLogger,
  note: SettingsNote,
): BridgeSettings {
  const result = read();
  const next = keepLastValid(current, result.settings, result.invalidSettings ?? []);
  const changes = settingChanges(current, next);
  if (current.interval !== next.interval) backoff?.setInterval(next.interval * 1000, now());
  if (changes.length > 0) log(watchEvent.settingsChanged(changes));
  for (const warning of result.warnings) note(watchEvent.startupWarning(warning), `watch settings ${warning}`);
  return next;
}

function keepLastValid(current: BridgeSettings, candidate: BridgeSettings, invalid: string[]): BridgeSettings {
  const next = { ...candidate };
  for (const key of invalid) {
    if (key === "maxAgents") next.maxAgents = current.maxAgents;
    if (key === "maxReviews") next.maxReviews = current.maxReviews;
    if (key === "interval") next.interval = current.interval;
    if (key === "harnessType") next.harnessType = current.harnessType;
    if (key === "harnessModel") next.harnessModel = current.harnessModel;
    if (key === "delegateUntargeted") next.delegateUntargeted = current.delegateUntargeted;
  }
  return next;
}

function settingChanges(
  previous: BridgeSettings,
  next: BridgeSettings,
): Array<{ name: string; oldValue: string | number; newValue: string | number }> {
  const changed: Array<{ name: string; oldValue: string | number; newValue: string | number }> = [];
  for (const [name, key] of [
    ["max_agents", "maxAgents"],
    ["max_reviews", "maxReviews"],
    ["interval", "interval"],
    ["harness_type", "harnessType"],
    ["harness_model", "harnessModel"],
  ] as const) {
    if (previous[key] !== next[key]) changed.push({ name, oldValue: previous[key], newValue: next[key] });
  }
  if (previous.delegateUntargeted !== next.delegateUntargeted) {
    changed.push({
      name: "delegate_untargeted",
      oldValue: previous.delegateUntargeted ? "on" : "off",
      newValue: next.delegateUntargeted ? "on" : "off",
    });
  }
  return changed;
}
