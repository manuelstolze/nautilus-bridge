import { mkdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { isMissingFile } from "../../shared/files.ts";
import { readSettings } from "../../shared/settings.ts";
import type { Environment, Runner } from "../../shared/types.ts";
import {
  mainCheckoutPath,
  type ClaudeTrustFiles,
  type ClaudeTrustResult,
  type ClaudeTrust,
  type TrustStep,
} from "./claude-trust.ts";

// Copilot's folder trust follows the Claude trust rules of ADR 0042: the same
// trustRepository opt-in, the same moments, the same atomic write with a
// read-back, and a warning when it fails. Copilot keeps the trusted folders in
// the `trustedFolders` array of `config.json` in its home folder, a JSON file
// with comments that Copilot manages itself, so the write changes only that
// array and leaves every other key and comment as it was (ADR 0049).

// The file operations are those of the Claude trust, here on Copilot's file.
export type CopilotTrustFiles = ClaudeTrustFiles;
export type CopilotTrust = ClaudeTrust;

export function copilotTrustFor(environment: Environment, home: string): CopilotTrust {
  return { settings: () => readSettings(environment, home), files: copilotTrustFiles(environment, home) };
}

// Records Copilot's trust for the repository's main checkout before Copilot
// starts, when the trustRepository setting is on. With it off, the Copilot
// file is neither read nor written. A failure is a warning: the start goes
// on, and a Copilot that then asks stops as it would without the setting.
export function trustBeforeCopilot(runner: Runner, repositoryPath: string, trust: CopilotTrust): TrustStep {
  const { settings, warnings } = trust.settings();
  if (!settings.trustRepository) return { warnings };
  const repository = mainCheckoutPath(runner, repositoryPath);
  if (!repository) {
    const failure = `could not record Copilot's trust for ${repositoryPath}: it is not in a Git repository`;
    return { failure, warnings: [...warnings, failure] };
  }
  return trustStep(repository, recordCopilotTrust(repository, trust.files), warnings);
}

// trustBeforeCopilot for a folder outside Git, such as the deck. Copilot keys
// trust by path, so the folder's real path is recorded.
export function trustFolderBeforeCopilot(folder: string, trust: CopilotTrust): TrustStep {
  const { settings, warnings } = trust.settings();
  if (!settings.trustRepository) return { warnings };
  let path: string;
  try {
    path = realpathSync(folder);
  } catch (error) {
    const failure = `could not record Copilot's trust for ${folder}: cannot resolve ${folder}: ${errorText(error)}`;
    return { failure, warnings: [...warnings, failure] };
  }
  return trustStep(path, recordCopilotTrust(path, trust.files), warnings);
}

export function copilotTrustFiles(environment: Environment, home = homedir()): CopilotTrustFiles {
  const copilotHome = environment.COPILOT_HOME || join(home, ".copilot");
  return {
    path: join(copilotHome, "config.json"),
    read: (path) => readFileSync(path, "utf8"),
    write: (path, content) => {
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, content, { mode: 0o600 });
    },
    rename: (from, to) => renameSync(from, to),
    remove: (path) => rmSync(path, { force: true }),
  };
}

// Adds a folder to `trustedFolders` in Copilot's config.json. Nothing is
// written when the folder is already listed. Running Copilot sessions write the
// same file, so it is read again just before the change, written through a
// temporary file and a rename, and read back. A failure is returned, never
// thrown.
export function recordCopilotTrust(path: string, files: CopilotTrustFiles): ClaudeTrustResult {
  const before = readConfig(files);
  if (!before.ok) return { result: "failed", reason: before.reason };
  if (before.folders.includes(path)) return { result: "already" };

  const current = readConfig(files);
  if (!current.ok) return { result: "failed", reason: current.reason };
  if (current.folders.includes(path)) return { result: "already" };
  const next = withFolder(current.text, path);

  const temporary = `${files.path}.${process.pid}.tmp`;
  try {
    files.write(temporary, next);
    files.rename(temporary, files.path);
  } catch (error) {
    removeQuietly(files, temporary);
    return { result: "failed", reason: `cannot write ${files.path}: ${errorText(error)}` };
  }

  const after = readConfig(files);
  if (!after.ok) return { result: "failed", reason: `cannot verify ${files.path}: ${after.reason}` };
  if (!after.folders.includes(path)) {
    return { result: "failed", reason: `${files.path} does not list the folder after the write` };
  }
  return { result: "written" };
}

