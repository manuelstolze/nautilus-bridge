import assert from "node:assert/strict";
import test from "node:test";
import { blockedMessage, blockingPrerequisites } from "../../src/shared/prerequisites.ts";

const blocking = [
  { id: "NLO-0011", reason: "approved" },
  { id: "NCH-0009", reason: "abandoned" },
  { id: "NBR-0099", reason: "not in the Logbook" },
];

test("missing, null, non-list, and empty prerequisites do not block", () => {
  assert.deepEqual(blockingPrerequisites({}), []);
  assert.deepEqual(blockingPrerequisites(undefined), []);
  assert.deepEqual(blockingPrerequisites(null), []);
  assert.deepEqual(blockingPrerequisites({ prerequisites: null }), []);
  assert.deepEqual(blockingPrerequisites({ prerequisites: "invalid" }), []);
  assert.deepEqual(blockingPrerequisites([]), []);
});

test("done prerequisites do not block", () => {
  assert.deepEqual(blockingPrerequisites([{ id: "NLO-0011", status: "done" }]), []);
});

test("blocking prerequisites keep their order and use the required reasons", () => {
  assert.deepEqual(
    blockingPrerequisites([
      { id: "NLO-0011", status: "approved" },
      { id: "NCH-0009", status: "abandoned" },
      { id: "NBR-0099", status: null },
    ]),
    blocking,
  );
});

test("entries without a string ID are skipped", () => {
  assert.deepEqual(
    blockingPrerequisites([
      { status: "approved" },
      { id: 12, status: "approved" },
      { id: "NLO-0011", status: "approved" },
    ]),
    [{ id: "NLO-0011", reason: "approved" }],
  );
});

test("blockedMessage formats all prerequisite reasons in order", () => {
  assert.equal(
    blockedMessage("NBR-0023", blocking),
    "NBR-0023 is blocked by its prerequisites: NLO-0011 (approved), NCH-0009 (abandoned), NBR-0099 (not in the Logbook). Nothing was delegated.",
  );
});
