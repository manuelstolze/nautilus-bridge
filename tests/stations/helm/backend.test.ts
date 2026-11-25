import assert from "node:assert/strict";
import test from "node:test";
import { BACKEND_NAMES, detectBackend, NOT_IN_HERDR_MESSAGE } from "../../../src/stations/helm/backend.ts";
import { ERROR_CODES } from "../../../src/shared/errors.ts";

test("detectBackend prefers herdr-core, then Herdr TUI, else none", () => {
  assert.equal(detectBackend({ HC_TERMINAL_ID: "t3" }), "hc");
  assert.equal(detectBackend({ HERDR_ENV: "1" }), "herdr");
  assert.equal(detectBackend({ HC_TERMINAL_ID: "t3", HERDR_ENV: "1" }), "hc");
  assert.equal(detectBackend({ HERDR_ENV: "0" }), undefined);
  assert.equal(detectBackend({}), undefined);
});

test("the not-in-herdr message and meaning name both backends", () => {
  for (const text of [NOT_IN_HERDR_MESSAGE, ERROR_CODES["not-in-herdr"].meaning]) {
    assert.match(text, /Herdr TUI/);
    assert.match(text, /herdr-core/);
  }
  assert.match(NOT_IN_HERDR_MESSAGE, /HERDR_ENV=1/);
  assert.match(NOT_IN_HERDR_MESSAGE, /HC_TERMINAL_ID/);
  assert.deepEqual(BACKEND_NAMES, { hc: "herdr-core", herdr: "Herdr TUI" });
});