function trustStep(folder: string, recorded: ClaudeTrustResult, warnings: string[]): TrustStep {
  if (recorded.result === "written") return { trusted: folder, warnings };
  if (recorded.result === "already") return { warnings };
  const failure = `could not record Copilot's trust for ${folder}: ${recorded.reason}`;
  return { failure, warnings: [...warnings, failure] };
}

type Config = { ok: true; text: string; folders: string[] } | { ok: false; reason: string };

// A missing file reads as an empty one, so the write creates it with only the
// trusted folder.
function readConfig(files: CopilotTrustFiles): Config {
  let text: string;
  try {
    text = files.read(files.path);
  } catch (error) {
    if (isMissingFile(error)) return { ok: true, text: "", folders: [] };
    return { ok: false, reason: `cannot read ${files.path}: ${errorText(error)}` };
  }
  if (text.trim() === "") return { ok: true, text, folders: [] };
  const parsed = parseObject(text);
  if (!parsed.ok) return { ok: false, reason: `${files.path} ${parsed.reason}` };
  const member = parsed.members.find((item) => item.key === "trustedFolders");
  if (!member) return { ok: true, text, folders: [] };
  if (member.value.kind !== "array") return { ok: false, reason: `"trustedFolders" in ${files.path} is not an array` };
  const folders = member.value.elements.flatMap((element) => (element.kind === "string" ? [element.text] : []));
  return { ok: true, text, folders };
}

// The file's text with the folder added to `trustedFolders`; every other key,
// value, and comment stays as it was.
function withFolder(text: string, path: string): string {
  const entry = JSON.stringify(path);
  if (text.trim() === "") return `{\n  "trustedFolders": [${entry}]\n}\n`;
  const parsed = parseObject(text);
  if (!parsed.ok) throw new Error(parsed.reason);
  const member = parsed.members.find((item) => item.key === "trustedFolders");
  if (member && member.value.kind === "array") {
    const { elements, open, close } = member.value;
    if (elements.length === 0) return `${text.slice(0, open + 1)}${entry}${text.slice(close)}`;
    const last = elements[elements.length - 1];
    const between = text.slice(open, last.start);
    const separator = between.includes("\n") ? `,\n${/([ \t]*)$/.exec(between)?.[1] ?? ""}` : ", ";
    return `${text.slice(0, last.end)}${separator}${entry}${text.slice(last.end)}`;
  }
  const last = parsed.members[parsed.members.length - 1];
  if (!last) return `${text.slice(0, parsed.open + 1)}\n  "trustedFolders": [${entry}]\n${text.slice(parsed.close)}`;
  return `${text.slice(0, last.value.end)},\n  "trustedFolders": [${entry}]${text.slice(last.value.end)}`;
}

type Node =
  | { kind: "string"; text: string; start: number; end: number }
  | { kind: "array"; elements: Node[]; open: number; close: number; start: number; end: number }
  | { kind: "other"; start: number; end: number };
type ObjectMember = { key: string; value: Node };
type ParsedObject = { ok: true; members: ObjectMember[]; open: number; close: number } | { ok: false; reason: string };

