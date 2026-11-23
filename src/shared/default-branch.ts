import type { JsonRecord, Runner } from "./types.ts";

// The credentials in a remote URL must not appear in an error message.
export function gitError(result: ReturnType<Runner["run"]>): string {
  const output = result.stderr.trim() || result.stdout.trim();
  return output
    ? output.replace(/([a-z][a-z0-9+.-]*:\/\/)[^/@\s'"]*@/gi, "$1")
    : `Git exited with code ${result.code}`;
}

// Charts names the default branch when it provides a non-empty value. Git's
// remote HEAD is the fallback; `main` is used when neither source is set.
export function defaultBranchOf(runner: Runner, repositoryPath: string, chartEntry?: JsonRecord): string {
  for (const value of [chartEntry?.default_branch, chartEntry?.["default-branch"]]) {
    if (typeof value === "string" && value.trim()) return value.trim();
  }
  const head = runner.run("git", ["-C", repositoryPath, "symbolic-ref", "--short", "refs/remotes/origin/HEAD"]);
  const branch = head.code === 0 ? head.stdout.trim().replace(/^origin\//, "") : "";
  return branch || "main";
}
