import { printable } from "./markdown.ts";

// Small text helpers that the viewer's parts share.

export const DIM = "\u001b[2m";

export const BOLD = "\u001b[1m";

export function wrapLine(line: string, width: number): string[] {
  const characters = Array.from(line);
  const safeWidth = Math.max(1, width);
  if (characters.length === 0) return [""];
  const result: string[] = [];
  for (let offset = 0; offset < characters.length; offset += safeWidth) {
    result.push(characters.slice(offset, offset + safeWidth).join(""));
  }
  return result;
}

// A time from the watcher's state file as HH:MM in local time.
export function clockTime(iso: string): string {
  const date = new Date(iso);
  return `${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`;
}

export function oneLine(text: string): string {
  return printable(text).replace(/\s+/g, " ").trim();
}

// Errors are shown on one header line, so line breaks in a command's output
// must not break the screen layout.
export function errorMessage(error: unknown): string {
  return (error instanceof Error ? error.message : String(error)).replace(/\s+/g, " ").trim();
}
