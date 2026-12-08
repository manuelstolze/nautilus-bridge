import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  mainCheckoutPath,
  recordClaudeTrust,
  recordFolderTrust,
  type ClaudeTrustFiles,
} from "../../../src/stations/helm/claude-trust.ts";
import type { Runner } from "../../../src/shared/types.ts";

const CLAUDE_FILE = "/home/me/.claude.json";
const REPOSITORY = "/work/repository";

type MemoryFiles = ClaudeTrustFiles & { contents: Map<string, string>; writes: string[] };

function memoryFiles(initial?: unknown, overrides: Partial<ClaudeTrustFiles> = {}): MemoryFiles {
  const contents = new Map<string, string>();
  if (initial !== undefined) contents.set(CLAUDE_FILE, typeof initial === "string" ? initial : JSON.stringify(initial));
  const writes: string[] = [];
  return {
    contents,
    writes,
    path: CLAUDE_FILE,
    read(path) {
      const content = contents.get(path);
      if (content === undefined) throw Object.assign(new Error(`ENOENT: ${path}`), { code: "ENOENT" });
      return content;
    },
    write(path, content) {
      writes.push(path);
      contents.set(path, content);
    },
    rename(from, to) {
      const content = contents.get(from);
      if (content === undefined) throw new Error(`no ${from}`);
      contents.delete(from);
      contents.set(to, content);
    },
    remove(path) {
      contents.delete(path);
    },
    ...overrides,
  };
}

function stored(files: MemoryFiles): unknown {
  return JSON.parse(files.contents.get(CLAUDE_FILE) ?? "null");
}

function temporaryFiles(files: MemoryFiles): string[] {
  return [...files.contents.keys()].filter((path) => path.endsWith(".tmp"));
}

test("nothing is written when the trust flag is already true", () => {
  const files = memoryFiles({ projects: { [REPOSITORY]: { hasTrustDialogAccepted: true } } });
  assert.deepEqual(recordClaudeTrust(REPOSITORY, files), { result: "already" });
  assert.deepEqual(files.writes, []);
});

test("a write sets only the trust flag and keeps every other key and value", () => {
  const original = {
    numStartups: 42,
    userID: "abc",
    nested: { list: [1, 2, { deep: true }] },
    projects: {
      "/other": { hasTrustDialogAccepted: true, allowedTools: ["Bash"] },
      [REPOSITORY]: { hasTrustDialogAccepted: false, history: ["one"], lastCost: 1.5 },
    },
  };
  const files = memoryFiles(original);
  assert.deepEqual(recordClaudeTrust(REPOSITORY, files), { result: "written" });
  const expected = structuredClone(original);
  expected.projects[REPOSITORY].hasTrustDialogAccepted = true;
  assert.deepEqual(stored(files), expected);
  assert.deepEqual(temporaryFiles(files), []);
});

test("a project missing from the file gets an entry with only the trust flag", () => {
  const files = memoryFiles({ theme: "dark" });
  assert.deepEqual(recordClaudeTrust(REPOSITORY, files), { result: "written" });
  assert.deepEqual(stored(files), { theme: "dark", projects: { [REPOSITORY]: { hasTrustDialogAccepted: true } } });
});

test("a missing Claude file is created with only the trust entry", () => {
  const files = memoryFiles();
  assert.deepEqual(recordClaudeTrust(REPOSITORY, files), { result: "written" });
  assert.deepEqual(stored(files), { projects: { [REPOSITORY]: { hasTrustDialogAccepted: true } } });
  assert.deepEqual(temporaryFiles(files), []);
});

test("the file is read again just before the write, so a change in between is kept", () => {
  let reads = 0;
  const files: MemoryFiles = memoryFiles({ projects: {} });
  const read = files.read;
  files.read = (path) => {
    reads += 1;
    // A running Claude session writes the file between the check and the write.
    if (reads === 2) files.contents.set(CLAUDE_FILE, JSON.stringify({ projects: {}, fromClaude: 1 }));
    return read(path);
  };
  assert.deepEqual(recordClaudeTrust(REPOSITORY, files), { result: "written" });
  assert.deepEqual(stored(files), { projects: { [REPOSITORY]: { hasTrustDialogAccepted: true } }, fromClaude: 1 });
});

