import assert from "node:assert/strict";
import test from "node:test";
import { bridgeError, errorExitCode, ERROR_CODES } from "../../src/shared/errors.ts";

const expectedCodes = [
  "usage",
  "not-found",
  "volume-not-found",
  "worktree-exists",
  "entry-not-found",
  "unknown-repository",
  "change-not-found",
  "unrecorded-change-not-found",
  "refused",
  "not-approved",
  "prerequisites-open",
  "branch-mismatch",
  "ticket-mismatch",
  "external",
  "logbook-unavailable",
  "module-version-unsupported",
  "repository-unavailable",
  "not-in-herdr",
  "unsupported-runtime",
  "claim-held",
  "claim-raced",
  "push-rejected",
  "invalid-document",
  "approval-order",
  "remote-unreachable",
  "unauthenticated",
  "worktree-missing",
  "review-missing",
];

test("lists every Bridge error code with its category, exit code, and meaning", () => {
  assert.deepEqual(Object.keys(ERROR_CODES).sort(), [...expectedCodes].sort());
  for (const [code, definition] of Object.entries(ERROR_CODES)) {
    assert.ok(definition.meaning.length > 0, `${code} must have a meaning`);
    assert.equal(errorExitCode({ category: definition.category }), definition.exitCode, code);
  }
});

test("creates typed errors with object details and an external fallback", () => {
  assert.deepEqual(bridgeError("claim-held", "claim is held", { change: "NBR-0001" }), {
    code: "claim-held",
    category: "refused",
    message: "claim is held",
    details: { change: "NBR-0001" },
  });
  assert.deepEqual(bridgeError("unknown-module-code", "module failed"), {
    code: "unknown-module-code",
    category: "external",
    message: "module failed",
    details: {},
  });
  assert.deepEqual(bridgeError("usage", "bad option", "not an object").details, {});
});

test("not-in-herdr names both terminal backends", () => {
  assert.equal(ERROR_CODES["not-in-herdr"].meaning, "the command is not running inside Herdr TUI or herdr-core");
});
