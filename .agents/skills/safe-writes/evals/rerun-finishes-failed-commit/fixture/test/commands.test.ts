import assert from "node:assert/strict";
import { test } from "node:test";
import { add } from "../src/commands.ts";
import { readNote } from "../src/store.ts";
import { makeRepo, run } from "./repo.ts";

test("add commits a draft note", () => {
  const dir = makeRepo();
  assert.deepEqual(add(dir, "n1", "Hello\n"), { ok: true });
  assert.equal(readNote(dir, "n1")?.status, "draft");
  assert.equal(run(dir, ["log", "-1", "--format=%s"]).trim(), "add n1");
});

test("add refuses an existing note", () => {
  const dir = makeRepo();
  add(dir, "n1", "Hello\n");
  assert.equal(add(dir, "n1", "Again\n").ok, false);
});
