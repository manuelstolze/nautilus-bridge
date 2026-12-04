import assert from "node:assert/strict";
import test from "node:test";

import { outputExcerpt, redactSecrets } from "../../src/shared/output-excerpt.ts";

test("outputExcerpt gives a one-line excerpt", () => {
  assert.equal(outputExcerpt("first\nsecond\r\n\tthird"), "first second third");
});

test("outputExcerpt cuts long output at 200 characters and names its length", () => {
  const input = `not json ${"word ".repeat(100)}`;
  const excerpt = outputExcerpt(input);
  assert.ok(excerpt.startsWith("not json "));
  assert.match(excerpt, new RegExp(`… \\(${input.length} characters\\)$`));
  assert.equal(excerpt.indexOf("…"), 200);
});

test("outputExcerpt does not cut output of exactly 200 characters", () => {
  const line = "ab ".repeat(66) + "ab";
  assert.equal(line.length, 200);
  assert.equal(outputExcerpt(line), line);
});

test("outputExcerpt names empty output", () => {
  assert.equal(outputExcerpt(""), "(empty output)");
  assert.equal(outputExcerpt(" \n\t "), "(empty output)");
});

test("outputExcerpt removes control characters", () => {
  assert.equal(outputExcerpt("a\u0000b\u001b[31mc"), "ab[31mc");
});

const SECRETS = [
  ["token=abc123", "token=[redacted]"],
  ["Authorization: Bearer abc123", "Authorization: [redacted]"],
  ["Bearer abc123", "Bearer [redacted]"],
  ["password: hunter2", "password: [redacted]"],
  ['{"api_key": "abc123"}', '{"api_key": "[redacted]"}'],
  ["ghp_abcDEF123456", "[redacted]"],
  ["glpat-abc_DEF-123", "[redacted]"],
  ["sk-abc123DEF", "[redacted]"],
  [`hash ${"a1".repeat(24)} end`, "hash [redacted] end"],
] as const;

for (const [input, expected] of SECRETS) {
  test(`redacts ${input.slice(0, 24)}`, () => {
    assert.equal(redactSecrets(input), expected);
    const excerpt = outputExcerpt(input);
    assert.ok(!/abc123|hunter2|abcDEF|abc_DEF|a1a1a1a1/.test(excerpt), excerpt);
    assert.ok(excerpt.includes("[redacted]"));
  });
}

test("redactSecrets keeps line breaks and surrounding text", () => {
  assert.equal(
    redactSecrets("line one\ntoken=abc123 after\nline three"),
    "line one\ntoken=[redacted] after\nline three",
  );
});
