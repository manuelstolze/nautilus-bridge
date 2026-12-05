import type { LogbookVolume, VolumeSync } from "../../shared/logbook.ts";
import { pillText } from "./ui/style.ts";
import { visibleWidth } from "./ui/text.ts";

const SEPARATOR = " ";

function ageLabel(seconds: number | undefined): string {
  if (seconds === undefined) return "?";
  const age = Math.max(0, seconds);
  if (age < 60) return "<1m";
  if (age < 3600) return `${Math.floor(age / 60)}m`;
  return `${Math.floor(age / 3600)}h`;
}

function countLabel(value: number | undefined): string {
  return value === undefined ? "?" : String(value);
}

function syncText(name: string, sync: VolumeSync, color: boolean, compact: boolean): string {
  switch (sync.state) {
    case "none":
      return "";
    case "synced": {
      const status = compact
        ? color
          ? "✓"
          : "synced"
        : color
          ? `✓ ${ageLabel(sync.lastFetchSecondsAgo)}`
          : `synced ${ageLabel(sync.lastFetchSecondsAgo)}`;
      return pillText(`${name} ${status}`, "success", color);
    }
    case "ahead": {
      const status = color ? `↑${countLabel(sync.ahead)}` : compact ? "ahead" : `ahead ${countLabel(sync.ahead)}`;
      return pillText(`${name} ${status}`, "warning", color);
    }
    case "behind": {
      const status = color ? `↓${countLabel(sync.behind)}` : compact ? "behind" : `behind ${countLabel(sync.behind)}`;
      return pillText(`${name} ${status}`, "warning", color);
    }
    case "diverged": {
      const status = compact ? (color ? "⚠" : "diverged") : color ? "⚠ diverged" : "diverged";
      return pillText(`${name} ${status}`, "danger", color);
    }
    case "off":
      return pillText(`${name} off`, "neutral", color);
  }
}

function joinItems(items: string[]): string {
  return items.filter(Boolean).join(SEPARATOR);
}

export function syncItems(
  volumes: LogbookVolume[],
  options: { color: boolean; width: number; syncing?: boolean | undefined },
): string {
  const width = Math.max(0, Math.floor(options.width));
  if (options.syncing) return visibleWidth("syncing…") <= width ? "syncing…" : "";

  const available = volumes.filter((volume) => volume.sync && volume.sync.state !== "none");
  const full = joinItems(available.map(({ name, sync }) => syncText(name, sync!, options.color, false)));
  if (visibleWidth(full) <= width) return full;

  const compact = available.map(({ name, sync }) => syncText(name, sync!, options.color, true));
  while (compact.length > 0) {
    const text = joinItems(compact);
    if (visibleWidth(text) <= width) return text;
    compact.pop();
  }
  return "";
}
