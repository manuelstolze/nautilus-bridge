import { spawn } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { CommandResult, JsonRecord } from "../../shared/types.ts";
import type { RepositoryContents, RepositoryReadResult } from "./checks.ts";

const ROOT_FILES = [
  "README.md",
  "CONTRIBUTING.md",
  "AGENTS.md",
  "CLAUDE.md",
  "GLOSSARY.md",
  "GLOSSARY-MAP.md",
  "CONSTITUTION.md",
] as const;
const TIMEOUT_MS = 60_000;
export const MAX_CONCURRENT_REPOSITORIES = 4;

export type GitOptions = { cwd?: string; timeoutMs: number; env: NodeJS.ProcessEnv };
export type GitRunner = (command: string, args: string[], options: GitOptions) => Promise<CommandResult>;
export type ReaderDependencies = {
  git?: GitRunner;
  temporaryDirectory?: string;
  environment?: NodeJS.ProcessEnv;
};

function runCommand(command: string, args: string[], options: GitOptions): Promise<CommandResult> {
  return new Promise((resolve) => {
    let stdout = "";
    let stderr = "";
    let finished = false;
    let timedOut = false;
    let killTimer: NodeJS.Timeout | undefined;
    const child = spawn(command, args, { cwd: options.cwd, env: options.env, stdio: ["ignore", "pipe", "pipe"] });
    const timeoutTimer = setTimeout(() => {
      timedOut = true;
      stderr += `Git timed out after ${options.timeoutMs} ms`;
      child.kill("SIGTERM");
      killTimer = setTimeout(() => child.kill("SIGKILL"), 1_000);
    }, options.timeoutMs);
    const complete = (result: CommandResult): void => {
      if (finished) return;
      finished = true;
      clearTimeout(timeoutTimer);
      if (killTimer) clearTimeout(killTimer);
      resolve(result);
    };

    child.stdout.on("data", (chunk: Buffer) => { stdout += chunk.toString("utf8"); });
    child.stderr.on("data", (chunk: Buffer) => { stderr += chunk.toString("utf8"); });
    child.on("error", (error) => complete({ code: 1, stdout, stderr: `${stderr}${error.message}` }));
    child.on("close", (code) => complete({ code: timedOut ? 1 : code ?? 1, stdout, stderr }));
  });
}

function gitEnvironment(environment: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  return {
    ...environment,
    GIT_TERMINAL_PROMPT: "0",
    GIT_SSH_COMMAND: "ssh -o BatchMode=yes",
  };
}

function failureReason(result: CommandResult): string {
  return (result.stderr || result.stdout).trim() || `Git exited with code ${result.code}`;
}

function withinDeadline(git: GitRunner, deadline: number): GitRunner {
  return (command, args, options) => git(command, args, {
    ...options,
    timeoutMs: Math.max(1, Math.min(options.timeoutMs, deadline - Date.now())),
  });
}

function blobNames(output: string): string[] {
  return output.split("\0").filter(Boolean).flatMap((entry) => {
    const separator = entry.indexOf("\t");
    if (separator < 0) return [];
    const type = entry.slice(0, separator).trim().split(/\s+/)[1];
    return type === "blob" ? [entry.slice(separator + 1)] : [];
  });
}

async function readContents(
  ref: string,
  gitArgs: (args: string[]) => string[],
  options: GitOptions,
  git: GitRunner,
): Promise<RepositoryContents> {
  const root = await git("git", gitArgs(["ls-tree", "-z", ref, "--", ...ROOT_FILES]), options);
  if (root.code !== 0) throw new Error(failureReason(root));
  const adr = await git("git", gitArgs(["ls-tree", "-r", "-z", "--name-only", ref, "--", "docs/adr/"]), options);
  if (adr.code !== 0) throw new Error(failureReason(adr));

  const files = new Map<string, string>();
  for (const path of blobNames(root.stdout)) {
    const content = await git("git", gitArgs(["cat-file", "-p", `${ref}:${path}`]), options);
    if (content.code !== 0) throw new Error(failureReason(content));
    files.set(path, content.stdout);
  }
  const adrFiles = adr.stdout.split("\0").filter(Boolean);
  return { files, adrFiles };
}

