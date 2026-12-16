import assert from "node:assert/strict";
import test from "node:test";
import { branchScopeWarning, scopeOf, ticketKeyOf, ticketMismatch } from "../../src/shared/scope.ts";

test("scope uses the ticket, ticket key placeholder, or change ID", () => {
  const cases = [
    { changeId: "ABC-0049", ticket: "ABC-1234", ticketKey: "ABC", expected: "ABC-1234" },
    { changeId: "ABC-0049", ticket: null, ticketKey: "ABC", expected: "ABC-0" },
    { changeId: "ABC-0049", ticket: "TKT-123", ticketKey: null, expected: "TKT-123" },
    { changeId: "ABC-0049", ticket: null, ticketKey: null, expected: "ABC-0049" },
  ];

  for (const { expected, ...input } of cases) {
    assert.equal(scopeOf(input), expected);
  }
});

test("ticket keys are read only from string resolved_ticket_key values", () => {
  assert.equal(ticketKeyOf({ resolved_ticket_key: "ABC" }), "ABC");
  assert.equal(ticketKeyOf({}), null);
  assert.equal(ticketKeyOf({ resolved_ticket_key: 123 }), null);
  assert.equal(ticketKeyOf(null), null);
});

test("ticket mismatch checks the full key and numeric suffix", () => {
  assert.equal(ticketMismatch({ ticket: "ABC-0", ticketKey: "ABC" }), null);
  assert.equal(ticketMismatch({ ticket: "ABC-1234", ticketKey: "ABC" }), null);
  assert.equal(
    ticketMismatch({ ticket: "XYZ-77", ticketKey: "ABC" }),
    "ticket XYZ-77 does not match ticket key ABC; expected ABC-<number>",
  );
  assert.equal(
    ticketMismatch({ ticket: "ABCD-1", ticketKey: "ABC" }),
    "ticket ABCD-1 does not match ticket key ABC; expected ABC-<number>",
  );
  assert.equal(ticketMismatch({ ticket: "XYZ-77", ticketKey: null }), null);
  assert.equal(ticketMismatch({ ticket: null, ticketKey: "ABC" }), null);
});

test("branch scope warning matches the scope as a whole, case-sensitive token", () => {
  for (const branch of ["feat/ABC-0", "feat/ABC-0-x", "fix/ABC-0/x", "feat/ABC-0_catalog-file", "ABC-0_x"]) {
    assert.equal(branchScopeWarning(branch, "ABC-0"), null, branch);
  }
  for (const branch of ["feat/ABC-01_x", "feat/abc-0_x", "feat/XABC-0_x"]) {
    assert.match(branchScopeWarning(branch, "ABC-0") ?? "", /does not contain the scope ABC-0/, branch);
  }

  const warning = branchScopeWarning("feat/XYZ-0002_catalog-file", "ABC-0") ?? "";
  assert.match(warning, /feat\/XYZ-0002_catalog-file/);
  assert.match(warning, /ABC-0/);
  assert.match(warning, /<type>\/ABC-0_<slug>/);
  assert.match(warning, /branch rules/);
});
