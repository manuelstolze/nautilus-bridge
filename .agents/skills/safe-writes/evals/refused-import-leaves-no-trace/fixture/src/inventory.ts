import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export type Part = { id: string; name: string; needs: string[] };
export type ImportResult = { ok: true } | { ok: false; problems: string[] };

// Each part is one JSON file in parts/, named by its id.
export function partFile(dir: string, id: string): string {
  return join(dir, "parts", `${id}.json`);
}

export function listParts(dir: string): Part[] {
  const folder = join(dir, "parts");
  if (!existsSync(folder)) return [];
  return readdirSync(folder)
    .filter((file) => file.endsWith(".json"))
    .sort()
    .map((file) => JSON.parse(readFileSync(join(folder, file), "utf8")) as Part);
}

export function writePart(dir: string, part: Part): void {
  mkdirSync(join(dir, "parts"), { recursive: true });
  writeFileSync(partFile(dir, part.id), `${JSON.stringify(part, null, 2)}\n`);
}
