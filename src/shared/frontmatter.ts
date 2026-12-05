import { readFileSync } from "node:fs";
import { isMissingFile } from "./files.ts";

// Reads `key: value` lines between the first two `---` lines of a document.
// A missing document gives undefined; any other read failure is thrown.
export function readFrontmatter(path: string): Record<string, string> | undefined {
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch (error) {
    if (isMissingFile(error)) return undefined;
    throw error;
  }
  const lines = text.split(/\r?\n/);
  if (lines[0]?.trim() !== "---") return {};
  const fields: Record<string, string> = {};
  for (const line of lines.slice(1)) {
    if (line.trim() === "---") return fields;
    const match = /^([A-Za-z_][\w-]*):\s*(.*)$/.exec(line);
    if (match)
      fields[match[1]] = match[2]
        .replace(/\s+#.*$/, "")
        .trim()
        .replace(/^(['"])(.*)\1$/, "$2");
  }
  return {};
}
