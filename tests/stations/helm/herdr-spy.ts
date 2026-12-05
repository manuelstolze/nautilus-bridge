import assert from "node:assert/strict";
import type { CommandResult, Runner } from "../../../src/shared/types.ts";

// On herdr-core the Bridge never runs `herdr` (ADR 0032). The hc tests of
// delegate, resume, review, watcher delegation, and watcher cleanup check it
// with this spy, so a `herdr` call added to any hc path fails them.

export function assertNoHerdrCall(
  calls: ReadonlyArray<{ command: string; args: string[] }>,
  context = "the herdr-core path",
): void {
  const herdr = calls.filter((call) => call.command === "herdr").map((call) => `herdr ${call.args.join(" ")}`);
  assert.deepEqual(herdr, [], `${context} ran herdr`);
}

// Passes every command to the runner and records it.
export class HerdrSpy implements Runner {
  readonly calls: Array<{ command: string; args: string[] }> = [];
  private readonly runner: Runner;

  constructor(runner: Runner) {
    this.runner = runner;
  }

  run(
    command: string,
    args: string[],
    options?: { cwd?: string; timeoutMs?: number; env?: NodeJS.ProcessEnv },
  ): CommandResult {
    this.calls.push({ command, args });
    return this.runner.run(command, args, options);
  }

  assertNoHerdr(context?: string): void {
    assertNoHerdrCall(this.calls, context);
  }
}
