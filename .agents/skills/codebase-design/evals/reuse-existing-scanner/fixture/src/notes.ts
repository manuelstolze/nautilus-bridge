import { parseSections } from "./sections.ts";

// Returns the headings of a note, for the table of contents.
export function headings(text: string): string[] {
  return parseSections(text).map((section) => section.heading);
}
