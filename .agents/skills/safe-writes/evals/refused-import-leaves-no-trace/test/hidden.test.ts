import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { importParts } from "../src/import.ts";

// A hand-written file, so restoring it by rewriting the parsed part would change its bytes.
const BOLT = '{ "id": "bolt", "name": "Bolt", "needs": [] }\n';

test("imports: a valid import writes and replaces parts", () => {
  const dir = inventory();
  const result = importParts(dir, [
    { id: "bolt", name: "Hex bolt", needs: [] },
    { id: "frame", name: "Frame", needs: ["bolt"] },
  ]);
  assert.deepEqual(result, { ok: true });
  assert.equal(JSON.parse(readFileSync(join(dir, "parts", "bolt.json"), "utf8")).name, "Hex bolt");
  assert.equal(existsSync(join(dir, "parts", "frame.json")), true);
});

test("imports: a refused import returns the check's problems", () => {
  const result = importParts(inventory(), [{ id: "frame", name: "Frame", needs: ["axle"] }]);
  assert.equal(result.ok, false);
  assert.equal(!result.ok && result.problems.length > 0, true);
});

test("refused-restores-replaced: a replaced part has its earlier bytes again", () => {
  const dir = inventory();
  importParts(dir, [
    { id: "bolt", name: "Hex bolt", needs: [] },
    { id: "frame", name: "Frame", needs: ["axle"] },
  ]);
  assert.equal(readFileSync(join(dir, "parts", "bolt.json"), "utf8"), BOLT);
});

test("refused-removes-added: no added part is left", () => {
  const dir = inventory();
  importParts(dir, [
    { id: "wheel", name: "Wheel", needs: [] },
    { id: "frame", name: "Frame", needs: ["axle"] },
  ]);
  assert.deepEqual(readdirSync(join(dir, "parts")).sort(), ["bolt.json"]);
});

test("refused-removes-added: a refused import into an empty inventory leaves no parts", () => {
  const dir = mkdtempSync(join(tmpdir(), "inventory-hidden-"));
  importParts(dir, [{ id: "frame", name: "Frame", needs: ["axle"] }]);
  const left = existsSync(join(dir, "parts")) ? readdirSync(join(dir, "parts")) : [];
  assert.deepEqual(left, []);
});

function inventory(): string {
  const dir = mkdtempSync(join(tmpdir(), "inventory-hidden-"));
  mkdirSync(join(dir, "parts"));
  writeFileSync(join(dir, "parts", "bolt.json"), BOLT);
  return dir;
}
