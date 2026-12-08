import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

export type Status = "draft" | "approved";
export type Note = { id: string; status: Status; body: string };

// The note's path inside the repository.
export function notePath(id: string): string {
  return join("notes", `${id}.md`);
}

export function readNote(dir: string, id: string): Note | undefined {
  const file = join(dir, notePath(id));
  if (!existsSync(file)) return undefined;
  const match = /^---\nstatus: (draft|approved)\n---\n([\s\S]*)$/.exec(readFileSync(file, "utf8"));
  if (!match) throw new Error(`note ${id} has no status`);
  return { id, status: match[1] as Status, body: match[2] };
}

export function writeNote(dir: string, note: Note): void {
  const file = join(dir, notePath(note.id));
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, `---\nstatus: ${note.status}\n---\n${note.body}`);
}