// A parser for JSON with comments and trailing commas, which is what Copilot
// writes. It reads only the top-level object and the strings and arrays that
// the trust needs, and records where each one starts and ends in the text.
function parseObject(text: string): ParsedObject {
  try {
    const reader = new Reader(text);
    reader.skip();
    const open = reader.position;
    if (text[open] !== "{") return { ok: false, reason: "does not hold a JSON object" };
    reader.position += 1;
    const members: ObjectMember[] = [];
    while (true) {
      reader.skip();
      if (text[reader.position] === "}") break;
      const key = reader.value();
      if (key.kind !== "string") throw new Error("a key is not a string");
      reader.skip();
      if (text[reader.position] !== ":") throw new Error("a key has no value");
      reader.position += 1;
      reader.skip();
      members.push({ key: key.text, value: reader.value() });
      reader.skip();
      if (text[reader.position] === ",") reader.position += 1;
      else if (text[reader.position] !== "}") throw new Error("expected a comma or a closing brace");
    }
    const close = reader.position;
    reader.position += 1;
    reader.skip();
    if (reader.position < text.length) throw new Error("has text after the object");
    return { ok: true, members, open, close };
  } catch (error) {
    return { ok: false, reason: `is not valid JSON with comments (${errorText(error)})` };
  }
}

class Reader {
  position = 0;
  readonly #text: string;

  constructor(text: string) {
    this.#text = text;
  }

  // Skips white space and both kinds of comment.
  skip(): void {
    const text = this.#text;
    while (this.position < text.length) {
      const character = text[this.position];
      if (/\s/.test(character)) this.position += 1;
      else if (text.startsWith("//", this.position)) {
        const end = text.indexOf("\n", this.position);
        this.position = end === -1 ? text.length : end + 1;
      } else if (text.startsWith("/*", this.position)) {
        const end = text.indexOf("*/", this.position + 2);
        if (end === -1) throw new Error("a comment is not closed");
        this.position = end + 2;
      } else break;
    }
  }

  value(): Node {
    const text = this.#text;
    const start = this.position;
    const character = text[start];
    if (character === '"') return this.string();
    if (character === "[") return this.array();
    if (character === "{") return this.skipObject();
    const match = /^(?:-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?|true|false|null)/.exec(text.slice(start));
    if (!match) throw new Error(`unexpected text at ${start}`);
    this.position = start + match[0].length;
    return { kind: "other", start, end: this.position };
  }

  private string(): Node {
    const start = this.position;
    let index = start + 1;
    while (index < this.#text.length && this.#text[index] !== '"') index += this.#text[index] === "\\" ? 2 : 1;
    if (index >= this.#text.length) throw new Error("a string is not closed");
    this.position = index + 1;
    const raw = this.#text.slice(start, this.position);
    return { kind: "string", text: JSON.parse(raw) as string, start, end: this.position };
  }

  private array(): Node {
    const open = this.position;
    this.position += 1;
    const elements: Node[] = [];
    while (true) {
      this.skip();
      if (this.#text[this.position] === "]") break;
      elements.push(this.value());
      this.skip();
      if (this.#text[this.position] === ",") this.position += 1;
      else if (this.#text[this.position] !== "]") throw new Error("expected a comma or a closing bracket");
    }
    const close = this.position;
    this.position += 1;
    return { kind: "array", elements, open, close, start: open, end: this.position };
  }

  // A nested object is skipped as a whole; the trust never reads inside one.
  private skipObject(): Node {
    const start = this.position;
    this.position += 1;
    while (true) {
      this.skip();
      if (this.#text[this.position] === "}") break;
      this.value();
      this.skip();
      if (this.#text[this.position] === ":" || this.#text[this.position] === ",") this.position += 1;
      else if (this.#text[this.position] !== "}") throw new Error("expected a colon, a comma, or a closing brace");
    }
    this.position += 1;
    return { kind: "other", start, end: this.position };
  }
}

function removeQuietly(files: CopilotTrustFiles, path: string): void {
  try {
    files.remove(path);
  } catch {
    // Keep the write or rename error as the reason.
  }
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
