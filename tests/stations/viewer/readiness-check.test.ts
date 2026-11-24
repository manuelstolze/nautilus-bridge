import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import test from "node:test";
import {
  createReadinessCheckController,
  type ReadinessCheckChild,
  type ReadinessCheckSpawnOptions,
} from "../../../src/stations/viewer/readiness-check.ts";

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

function asChild(child: FakeChild): ReadinessCheckChild {
  return child as unknown as ReadinessCheckChild;
}

test("starts one bridge readiness child and ignores another start until it exits", async () => {
  const child = new FakeChild();
  const calls: Array<{ command: string; args: string[]; options: ReadinessCheckSpawnOptions }> = [];
  const controller = createReadinessCheckController({
    spawn: (command, args, options) => {
      calls.push({ command, args, options });
      return asChild(child);
    },
  });

  const completed = controller.start();
  assert.ok(completed);
  assert.deepEqual(controller.state(), { status: "checking" });
  assert.equal(controller.start(), undefined);
  assert.deepEqual(calls, [{
    command: "bridge",
    args: ["readiness", "--json"],
    options: { stdio: ["ignore", "ignore", "pipe"] },
  }]);

  child.exit(0);
  await completed;
  assert.deepEqual(controller.state(), { status: "idle" });
});

test("shows the last stderr line after a failed readiness check", async () => {
  const child = new FakeChild();
  const controller = createReadinessCheckController({ spawn: () => asChild(child) });
  const completed = controller.start();
  assert.ok(completed);

  child.stderr.emit("data", "first message\nlast failure\n");
  child.exit(1);
  await completed;

  assert.deepEqual(controller.state(), { status: "error", reason: "last failure" });
});

test("stop sends SIGTERM and waits until the check child exits", async () => {
  const child = new FakeChild();
  const controller = createReadinessCheckController({ spawn: () => asChild(child) });
  const completed = controller.start();
  assert.ok(completed);
  const stopped = controller.stop();

  assert.strictEqual(stopped, completed);
  assert.deepEqual(child.killCalls, ["SIGTERM"]);
  assert.deepEqual(controller.state(), { status: "checking" });

  child.exit(null, "SIGTERM");
  await stopped;
  assert.deepEqual(controller.state(), { status: "idle" });
});
