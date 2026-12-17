import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import type { ClaudeTrustFiles } from "../../../src/stations/helm/claude-trust.ts";
import type { CopilotTrustFiles } from "../../../src/stations/helm/copilot-trust.ts";
import { runTrustCommand } from "../../../src/stations/helm/trust-command.ts";
import type { Runner } from "../../../src/shared/types.ts";

const CLAUDE_FILE = "/home/me/.claude.json";
const COPILOT_FILE = "/home/me/.copilot/config.json";

function memoryFiles(
  initial?: unknown,
  path = CLAUDE_FILE,
): ClaudeTrustFiles & CopilotTrustFiles & { contents: Map<string, string> } {
  const contents = new Map<string, string>();
  if (initial !== undefined) contents.set(path, JSON.stringify(initial));
  return {
    contents,
    path,
    read(path) {
      const content = contents.get(path);
      if (content === undefined) throw Object.assign(new Error("ENOENT"), { code: "ENOENT" });
      return content;
    },
    write: (path, content) => void contents.set(path, content),
    rename(from, to) {
      contents.set(to, contents.get(from) ?? "");
      contents.delete(from);
    },
    remove: (path) => void contents.delete(path),
  };
}

// Real folders, so the path check sees a directory; Git answers through the
// fake runner: `main` is the main checkout and `worktree` a linked worktree.
function withFolders(run: (folders: { main: string; worktree: string; plain: string }, runner: Runner) => void): void {
  const root = mkdtempSync(join(tmpdir(), "bridge-trust-"));
  const folders = { main: root, worktree: mkdtempSync(join(tmpdir(), "bridge-trust-worktree-")), plain: tmpdir() };
  const runner: Runner = {
    run(_command, args) {
      if (args[1] === folders.main || args[1] === folders.worktree) {
        return { code: 0, stdout: `${folders.main}/.git\n`, stderr: "" };
      }
      return { code: 128, stdout: "", stderr: "fatal: not a git repository" };
    },
  };
  try {
    run(folders, runner);
  } finally {
    rmSync(root, { recursive: true, force: true });
    rmSync(folders.worktree, { recursive: true, force: true });
  }
}

function trusted(files: { contents: Map<string, string> }): unknown {
  return (JSON.parse(files.contents.get(CLAUDE_FILE) ?? "{}") as { projects?: unknown }).projects;
}

test("bridge trust writes the trust flag and reports written", () => {
  withFolders(({ main }, runner) => {
    const files = memoryFiles({ theme: "dark" });
    const result = runTrustCommand([main, "--json"], runner, files, memoryFiles(undefined, COPILOT_FILE));
    assert.ok(result.kind === "report");
    assert.equal(result.json, true);
    assert.deepEqual(result.report, {
      ok: true,
      message: `Recorded Claude's trust for ${main}. Recorded Copilot's trust for ${main}.`,
      repository: main,
      result: "written",
      copilot_result: "written",
    });
    assert.deepEqual(trusted(files), { [main]: { hasTrustDialogAccepted: true } });
  });
});

test("bridge trust reports already when the flag is set and writes nothing", () => {
  withFolders(({ main }, runner) => {
    const files = memoryFiles({ projects: { [main]: { hasTrustDialogAccepted: true } } });
    const before = files.contents.get(CLAUDE_FILE);
    const result = runTrustCommand([main], runner, files, memoryFiles(undefined, COPILOT_FILE));
    assert.ok(result.kind === "report");
    assert.equal(result.json, false);
    assert.equal(result.report.result, "already");
    assert.equal(result.report.message, `Claude already trusts ${main}. Recorded Copilot's trust for ${main}.`);
    assert.equal(result.report.copilot_result, "written");
    assert.equal(files.contents.get(CLAUDE_FILE), before);
  });
});

test("bridge trust on a linked worktree trusts the main checkout", () => {
  withFolders(({ main, worktree }, runner) => {
    const files = memoryFiles();
    const result = runTrustCommand([worktree, "--json"], runner, files, memoryFiles(undefined, COPILOT_FILE));
    assert.ok(result.kind === "report");
    assert.equal(result.report.repository, main);
    assert.deepEqual(trusted(files), { [main]: { hasTrustDialogAccepted: true } });
  });
});

test("bridge trust on a path outside a Git repository is a usage error", () => {
  withFolders(({ plain }, runner) => {
    const files = memoryFiles();
    for (const path of [plain, join(plain, "missing-bridge-trust-folder")]) {
      const result = runTrustCommand([path, "--json"], runner, files, memoryFiles(undefined, COPILOT_FILE));
      assert.ok(result.kind === "error", path);
      assert.equal(result.error.code, "not-a-repository");
      assert.equal(result.error.category, "usage");
    }
    assert.equal(files.contents.size, 0);
  });
});

test("bridge trust without a path is a usage error", () => {
  withFolders((_folders, runner) => {
    const result = runTrustCommand(["--json"], runner, memoryFiles(), memoryFiles(undefined, COPILOT_FILE));
    assert.ok(result.kind === "error");
    assert.equal(result.error.code, "usage");
  });
});

test("bridge trust reports a failed write as an external error", () => {
  withFolders(({ main }, runner) => {
    const files = memoryFiles({ projects: {} });
    files.rename = () => {
      throw new Error("EACCES");
    };
    const result = runTrustCommand([main], runner, files, memoryFiles(undefined, COPILOT_FILE));
    assert.ok(result.kind === "error");
    assert.equal(result.error.code, "external");
    assert.match(result.error.message, /Cannot record Claude's trust/);
  });
});

test("bridge trust records Copilot's trust beside Claude's, keeping Copilot's other keys", () => {
  withFolders(({ main, worktree }, runner) => {
    const claude = memoryFiles({ theme: "dark" });
    const copilot = memoryFiles({ model: "gpt-5", trustedFolders: ["/other"] }, COPILOT_FILE);
    const result = runTrustCommand([worktree, "--json"], runner, claude, copilot);
    assert.ok(result.kind === "report");
    assert.equal(result.report.result, "written");
    assert.equal(result.report.copilot_result, "written");
    assert.deepEqual(trusted(claude), { [main]: { hasTrustDialogAccepted: true } });
    assert.deepEqual(JSON.parse(copilot.contents.get(COPILOT_FILE) ?? "{}"), {
      model: "gpt-5",
      trustedFolders: ["/other", main],
    });

    const again = runTrustCommand([main], runner, claude, copilot);
    assert.ok(again.kind === "report");
    assert.equal(again.report.message, `Claude already trusts ${main}. Copilot already trusts ${main}.`);
  });
});

test("bridge trust reports a failed Copilot write as an external error and keeps Claude's trust", () => {
  withFolders(({ main }, runner) => {
    const claude = memoryFiles();
    const copilot = memoryFiles({}, COPILOT_FILE);
    copilot.rename = () => {
      throw new Error("EACCES");
    };
    const result = runTrustCommand([main], runner, claude, copilot);
    assert.ok(result.kind === "error");
    assert.equal(result.error.code, "external");
    assert.match(result.error.message, /Cannot record Copilot's trust for .*cannot write/);
    assert.doesNotMatch(result.error.message, /Claude's trust/);
    assert.deepEqual(trusted(claude), { [main]: { hasTrustDialogAccepted: true } });
  });
});
