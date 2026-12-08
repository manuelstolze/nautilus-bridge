import {
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { isMissingFile } from "./files.ts";

// What a path holds, without following a link at the path itself.
export type EntryKind = "missing" | "link" | "folder" | "file";

// The file system operations of the deck, in one place.
export type DeckFiles = {
  kind(path: string): EntryKind;
  // Follows links.
  isFolder(path: string): boolean;
  // Follows links.
  exists(path: string): boolean;
  // The target text of a link, as stored.
  readLink(path: string): string;
  // Undefined when the file, or the target of a link, is missing.
  read(path: string): string | undefined;
  list(path: string): string[];
  makeFolder(path: string): void;
  // Creates the link, or atomically replaces a file or link at the path.
  link(target: string, path: string): void;
  // Writes through a temporary file and a rename.
  write(path: string, content: string): void;
  // Removes one link or file.
  remove(path: string): void;
};

export const deckFiles: DeckFiles = {
  kind(path) {
    try {
      const stats = lstatSync(path);
      if (stats.isSymbolicLink()) return "link";
      return stats.isDirectory() ? "folder" : "file";
    } catch (error) {
      if (isUnreachable(error)) return "missing";
      throw error;
    }
  },
  isFolder(path) {
    try {
      return statSync(path).isDirectory();
    } catch (error) {
      if (isUnreachable(error)) return false;
      throw error;
    }
  },
  exists(path) {
    try {
      statSync(path);
      return true;
    } catch (error) {
      if (isUnreachable(error)) return false;
      throw error;
    }
  },
  readLink: (path) => readlinkSync(path),
  read(path) {
    try {
      return readFileSync(path, "utf8");
    } catch (error) {
      if (isUnreachable(error)) return undefined;
      throw error;
    }
  },
  list: (path) => readdirSync(path).sort(),
  makeFolder(path) {
    mkdirSync(path, { recursive: true });
  },
  link(target, path) {
    replace(path, (temporary) => symlinkSync(target, temporary));
  },
  write(path, content) {
    replace(path, (temporary) => writeFileSync(temporary, content));
  },
  remove: (path) => rmSync(path, { force: true }),
};

function replace(path: string, create: (temporary: string) => void): void {
  const temporary = `${path}.${process.pid}.tmp`;
  rmSync(temporary, { force: true });
  try {
    create(temporary);
    renameSync(temporary, path);
  } catch (error) {
    try {
      rmSync(temporary, { force: true });
    } catch {
      // Preserve the create or rename error.
    }
    throw error;
  }
}

// Nothing is at the path: it, or a folder on the way to it, is missing or is
// not a folder, or a link on the way loops.
function isUnreachable(error: unknown): boolean {
  if (isMissingFile(error)) return true;
  const code = typeof error === "object" && error !== null && "code" in error ? error.code : undefined;
  return code === "ENOTDIR" || code === "ELOOP";
}
