import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { chmod, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

const PICKER = fileURLToPath(new URL("../../../scripts/start-agent.sh", import.meta.url));
const LAYOUT = fileURLToPath(new URL("../../../templates/herdr-plus-worktree.toml", import.meta.url));
const PROMPT = "Nautilus harness type? [p] pi  [c] claude  [g] copilot  (Enter = pi)";

type PickerRun = { stdout: string; exited: boolean };

async function withStubs(run: (path: string) => Promise<void>): Promise<void> {
  const directory = await mkdtemp(join(tmpdir(), "start-agent-test-"));
  try {
    for (const name of ["pi", "claude", "copilot"]) {
      const stub = join(directory, name);
      // The stub prints its name and, when it has any, its arguments.
      await writeFile(stub, `#!/bin/sh\necho "ran ${name}\${1:+ $*}"\n`);
      await chmod(stub, 0o755);
    }
    await run(`${directory}${delimiter}${process.env.PATH ?? ""}`);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

function runPicker(
  path: string,
  input: string | undefined,
  waitMs: number,
  extraEnv: Record<string, string> = {},
): Promise<PickerRun> {
  return new Promise((resolveRun) => {
    const baseEnv = { ...process.env };
    delete baseEnv.NAUTILUS_HARNESS_ALLOW_ALL;
    const child = spawn(PICKER, [], {
      env: { ...baseEnv, ...extraEnv, PATH: path },
      stdio: ["pipe", "pipe", "inherit"],
    });
    let stdout = "";
    let exited = false;
    child.stdout.on("data", (chunk: Buffer) => {
      stdout += chunk.toString();
    });
    const timer = setTimeout(() => {
      child.kill();
    }, waitMs);
    child.on("close", () => {
      clearTimeout(timer);
      resolveRun({ stdout, exited });
    });
    child.on("exit", (code) => {
      exited = code !== null;
    });
    if (input !== undefined) child.stdin.write(input);
  });
}

function count(text: string, part: string): number {
  return text.split(part).length - 1;
}

test("picker starts pi for p and Enter, claude for c, and copilot for g", async () => {
  await withStubs(async (path) => {
    for (const [input, agent] of [
      ["p", "pi"],
      ["\n", "pi"],
      ["c", "claude"],
      ["g", "copilot"],
    ]) {
      const result = await runPicker(path, input, 5_000);
      assert.equal(result.exited, true, `picker did not exit for ${JSON.stringify(input)}`);
      assert.equal(count(result.stdout, PROMPT), 1);
      assert.match(result.stdout, new RegExp(`ran ${agent}\\n$`));
    }
  });
});

test("picker adds --allow-all-tools to copilot only when the pane sets NAUTILUS_HARNESS_ALLOW_ALL=1", async () => {
  await withStubs(async (path) => {
    const allowed = await runPicker(path, "g", 5_000, { NAUTILUS_HARNESS_ALLOW_ALL: "1" });
    assert.match(allowed.stdout, /ran copilot --allow-all-tools\n$/);
    for (const value of [undefined, "0", ""]) {
      const plain = await runPicker(path, "g", 5_000, value === undefined ? {} : { NAUTILUS_HARNESS_ALLOW_ALL: value });
      assert.match(plain.stdout, /ran copilot\n$/);
    }
    // The variable changes nothing for the other harness types.
    const claude = await runPicker(path, "c", 5_000, { NAUTILUS_HARNESS_ALLOW_ALL: "1" });
    assert.match(claude.stdout, /ran claude\n$/);
  });
});

test("example Herdr Plus layout lets the picker allow all tools for implementation agents", async () => {
  const layout = await readFile(LAYOUT, "utf8");
  assert.match(layout, /^command = "NAUTILUS_HARNESS_ALLOW_ALL=1 .*scripts\/start-agent\.sh"$/m);
});

test("picker shows the prompt again after another key", async () => {
  await withStubs(async (path) => {
    const result = await runPicker(path, "xc", 5_000);
    assert.equal(result.exited, true);
    assert.equal(count(result.stdout, PROMPT), 2);
    assert.match(result.stdout, /ran claude\n$/);
  });
});

test("example Herdr Plus layout runs the picker in its first tab", async () => {
  const layout = await readFile(LAYOUT, "utf8");
  assert.match(layout, /^repo = "\*"$/m);
  const firstTab = layout.split(/^\[\[tabs\]\]$/m)[1];
  assert.ok(firstTab, "layout has no [[tabs]] entry");
  assert.match(firstTab, /^name = "Agent"$/m);
  assert.match(firstTab, /^command = ".*scripts\/start-agent\.sh"$/m);
});

test("picker keeps waiting without input", async () => {
  await withStubs(async (path) => {
    const result = await runPicker(path, undefined, 2_000);
    assert.equal(result.exited, false);
    assert.equal(count(result.stdout, PROMPT), 1);
    assert.doesNotMatch(result.stdout, /ran /);
  });
});
