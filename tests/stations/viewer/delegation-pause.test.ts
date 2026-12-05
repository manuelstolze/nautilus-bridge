import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import test from "node:test";
import {
  createDelegationPauseController,
  type DelegationPauseChild,
  type DelegationPauseSpawnOptions,
} from "../../../src/stations/viewer/delegation-pause.ts";

class FakeChild extends EventEmitter {
  readonly stderr = new EventEmitter();
  killCalls: string[] = [];

  kill(signal: "SIGTERM"): boolean {
    this.killCalls.push(signal);
    return true;
  }

  exit(code: number | null, signal: NodeJS.Signals | null = null): void {
    this.emit("exit", code, signal);
  }
}

function asChild(child: FakeChild): DelegationPauseChild {
  return child as unknown as DelegationPauseChild;
}

test("runs the matching watch toggle once while a child is active", async () => {
  for (const [paused, option] of [
    [false, "--pause"],
    [true, "--resume"],
  ] as const) {
    const child = new FakeChild();
    const calls: Array<{ command: string; args: string[]; options: DelegationPauseSpawnOptions }> = [];
    const controller = createDelegationPauseController({
      spawn: (command, args, options) => {
        calls.push({ command, args, options });
        return asChild(child);
      },
    });

    const completed = controller.start(paused);
    assert.ok(completed);
    assert.deepEqual(controller.state(), { status: "running" });
    assert.equal(controller.start(paused), undefined);
    assert.deepEqual(calls, [
      {
        command: "bridge",
        args: ["watch", option],
        options: { stdio: ["ignore", "ignore", "pipe"] },
      },
    ]);

    child.exit(0);
    await completed;
    assert.deepEqual(controller.state(), { status: "idle" });
  }
});

test("reports the last stderr line after a failed watch toggle", async () => {
  const child = new FakeChild();
  const controller = createDelegationPauseController({ spawn: () => asChild(child) });
  const completed = controller.start(false);
  assert.ok(completed);

  child.stderr.emit("data", "first message\nlast failure\n");
  child.exit(1);
  await completed;

  assert.deepEqual(controller.state(), { status: "error", reason: "last failure" });
});

test("stop sends SIGTERM once and waits for the watch command to exit", async () => {
  const child = new FakeChild();
  const controller = createDelegationPauseController({ spawn: () => asChild(child) });
  const completed = controller.start(true);
  assert.ok(completed);
  const stopped = controller.stop();

  assert.strictEqual(stopped, completed);
  assert.deepEqual(child.killCalls, ["SIGTERM"]);
  child.exit(null, "SIGTERM");
  await stopped;
  assert.deepEqual(controller.state(), { status: "idle" });
});
