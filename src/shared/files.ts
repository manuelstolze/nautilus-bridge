// Whether an error from a file-system call means the file or folder is
// missing (`ENOENT`). Anything else, such as `EACCES` or `EISDIR`, is not.
export function isMissingFile(error: unknown): boolean {
  return typeof error === "object" && error !== null && "code" in error && error.code === "ENOENT";
}
