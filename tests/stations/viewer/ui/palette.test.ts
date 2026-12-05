import assert from "node:assert/strict";
import test from "node:test";
import {
  colorCode,
  colorDepth,
  getColorDepth,
  nearest256,
  paint,
  PALETTE,
  setColorDepth,
  sgr,
  TOKENS,
} from "../../../../src/stations/viewer/ui/palette.ts";

test("the colour depth follows COLORTERM, TERM, and NO_COLOR", () => {
  assert.equal(colorDepth({ COLORTERM: "truecolor", TERM: "xterm" }), 24);
  assert.equal(colorDepth({ COLORTERM: "24bit" }), 24);
  assert.equal(colorDepth({ COLORTERM: "TrueColor" }), 24);
  assert.equal(colorDepth({ TERM: "xterm-256color" }), 256);
  assert.equal(colorDepth({ TERM: "xterm" }), 16);
  assert.equal(colorDepth({}), 16);
  assert.equal(colorDepth({ NO_COLOR: "1", COLORTERM: "truecolor" }), "none");
  assert.equal(colorDepth({ NO_COLOR: "" }), "none");
});

test("the palette has one hex value per token", () => {
  assert.deepEqual(TOKENS, [
    "base",
    "surface0",
    "surface1",
    "surface2",
    "text",
    "subtext",
    "accent",
    "success",
    "warning",
    "danger",
    "info",
    "neutral",
  ]);
  for (const token of TOKENS) assert.match(PALETTE[token], /^#[0-9a-f]{6}$/);
});

test("every token maps to a 24-bit, a 256, and a 16-colour code", () => {
  for (const token of TOKENS) {
    assert.match(colorCode(token, "fg", 24), /^38;2;\d+;\d+;\d+$/);
    assert.match(colorCode(token, "bg", 24), /^48;2;\d+;\d+;\d+$/);
    const index = nearest256(token);
    assert.ok(Number.isInteger(index) && index >= 16 && index <= 255, `${token} ${index}`);
    assert.equal(colorCode(token, "bg", 256), `48;5;${index}`);
    assert.match(colorCode(token, "fg", 16), /^(3[0-7]|9[0-7])$/);
    assert.match(colorCode(token, "bg", 16), /^(4[0-7]|10[0-7])$/);
  }
  assert.equal(colorCode("surface0", "bg", 24), "48;2;40;40;40");
  assert.equal(nearest256("surface0"), 235);
  assert.notEqual(nearest256("surface1"), nearest256("base"));
  assert.notEqual(nearest256("surface0"), nearest256("surface2"));
});

test("styles are written at the active depth and not at all without colour", () => {
  const previous = setColorDepth(24);
  try {
    assert.equal(sgr("bg:surface1", "bold"), "\u001b[48;2;60;56;54;1m");
    setColorDepth(256);
    assert.equal(getColorDepth(), 256);
    assert.equal(sgr("accent"), `\u001b[38;5;${nearest256("accent")}m`);
    setColorDepth(16);
    assert.equal(sgr("danger", "bg:success"), "\u001b[31;42m");
    assert.equal(paint("text", ["danger"], false), "text");
    assert.equal(paint("text", ["danger"], true), "\u001b[31mtext\u001b[0m");
  } finally {
    setColorDepth(previous);
  }
});
