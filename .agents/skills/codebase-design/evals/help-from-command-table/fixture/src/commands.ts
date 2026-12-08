import { NOTES } from "./store.ts";

export type Command = { name: string; summary: string; run: () => string };

export const COMMANDS: Command[] = [
  { name: "list", summary: "List all notes", run: () => NOTES.join("\n") },
  { name: "first", summary: "Show the first note", run: () => NOTES[0] ?? "" },
];