function notChecked(reason: string): RepositoryReadResult {
  return { kind: "not checked", reason };
}

function checkFailed(reason: string): RepositoryReadResult {
  return { kind: "check failed", reason };
}

export async function readRepository(entry: JsonRecord, dependencies: ReaderDependencies = {}): Promise<RepositoryReadResult> {
  const git = dependencies.git ?? runCommand;
  const environment = gitEnvironment(dependencies.environment ?? process.env);
  const remote = typeof entry.remote === "string" && entry.remote.trim() ? entry.remote.trim() : undefined;

  if (remote) {
    const deadline = Date.now() + TIMEOUT_MS;
    const boundedGit = withinDeadline(git, deadline);
    let temporaryRoot: string | undefined;
    let result: RepositoryReadResult = checkFailed("Could not read repository");
    try {
      temporaryRoot = await mkdtemp(join(dependencies.temporaryDirectory ?? tmpdir(), "bridge-readiness-"));
      const clonePath = join(temporaryRoot, "repository");
      const args = ["clone", "--depth", "1", "--filter=blob:none", "--no-checkout", "--single-branch"];
      const defaultBranch = typeof entry["default-branch"] === "string" && entry["default-branch"].trim()
        ? entry["default-branch"].trim()
        : undefined;
      if (defaultBranch) args.push("--branch", defaultBranch);
      args.push(remote, clonePath);
      const cloned = await boundedGit("git", args, { timeoutMs: TIMEOUT_MS, env: environment });
      if (cloned.code !== 0) {
        result = checkFailed(failureReason(cloned));
      } else {
        const contents = await readContents("HEAD", (commandArgs) => commandArgs, {
          cwd: clonePath,
          timeoutMs: TIMEOUT_MS,
          env: environment,
        }, boundedGit);
        result = { kind: "read", contents };
      }
    } catch (error) {
      result = checkFailed(error instanceof Error ? error.message : String(error));
    } finally {
      if (temporaryRoot) {
        try {
          await rm(temporaryRoot, { recursive: true, force: true });
        } catch (error) {
          result = checkFailed(`Could not remove temporary clone: ${error instanceof Error ? error.message : String(error)}`);
        }
      }
    }
    return result;
  }

  if (entry.local_path_status !== "ok" || typeof entry.local_path !== "string" || !entry.local_path.trim()) {
    return notChecked("no usable local path in Charts");
  }
  const defaultBranch = typeof entry["default-branch"] === "string" && entry["default-branch"].trim()
    ? entry["default-branch"].trim()
    : undefined;
  if (!defaultBranch) return notChecked("no default branch in Charts");

  try {
    const localPath = entry.local_path.trim();
    const ref = `refs/heads/${defaultBranch}`;
    const boundedGit = withinDeadline(git, Date.now() + TIMEOUT_MS);
    const contents = await readContents(ref, (args) => ["-C", localPath, ...args], {
      timeoutMs: TIMEOUT_MS,
      env: environment,
    }, boundedGit);
    return { kind: "read", contents };
  } catch (error) {
    return checkFailed(error instanceof Error ? error.message : String(error));
  }
}

export async function readRepositories(
  entries: readonly JsonRecord[],
  dependencies: ReaderDependencies = {},
): Promise<RepositoryReadResult[]> {
  const results = new Array<RepositoryReadResult>(entries.length);
  let next = 0;
  const workerCount = Math.min(MAX_CONCURRENT_REPOSITORIES, entries.length);
  await Promise.all(Array.from({ length: workerCount }, async () => {
    while (true) {
      const index = next;
      next += 1;
      if (index >= entries.length) return;
      results[index] = await readRepository(entries[index], dependencies);
    }
  }));
  return results;
}
