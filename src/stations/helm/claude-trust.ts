import { readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { isMissingFile } from "../../shared/files.ts";
import { readSettings, type SettingsRead } from "../../shared/settings.ts";
import type { Environment, Runner } from "../../shared/types.ts";

// The file operations of one trust write. The real ones act on
// ~/.claude.json; tests pass an in-memory set.
export type ClaudeTrustFiles = {
  path: string;
  // Throws an error with code ENOENT when the file is missing.
  read(path: string): string;
  write(path: string, content: string): void;
  rename(from: string, to: string): void;
  remove(path: string): void;
};

export type ClaudeTrustResult = { result: "written" } | { result: "already" } | { result: "failed"; reason: string };

// What a Claude start needs to record trust: the settings, read only when a
// start asks, and the Claude file.
export type ClaudeTrust = { settings: () => SettingsRead; files: ClaudeTrustFiles };

// The outcome of the trust step before a Claude start: the trusted folder
// when the flag was written, a warning when the write failed, and the
// settings file's warnings.
export type TrustStep = { trusted?: string; failure?: string; warnings: string[] };

export function claudeTrustFor(environment: Environment, home: string): ClaudeTrust {
  return { settings: () => readSettings(environment, home), files: claudeTrustFiles(home) };
}

// Records Claude's trust for the repository's main checkout before Claude
// starts, when the trustRepository setting is on. With it off, the Claude
// file is neither read nor written. A failure is a warning: the start goes
// on, and a Claude that then asks stops as it would without the setting.
export function trustBeforeClaude(runner: Runner, repositoryPath: string, trust: ClaudeTrust): TrustStep {
  const { settings, warnings } = trust.settings();
  if (!settings.trustRepository) return { warnings };
  const repository = mainCheckoutPath(runner, repositoryPath);
  if (!repository) {
    const failure = `could not record Claude's trust for ${repositoryPath}: it is not in a Git repository`;
    return { failure, warnings: [...warnings, failure] };
  }
  const recorded = recordClaudeTrust(repository, trust.files);
  if (recorded.result === "written") return { trusted: repository, warnings };
  if (recorded.result === "already") return { warnings };
  const failure = `could not record Claude's trust for ${repository}: ${recorded.reason}`;
  return { failure, warnings: [...warnings, failure] };
}

// trustBeforeClaude for a folder outside Git, such as the deck.
export function trustFolderBeforeClaude(folder: string, trust: ClaudeTrust): TrustStep {
  const { settings, warnings } = trust.settings();
  if (!settings.trustRepository) return { warnings };
  const recorded = recordFolderTrust(folder, trust.files);
  if (recorded.result === "written") return { trusted: folder, warnings };
  if (recorded.result === "already") return { warnings };
  const failure = `could not record Claude's trust for ${folder}: ${recorded.reason}`;
  return { failure, warnings: [...warnings, failure] };
}

export function claudeTrustFiles(home = homedir()): ClaudeTrustFiles {
  return {
    path: join(home, ".claude.json"),
    read: (path) => readFileSync(path, "utf8"),
    write: (path, content) => writeFileSync(path, content, { mode: 0o600 }),
    rename: (from, to) => renameSync(from, to),
    remove: (path) => rmSync(path, { force: true }),
  };
}

// The main checkout of the Git repository at a path: the parent of its
// common Git folder. A linked worktree resolves to its main checkout, which
// is the folder Claude trusts for every worktree. Undefined outside Git.
export function mainCheckoutPath(runner: Runner, path: string): string | undefined {
  const result = runner.run("git", ["-C", path, "rev-parse", "--path-format=absolute", "--git-common-dir"]);
  const commonDirectory = result.stdout.trim();
  if (result.code !== 0 || !commonDirectory) return undefined;
  const absolute = resolve(path, commonDirectory);
  return basename(absolute) === ".git" ? dirname(absolute) : absolute;
}

// Records Claude's trust for a folder outside Git, such as the deck, under the
// folder's real path: Claude keys trust by path. A failure is returned, never
// thrown.
export function recordFolderTrust(folder: string, files: ClaudeTrustFiles = claudeTrustFiles()): ClaudeTrustResult {
  let path: string;
  try {
    path = realpathSync(folder);
  } catch (error) {
    return { result: "failed", reason: `cannot resolve ${folder}: ${errorText(error)}` };
  }
  return recordClaudeTrust(path, files);
}

// Records Claude's trust for a repository's main checkout in
// projects["<path>"].hasTrustDialogAccepted. Nothing is written when the flag
// is already true. Running Claude sessions write the same file, so it is read
// again just before the change, written through a temporary file and a
// rename, and read back. A failure is returned, never thrown.
export function recordClaudeTrust(path: string, files: ClaudeTrustFiles = claudeTrustFiles()): ClaudeTrustResult {
  const before = readClaudeFile(files);
  if (!before.ok) return { result: "failed", reason: before.reason };
  if (isTrusted(before.value, path)) return { result: "already" };

  const current = readClaudeFile(files);
  if (!current.ok) return { result: "failed", reason: current.reason };
  const next = withTrust(current.value, path);
  if (!next.ok) return { result: "failed", reason: next.reason };

  const temporary = `${files.path}.${process.pid}.tmp`;
  try {
    files.write(temporary, `${JSON.stringify(next.value, null, 2)}\n`);
    files.rename(temporary, files.path);
  } catch (error) {
    removeQuietly(files, temporary);
    return { result: "failed", reason: `cannot write ${files.path}: ${errorText(error)}` };
  }

  const after = readClaudeFile(files);
  if (!after.ok) return { result: "failed", reason: `cannot verify ${files.path}: ${after.reason}` };
  if (!isTrusted(after.value, path)) {
    return { result: "failed", reason: `${files.path} does not hold the trust flag after the write` };
  }
  return { result: "written" };
}

type ClaudeFile = { ok: true; value: Record<string, unknown> } | { ok: false; reason: string };

// A missing file reads as an empty object, so the write creates it with only
// the trust entry.
function readClaudeFile(files: ClaudeTrustFiles): ClaudeFile {
  let content: string;
  try {
    content = files.read(files.path);
  } catch (error) {
    if (isMissingFile(error)) return { ok: true, value: {} };
    return { ok: false, reason: `cannot read ${files.path}: ${errorText(error)}` };
  }
  let value: unknown;
  try {
    value = JSON.parse(content);
  } catch {
    return { ok: false, reason: `${files.path} is not valid JSON` };
  }
  if (!isObject(value)) return { ok: false, reason: `${files.path} does not hold a JSON object` };
  return { ok: true, value };
}

function isTrusted(value: Record<string, unknown>, path: string): boolean {
  const projects = value.projects;
  if (!isObject(projects)) return false;
  const project = projects[path];
  return isObject(project) && project.hasTrustDialogAccepted === true;
}

// The file's object with only the one flag changed; every other key and value
// stays as it was.
function withTrust(
  value: Record<string, unknown>,
  path: string,
): { ok: true; value: Record<string, unknown> } | { ok: false; reason: string } {
  const projects = value.projects ?? {};
  if (!isObject(projects)) return { ok: false, reason: `"projects" in the Claude file is not an object` };
  const project = projects[path] ?? {};
  if (!isObject(project)) return { ok: false, reason: `the Claude project entry for ${path} is not an object` };
  return {
    ok: true,
    value: { ...value, projects: { ...projects, [path]: { ...project, hasTrustDialogAccepted: true } } },
  };
}

function removeQuietly(files: ClaudeTrustFiles, path: string): void {
  try {
    files.remove(path);
  } catch {
    // Keep the write or rename error as the reason.
  }
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
