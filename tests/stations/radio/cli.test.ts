import assert from "node:assert/strict";
import test from "node:test";
import { main } from "../../../scripts/bridge.ts";
import type { Runner } from "../../../src/shared/types.ts";

const noCommands: Runner = {
  run(command, args) {
    throw new Error(`unexpected command ${command} ${args.join(" ")}`);
  },
};

async function capture(run: () => Promise<number>): Promise<{ code: number; stdout: string; stderr: string }> {
  let stdout = "";
  let stderr = "";
  const out = process.stdout.write;
  const err = process.stderr.write;
  process.stdout.write = ((chunk: string | Uint8Array) => {
    stdout += String(chunk);
    return true;
  }) as typeof process.stdout.write;
  process.stderr.write = ((chunk: string | Uint8Array) => {
    stderr += String(chunk);
    return true;
  }) as typeof process.stderr.write;
  try {
    return { code: await run(), stdout, stderr };
  } finally {
    process.stdout.write = out;
    process.stderr.write = err;
  }
}

test("the help lists watch and calls merge-request the fallback", async () => {
  const result = await capture(() => main(["--help"], noCommands, {}));
  assert.equal(result.code, 0);
  assert.match(result.stdout, /bridge watch \[--interval <seconds>\]/);
  assert.match(result.stdout, /merge-request is the one-shot fallback/);
});

test("bridge watch dispatches to the watcher", async () => {
  const help = await capture(() => main(["watch", "--help"], noCommands, {}));
  assert.equal(help.code, 0);
  assert.match(help.stdout, /Usage: bridge watch \[--interval <seconds>\]/);
  assert.match(help.stdout, /--interval <seconds>/);

  const usage = await capture(() => main(["watch", "--interval", "5"], noCommands, {}));
  assert.equal(usage.code, 2);
  assert.match(usage.stderr, /at least 60/);
});

test("the merge-request help says it is the fallback", async () => {
  const result = await capture(() => main(["merge-request", "--help"], noCommands, {}));
  assert.equal(result.code, 0);
  assert.match(result.stdout, /fallback/);
});
