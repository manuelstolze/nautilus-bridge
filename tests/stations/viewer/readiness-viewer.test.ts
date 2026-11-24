import assert from "node:assert/strict";
import test from "node:test";
import { READINESS_CHECK_NAMES, type ReadinessReport } from "../../../src/shared/readiness-file.ts";
import type { ViewerOptions } from "../../../src/stations/viewer/view.ts";
import { runViewer } from "../../../src/stations/viewer/ui/app.ts";
import { createInMemoryLogbook } from "../../shared/in-memory-logbook.ts";

function report(): ReadinessReport {
  return {
    checked_at: new Date().toISOString(),
    totals: { ready: 1, partly_ready: 0, not_ready: 0, check_failed: 0, not_checked: 0 },
    repositories: [{
      id: "stored",
      status: "ready",
      passed: 4,
      total: 7,
      checks: READINESS_CHECK_NAMES.map((name, index) => ({
        name,
        kind: index < 4 ? "required" as const : "recommended" as const,
        passed: index < 4,
      })),
    }],
  };
}

async function runInTerminal(options: ViewerOptions, onRawMode: () => void): Promise<{ code: number; stdout: string; stderr: string }> {
  const saved = {
    inputTTY: process.stdin.isTTY,
    outputTTY: process.stdout.isTTY,
    inputRaw: process.stdin.isRaw,
    setRawMode: process.stdin.setRawMode,
    stdout: process.stdout.write,
    stderr: process.stderr.write,
  };
  let stdout = "";
  let stderr = "";
  process.stdin.isTTY = true;
  process.stdout.isTTY = true;
  process.stdin.setRawMode = ((mode: boolean) => {
    process.stdin.isRaw = mode;
    if (mode) onRawMode();
    return process.stdin;
  }) as typeof process.stdin.setRawMode;
  process.stdout.write = ((chunk: string | Uint8Array) => {
    stdout += String(chunk);
    return true;
  }) as typeof process.stdout.write;
  process.stderr.write = ((chunk: string | Uint8Array) => {
    stderr += String(chunk);
    return true;
  }) as typeof process.stderr.write;
  try {
    return { code: await runViewer(options), stdout, stderr };
  } finally {
    process.stdin.isTTY = saved.inputTTY;
    process.stdout.isTTY = saved.outputTTY;
    process.stdin.isRaw = saved.inputRaw;
    process.stdin.setRawMode = saved.setRawMode;
    process.stdout.write = saved.stdout;
    process.stderr.write = saved.stderr;
  }
}

test("the viewer reads the saved readiness result when opened and on refresh", async () => {
  const savedReport = report();
  let reads = 0;
  const resultPromise = runInTerminal({
    logbook: { command: "logbook", args: [], available: true, overridden: false },
    temporaryDirectory: "/nowhere/tmp",
    logbookApi: createInMemoryLogbook(),
    readReadiness: () => { reads += 1; return savedReport; },
  }, () => setTimeout(() => {
    process.stdin.emit("keypress", "r", { name: "r" });
    setTimeout(() => {
      process.stdin.emit("keypress", "\u001b", { name: "escape" });
      setTimeout(() => process.stdin.emit("keypress", "q", { name: "q" }), 50);
    }, 2_100);
  }, 0));

  const result = await resultPromise;

  assert.equal(result.code, 0);
  assert.ok(reads >= 3, `expected initial, open, and refresh reads; got ${reads}`);
  assert.match(result.stdout, /Agent readiness/);
  assert.match(result.stdout, /stored/);
  assert.match(result.stdout, /Repositories \(1\)/);
});
