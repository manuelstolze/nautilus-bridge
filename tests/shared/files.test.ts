import assert from "node:assert/strict";
import test from "node:test";
import { isMissingFile } from "../../src/shared/files.ts";

function errorWithCode(code: string): NodeJS.ErrnoException {
  return Object.assign(new Error(code), { code });
}

test("isMissingFile is true for ENOENT", () => {
  assert.equal(isMissingFile(errorWithCode("ENOENT")), true);
});

test("isMissingFile is false for another code such as EACCES", () => {
  assert.equal(isMissingFile(errorWithCode("EACCES")), false);
});

test("isMissingFile is false for a value that is not an error", () => {
  assert.equal(isMissingFile("ENOENT"), false);
  assert.equal(isMissingFile(undefined), false);
  assert.equal(isMissingFile(null), false);
  assert.equal(isMissingFile({}), false);
});
