import { git } from "./git.ts";
import { notePath, readNote, writeNote } from "./store.ts";

export type Result = { ok: true; unchanged?: boolean } | { ok: false; error: string };

// Adds a draft note and commits it.
export function add(dir: string, id: string, body: string): Result {
  if (readNote(dir, id)) return { ok: false, error: `note ${id} already exists` };
  writeNote(dir, { id, status: "draft", body });
  const staged = git(dir, ["add", "--", notePath(id)]);
  if (!staged.ok) return { ok: false, error: staged.error };
  const committed = git(dir, ["commit", "-m", `add ${id}`]);
  if (!committed.ok) return { ok: false, error: committed.error };
  return { ok: true };
}
