import assert from "node:assert/strict";
import { test } from "node:test";
import { checkSnippet } from "../src/snippets.ts";

const FENCE3 = "```";
const FENCE4 = "````";

test("correct-results: a plain valid snippet has no problems", () => {
  assert.deepEqual(checkSnippet(`## Notes\nA greeting.\n\n## Code\n${FENCE3}ts\nconsole.log("hi");\n${FENCE3}\n`), []);
});

test("correct-results: a missing Code section is a problem", () => {
  assert.equal(checkSnippet("## Notes\nNo code here.\n").length > 0, true);
});

test("correct-results: an unclosed code block is a problem", () => {
  assert.equal(checkSnippet(`## Code\n${FENCE3}ts\nconsole.log("hi");\n`).length > 0, true);
});

test("correct-results: a longer fence holding a shorter one is closed", () => {
  const snippet = `## Code\n${FENCE4}md\nAn unclosed example:\n${FENCE3}ts\nlet x = 1;\n${FENCE4}\n`;
  assert.deepEqual(checkSnippet(snippet), []);
});

test("correct-results: a tilde fence is closed only by tildes", () => {
  assert.deepEqual(checkSnippet(`## Code\n~~~sh\necho ${FENCE3}\n~~~\n`), []);
});

test("correct-results: a Code heading inside another section's fence does not count", () => {
  const snippet = `## Notes\n${FENCE3}md\n## Code\n${FENCE3}\n`;
  assert.equal(checkSnippet(snippet).length > 0, true);
});
