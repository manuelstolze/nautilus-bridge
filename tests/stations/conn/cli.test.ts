import assert from "node:assert/strict";
import "../../shared/temporary-state.ts";
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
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

test("the help lists watch and watch --once, and not merge-request", async () => {
  const result = await capture(() => main(["--help"], noCommands, {}));
  assert.equal(result.code, 0);
  assert.match(result.stdout, /bridge watch \[--backend <hc\|herdr>\] \[--poll-now\]/);
  assert.match(result.stdout, /bridge watch --once\n/);
  assert.match(result.stdout, /watch --once runs one poll without delegation/);
  assert.doesNotMatch(result.stdout, /merge-request/);
});

test("bridge watch dispatches to the watcher", async () => {
  const help = await capture(() => main(["watch", "--help"], noCommands, {}));
  assert.equal(help.code, 0);
  assert.match(help.stdout, /Usage: bridge watch \[--backend <hc\|herdr>\] \[--poll-now\]/);
  assert.doesNotMatch(help.stdout, /--interval|--max-agents|--max-reviews/);

  const usage = await capture(() => main(["watch", "--interval", "5"], noCommands, {}));
  assert.equal(usage.code, 1);
  assert.match(usage.stderr, /was removed; set it with bridge settings/);

  const once = await capture(() => main(["watch", "--once", "--interval", "60"], noCommands, {}));
  assert.equal(once.code, 1);
  assert.match(once.stderr, /was removed; set it with bridge settings/);
});

test("watch reports a missing Logbook with the external exit code", async () => {
  const result = await capture(() => main(["watch"], noCommands, { PATH: "" }));
  assert.equal(result.code, 4);
  assert.equal(result.stdout, "");
  assert.equal(
    result.stderr,
    "Logbook is required but was not found. Its command is not available on PATH or through NAUTILUS_LOGBOOK.\n",
  );
});

test("unknown commands use the usage error code", async () => {
  for (const args of [["merge-request"], ["merge-request", "NBR-0006"], ["merge-request", "--help"]]) {
    const result = await capture(() => main(args, noCommands, {}));
    assert.equal(result.code, 1, args.join(" "));
    assert.equal(result.stdout, "");
    assert.equal(result.stderr, "unknown command: merge-request\n");
  }
});

test("bridge watch --once with a failing module writes no command log", async () => {
  const root = mkdtempSync(join(tmpdir(), "bridge-watch-log-"));
  try {
    const logbook = join(root, "logbook");
    mkdirSync(join(logbook, "bin"), { recursive: true });
    writeFileSync(join(logbook, "bin", "logbook.js"), "process.exit(0);\n");
    const stateHome = join(root, "state");
    const failing: Runner = { run: () => ({ code: 1, stdout: "", stderr: "logbook is down" }) };
    const result = await capture(() =>
      main(["watch", "--once"], failing, { NAUTILUS_LOGBOOK: logbook, XDG_STATE_HOME: stateHome, PATH: "" }),
    );
    assert.notEqual(result.code, 0);
    const files = (() => {
      try {
        return readdirSync(join(stateHome, "nautilus-bridge"));
      } catch {
        return [];
      }
    })();
    assert.deepEqual(
      files.filter((name) => name.startsWith("commands-")),
      [],
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
