import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { checkInventory } from "../src/check.ts";
import { writePart } from "../src/inventory.ts";

test("checkInventory accepts a consistent inventory", () => {
  const dir = mkdtempSync(join(tmpdir(), "inventory-"));
  writePart(dir, { id: "bolt", name: "Bolt", needs: [] });
  writePart(dir, { id: "frame", name: "Frame", needs: ["bolt"] });
  assert.deepEqual(checkInventory(dir), []);
});

test("checkInventory finds a missing need and a shared name", () => {
  const dir = mkdtempSync(join(tmpdir(), "inventory-"));
  writePart(dir, { id: "bolt", name: "Bolt", needs: ["nut"] });
  writePart(dir, { id: "screw", name: "Bolt", needs: [] });
  assert.equal(checkInventory(dir).length, 2);
});
