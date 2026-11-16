import { lstatSync } from "node:fs";
import { isAbsolute, join, relative, resolve, sep } from "node:path";

export function safeRelativePath(value: unknown): value is string {
  if (typeof value !== "string" || value.length === 0 || isAbsolute(value)) return false;
  const parts = value.replaceAll("\\", "/").split("/");
  return parts.every((part) => part !== ".." && part !== ".");
}

export function pathIsWithin(root: string, path: string): boolean {
  const rel = relative(resolve(root), resolve(path));
  return rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
}

// Another user can write to a shared /tmp, so every folder and document of an
// unrecorded change must be the current user's own and must not be a link.
export function unsafeUnrecordedPath(temporaryRoot: string, changePath: string): string | undefined {
  const parts = relative(temporaryRoot, changePath).split(sep);
  const paths = [temporaryRoot, ...parts.map((_, index) => join(temporaryRoot, ...parts.slice(0, index + 1)))];
  paths.push(...["spec", "plan", "tasks"].map((name) => join(changePath, `${name}.md`)));
  const user = process.getuid?.();
  for (const path of paths) {
    let info;
    try {
      info = lstatSync(path);
    } catch {
      continue;
    }
    if (info.isSymbolicLink()) return `${path} is a link`;
    if (user !== undefined && info.uid !== user) return `${path} belongs to another user`;
  }
  return undefined;
}
