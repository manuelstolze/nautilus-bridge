import { heading } from "./format.ts";

// The file name for a new note.
export function fileName(title: string): string {
  return `${title}.md`;
}

// The first line of a new note's file.
export function firstLine(title: string): string {
  return heading(title);
}
