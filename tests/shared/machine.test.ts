import assert from "node:assert/strict";
import test from "node:test";
import { machineName } from "../../src/shared/machine.ts";

test("NAUTILUS_MACHINE sets the machine name", () => {
  assert.deepEqual(
    machineName({ NAUTILUS_MACHINE: "laptop-1" }, () => "Desk.Top"),
    { ok: true, name: "laptop-1" },
  );
});

test("without NAUTILUS_MACHINE the machine name is the lowercased host name", () => {
  assert.deepEqual(
    machineName({}, () => "Desk.Top"),
    { ok: true, name: "desk.top" },
  );
});

test("an invalid machine name is an error that names the value and NAUTILUS_MACHINE", () => {
  for (const [environment, hostname, value] of [
    [{ NAUTILUS_MACHINE: "My_Box" }, "desk", "My_Box"],
    [{}, "My_Box", "my_box"],
    [{ NAUTILUS_MACHINE: "" }, "desk", ""],
    [{ NAUTILUS_MACHINE: "a".repeat(64) }, "desk", "a".repeat(64)],
  ] as const) {
    const result = machineName(environment, () => hostname);
    assert.equal(result.ok, false);
    if (result.ok) continue;
    assert.ok(result.error.includes(`'${value}'`), result.error);
    assert.match(result.error, /NAUTILUS_MACHINE/);
  }
  assert.deepEqual(machineName({ NAUTILUS_MACHINE: "a".repeat(63) }), { ok: true, name: "a".repeat(63) });
});
