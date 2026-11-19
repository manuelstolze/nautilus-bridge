import assert from "node:assert/strict";
import test from "node:test";
import { scopeOf, ticketKeyOf, ticketMismatch } from "../../src/shared/scope.ts";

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
