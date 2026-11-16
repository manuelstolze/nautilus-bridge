import { readFileSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import { record } from "./json.ts";
import { moduleCommand } from "./modules.ts";
import type { JsonRecord, Runner } from "./types.ts";

// Reads `key: value` lines between the first two `---` lines of a document.
export function readFrontmatter(path: string): Record<string, string> | undefined {
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch {
    return undefined;
  }
  const lines = text.split(/\r?\n/);
  if (lines[0]?.trim() !== "---") return {};
  const fields: Record<string, string> = {};
  for (const line of lines.slice(1)) {
    if (line.trim() === "---") return fields;
    const match = /^([A-Za-z_][\w-]*):\s*(.*)$/.exec(line);
    if (match) fields[match[1]] = match[2].replace(/\s+#.*$/, "").trim().replace(/^(['"])(.*)\1$/, "$2");
  }
  return {};
}

// Sets `key: value` lines in the frontmatter of a document and keeps every
// other line. A key that is not there yet is added at the end of the block.
export function setFrontmatter(path: string, values: Record<string, string>): void {
  const text = readFileSync(path, "utf8");
  const newline = text.includes("\r\n") ? "\r\n" : "\n";
  const lines = text.split(newline);
  const end = lines.findIndex((line, index) => index > 0 && line.trim() === "---");
  if (lines[0]?.trim() !== "---" || end < 0) throw new Error(`${path} has no frontmatter`);
  const remaining = new Map(Object.entries(values));
  for (let index = 1; index < end; index += 1) {
    const key = /^([A-Za-z_][\w-]*):/.exec(lines[index])?.[1];
    if (key !== undefined && remaining.has(key)) {
      lines[index] = `${key}: ${remaining.get(key)}`;
      remaining.delete(key);
    }
  }
  lines.splice(end, 0, ...[...remaining].map(([key, value]) => `${key}: ${value}`));
  writeFileSync(path, lines.join(newline));
}

// Runs `logbook check --json` and returns its errors, or a message when the
// check could not run or gave no error list.
function logbookErrors(runner: Runner, logbookPath: string): string[] | string {
  const check = moduleCommand(runner, logbookPath, "logbook", ["check", "--json"]);
  if (check.code === 0) return [];
  try {
    const errors = record(JSON.parse(check.stdout))?.errors;
    if (Array.isArray(errors) && errors.length) return errors.map(String);
  } catch {
    // Report the raw output below.
  }
  return (check.stderr || check.stdout).trim() || `exit code ${check.code}`;
}

// Writes frontmatter values to a recorded change's spec.md and commits only
// that file in changes/. Errors the Logbook already had do not count: only an
// error the write adds, or a failing Git command, restores the file and is
// returned.
export function commitSpec(
  runner: Runner,
  logbookPath: string,
  specPath: string,
  values: Record<string, string>,
  message: string,
): string | undefined {
  const changesRoot = join(logbookPath, "changes");
  const file = relative(changesRoot, specPath);
  const before = logbookErrors(runner, logbookPath);
  if (typeof before === "string") return `Logbook check could not run: ${before}.`;
  const original = readFileSync(specPath);
  const restore = (reason: string): string => {
    writeFileSync(specPath, original);
    runner.run("git", ["-C", changesRoot, "reset", "-q", "--", file]);
    return `${reason} spec.md was restored.`;
  };
  try {
    setFrontmatter(specPath, values);
  } catch (error) {
    return restore(`Could not write spec.md: ${error instanceof Error ? error.message : String(error)}.`);
  }
  const after = logbookErrors(runner, logbookPath);
  const added = typeof after === "string" ? [after] : after.filter((error) => !before.includes(error));
  if (added.length) return restore(`Logbook check failed after writing spec.md: ${added.join("; ")}.`);
  for (const args of [["add", "--", file], ["commit", "-q", "-m", message, "--", file]]) {
    const result = runner.run("git", ["-C", changesRoot, ...args]);
    if (result.code !== 0) {
      return restore(`git ${args[0]} failed in ${changesRoot}: ${(result.stderr || result.stdout).trim()}.`);
    }
  }
  return undefined;
}