test("a failing write returns a failure with a reason, leaves no temporary file, and does not throw", () => {
  const files = memoryFiles({ projects: {} });
  files.rename = () => {
    throw new Error("EACCES: permission denied");
  };
  const result = recordClaudeTrust(REPOSITORY, files);
  assert.equal(result.result, "failed");
  assert.ok(result.result === "failed");
  assert.match(result.reason, /cannot write .*\.claude\.json: EACCES/);
  assert.deepEqual(temporaryFiles(files), []);
  assert.deepEqual(stored(files), { projects: {} });
});

test("a failed read-back returns a failure with a reason", () => {
  const files = memoryFiles({ projects: {} });
  const rename = files.rename;
  files.rename = (from, to) => {
    rename(from, to);
    // Another writer drops the key right after the rename.
    files.contents.set(CLAUDE_FILE, JSON.stringify({ projects: {} }));
  };
  const result = recordClaudeTrust(REPOSITORY, files);
  assert.ok(result.result === "failed");
  assert.match(result.reason, /does not hold the trust flag/);
});

test("an unreadable or invalid Claude file returns a failure and is not written", () => {
  for (const content of ["{not json", "[]", JSON.stringify({ projects: [] })]) {
    const files = memoryFiles(content);
    const result = recordClaudeTrust(REPOSITORY, files);
    assert.equal(result.result, "failed", content);
    assert.deepEqual(files.writes, [], content);
  }
  const unreadable = memoryFiles(undefined, {
    read: () => {
      throw Object.assign(new Error("EACCES"), { code: "EACCES" });
    },
  });
  assert.equal(recordClaudeTrust(REPOSITORY, unreadable).result, "failed");
});

test("a linked worktree resolves to its main checkout", () => {
  const calls: string[][] = [];
  const runner: Runner = {
    run(command, args) {
      calls.push([command, ...args]);
      if (args[1] === "/worktrees/repository/feat-x") return { code: 0, stdout: `${REPOSITORY}/.git\n`, stderr: "" };
      if (args[1] === REPOSITORY) return { code: 0, stdout: `${REPOSITORY}/.git\n`, stderr: "" };
      return { code: 128, stdout: "", stderr: "fatal: not a git repository" };
    },
  };
  assert.equal(mainCheckoutPath(runner, "/worktrees/repository/feat-x"), REPOSITORY);
  assert.equal(mainCheckoutPath(runner, REPOSITORY), REPOSITORY);
  assert.equal(mainCheckoutPath(runner, "/not-git"), undefined);
  assert.deepEqual(calls[0], [
    "git",
    "-C",
    "/worktrees/repository/feat-x",
    "rev-parse",
    "--path-format=absolute",
    "--git-common-dir",
  ]);
});

// recordFolderTrust takes no runner, so it cannot start Git.
test("a folder outside Git is trusted under its real path, also through a symlink, keeping other entries", () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "bridge-folder-trust-")));
  try {
    const folder = join(root, "deck");
    mkdirSync(folder);
    const link = join(root, "link");
    symlinkSync(folder, link);
    const files = memoryFiles({ projects: { "/other": { hasTrustDialogAccepted: true } } });
    assert.deepEqual(recordFolderTrust(link, files), { result: "written" });
    assert.deepEqual(stored(files), {
      projects: { "/other": { hasTrustDialogAccepted: true }, [folder]: { hasTrustDialogAccepted: true } },
    });
    assert.deepEqual(recordFolderTrust(folder, files), { result: "already" });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a missing folder is a trust failure and writes nothing", () => {
  const files = memoryFiles({ projects: {} });
  assert.equal(recordFolderTrust("/missing-bridge-deck", files).result, "failed");
  assert.deepEqual(files.writes, []);
});
