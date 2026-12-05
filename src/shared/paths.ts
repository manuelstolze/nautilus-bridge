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

// Another user can write to a shared /tmp, so every folder from the
// temporary root down to the path, and every named file in it, must be the
// current user's own and must not be a link. A path that does not exist yet
// is safe. Returns the reason a path is unsafe, or undefined, and throws any
// other failure to check a path.
export function unsafeTemporaryPath(temporaryRoot: string, path: string, files: string[] = []): string | undefined {
  const rel = relative(temporaryRoot, path);
  const parts = rel ? rel.split(sep) : [];
  const paths = [temporaryRoot, ...parts.map((_, index) => join(temporaryRoot, ...parts.slice(0, index + 1)))];
  paths.push(...files.map((name) => join(path, name)));
  const user = process.getuid?.();
  for (const candidate of paths) {
    let info;
    try {
      info = lstatSync(candidate);
    } catch (error) {
      // Missing, under a file, or closed to the user: the caller's own read
      // finds the same and handles it.
      if (["ENOENT", "ENOTDIR", "EACCES"].includes((error as NodeJS.ErrnoException).code ?? "")) continue;
      throw error;
    }
    if (info.isSymbolicLink()) return `${candidate} is a link`;
    if (user !== undefined && info.uid !== user) return `${candidate} belongs to another user`;
  }
  return undefined;
}

// Every folder and document of an unrecorded change must be the current
// user's own and must not be a link.
export function unsafeUnrecordedPath(temporaryRoot: string, changePath: string): string | undefined {
  return unsafeTemporaryPath(temporaryRoot, changePath, ["spec.md", "plan.md", "tasks.md"]);
}
