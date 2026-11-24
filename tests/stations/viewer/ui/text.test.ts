import assert from "node:assert/strict";
import test from "node:test";
import { fitText, sliceColumns, visibleWidth } from "../../../../src/stations/viewer/ui/text.ts";

test("fitText cuts to the width with an ellipsis and pads short text", () => {
  assert.equal(fitText("abcdef", 4), "abc…");
  assert.equal(fitText("ab", 4), "ab  ");
  assert.equal(fitText("abc", 1), "…");
  assert.equal(fitText("abc", 0), "");
  assert.equal(fitText("● ○ ·", 5), "● ○ ·");
});

test("sliceColumns returns the requested visible columns and keeps active styles", () => {
  assert.equal(sliceColumns("abcdef", 2, 3), "cde");
  assert.equal(sliceColumns("\u001b[1mabcdef\u001b[0m", 2, 3), "\u001b[1mcde\u001b[0m");
  assert.equal(sliceColumns("abc", 5, 2), "");
  assert.equal(sliceColumns("╭─A│╰", 2, 2), "A│");

  for (const [text, start, width] of [
    ["abcdef", 2, 3],
    ["\u001b[1mabcdef\u001b[0m", 2, 3],
    ["╭─A│╰", 2, 2],
  ] as const) {
    assert.ok(visibleWidth(sliceColumns(text, start, width)) <= width);
  }
});
