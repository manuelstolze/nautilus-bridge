import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export type Result = { ok: true } | { ok: false; error: string };

// Reads a page's text, or undefined when there is no such page.
export function readPage(dir: string, slug: string): string | undefined {
  const file = pageFile(dir, slug);
  return existsSync(file) ? readFileSync(file, "utf8") : undefined;
}

// Writes a page in place; see ADR 0003.
export function writePage(dir: string, slug: string, text: string): void {
  writeFileSync(pageFile(dir, slug), text);
}

function pageFile(dir: string, slug: string): string {
  return join(dir, "pages", `${slug}.md`);
}
