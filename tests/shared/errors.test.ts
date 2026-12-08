import assert from "node:assert/strict";
import test from "node:test";
import { bridgeError, errorExitCode, ERROR_CODES, moduleError, type ErrorCode } from "../../src/shared/errors.ts";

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
  "deck-missing",
  "deck-conflict",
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
  "not-a-repository",
];

test("lists every Bridge error code with its category, exit code, and meaning", () => {
  assert.deepEqual(Object.keys(ERROR_CODES).sort(), [...expectedCodes].sort());
  for (const [code, definition] of Object.entries(ERROR_CODES)) {
    assert.ok(definition.meaning.length > 0, `${code} must have a meaning`);
    assert.equal(errorExitCode({ category: definition.category }), definition.exitCode, code);
  }
});

test("each code's exit code matches its ERROR_CODES entry", () => {
  for (const code of Object.keys(ERROR_CODES) as ErrorCode[]) {
    assert.equal(errorExitCode(bridgeError(code, "failed")), ERROR_CODES[code].exitCode, code);
    assert.equal(errorExitCode(moduleError(code, "failed")), ERROR_CODES[code].exitCode, code);
  }
});

test("creates typed errors with object details and an external fallback for forwarded codes", () => {
  assert.deepEqual(bridgeError("claim-held", "claim is held", { change: "NBR-0001" }), {
    code: "claim-held",
    category: "refused",
    message: "claim is held",
    details: { change: "NBR-0001" },
  });
  assert.deepEqual(moduleError("unknown-module-code", "module failed"), {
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
