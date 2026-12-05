import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { printable, renderMarkdown } from "../../../src/stations/viewer/markdown.ts";
import { visibleWidth } from "../../../src/stations/viewer/ui/text.ts";
import { sgr } from "../../../src/stations/viewer/ui/palette.ts";
import { renderDiagram } from "../../../src/stations/viewer/diagram.ts";

const fixture = await readFile(new URL("../../fixtures/viewer-markdown.md", import.meta.url), "utf8");

function plain(text: string): string {
  return text.replace(/\u001b\[[0-9;]*m/g, "");
}

test("renders Markdown blocks and inline styles with color", () => {
  const lines = renderMarkdown(fixture, 40, true);
  const output = lines.map(({ text }) => text).join("\n");
  const unstyled = plain(output);

  assert.match(unstyled, /---\nstatus: approved\ntitle: Markdown sample\n---/);
  assert.match(output, /\u001b\[2mstatus: approved\u001b\[0m/);
  assert.ok(
    lines
      .filter(({ text }) => /status: approved|title: Markdown sample/.test(text))
      .every(({ fill }) => fill === "surface1"),
    "frontmatter sits on a fill",
  );
  assert.match(unstyled, /◆ Main heading/);
  assert.match(unstyled, /◇ Second heading/);
  const headings = lines.filter(({ text }) => /Main heading|Second heading/.test(plain(text)));
  assert.equal(headings.length, 2);
  for (const heading of headings) assert.ok(heading.text.includes(sgr("accent", "bold")), heading.text);
  assert.match(output, /\u001b\[1m/);
  assert.match(output, /\u001b\[3m/);
  assert.match(output, /\u001b\[36minline/);
  assert.match(output, /\u001b\[36mcode/);
  assert.match(output, /\u001b\[2m\(https:\/\/example\.test\/docs\)/);
  assert.match(unstyled, /☐ Open task item/);
  assert.match(unstyled, /☑ Completed task item/);
  assert.match(unstyled, /• This list item/);
  assert.match(unstyled, /  • Nested bullet item/);
  assert.match(unstyled, /┌.*┐/);
  assert.match(unstyled, /└.*┘/);
  assert.match(unstyled, /│ A blockquote/);
  assert.ok(
    lines.some(({ text }) => /^─{10,}$/.test(plain(text))),
    "horizontal rule uses box characters",
  );
  const code = lines.find(({ text }) => plain(text).includes("const answer = 42;"));
  assert.equal(code?.mode, "pan");
  assert.equal(code?.fill, "surface1", "code sits on a fill");
  assert.equal(plain(code?.text ?? ""), "  const answer = 42;");
  assert.ok(
    lines.some(({ mode, text }) => mode === "pan" && plain(text).includes("┌") && !plain(text).startsWith("│")),
  );
  assert.ok(
    lines.some(({ mode, text }) => mode === "wrap" && plain(text).includes("new:")),
    "diagram legend wraps as prose",
  );
});

test("wraps prose, lists, tables, and quotes to the requested width", () => {
  const lines = renderMarkdown(fixture, 40, false);
  for (const line of lines.filter(({ mode }) => mode === "wrap")) {
    assert.ok(visibleWidth(line.text) <= 40, `${visibleWidth(line.text)} columns: ${line.text}`);
  }
  const text = lines.map(({ text }) => text).join("\n");
  assert.match(text, /• This list item[^\n]*\n {2}[^\n]+/);
  assert.match(text, /│ A blockquote[^\n]*\n│ /);
  assert.match(text, /│[^\n]*│/);
});

test("keeps structure and removes styles when color is off", () => {
  const lines = renderMarkdown(fixture, 40, false);
  const output = lines.map(({ text }) => text).join("\n");
  assert.doesNotMatch(output, /\u001b/);
  assert.match(output, /◆ Main heading/);
  assert.match(output, /☐ Open task item/);
  assert.match(output, /☑ Completed task item/);
  assert.match(output, /┌/);
  assert.match(output, /└/);
  assert.match(output, /│ A blockquote/);
  assert.match(output, /new:/);
});

test("keeps Mermaid fences as diagrams and other fences as code", () => {
  const lines = renderMarkdown(fixture, 40, false);
  const pan = lines
    .filter(({ mode }) => mode === "pan")
    .map(({ text }) => text)
    .join("\n");
  assert.match(pan, /│ const answer = 42;/);
  assert.match(pan, /┌/);
  assert.match(pan, /│ Start │|Start/);
  assert.doesNotMatch(pan, /flowchart LR/);
});

test("removes escape sequences and control characters from prose, code, and diagrams", () => {
  const escape = "\u001b[2J";
  const document = [
    `prose alpha\u0001beta ${escape}safe`,
    "",
    "```ts",
    `const code = "left\u0002right ${escape}safe";`,
    "```",
    "",
    "```mermaid",
    "flowchart LR",
    `  Start[\"diagram\u0003${escape}safe\"] --> Finish[done]`,
    "```",
  ].join("\n");
  const output = renderMarkdown(document, 40, false)
    .map(({ text }) => text)
    .join("\n");
  assert.doesNotMatch(output, /\u001b/);
  assert.doesNotMatch(output, /\u0001|\u0002|\u0003/);
  assert.doesNotMatch(output, /2Jsafe/);
  assert.match(output, /alphabeta/);
  assert.match(output, /leftright safe/);
  assert.match(output, /diagramsafe/);
});

test("frontmatter keeps its original spacing before Markdown parsing", () => {
  const lines = renderMarkdown("---\n  owner:  team\n---", 40, false);
  assert.deepEqual(
    lines.map(({ text }) => text),
    ["---", "  owner:  team", "---"],
  );
});

test("printable keeps line breaks, expands tabs, and drops other controls", () => {
  assert.equal(printable("a\tb\nq\u0001z"), "a   b\nqz");
  assert.equal(printable("name\u001b]0;title\u0007body"), "namebody");
});

test("a Mermaid fence gives the diagram's box art unchanged and without a fill", () => {
  const source = "flowchart LR\n  A --> B";
  const diagram = renderDiagram(source, true);
  assert.ok(diagram.ok);
  const lines = renderMarkdown(`# Title\n\n\`\`\`mermaid\n${source}\n\`\`\`\n`, 60, true);
  const art = lines.filter(({ mode }) => mode === "pan");
  assert.deepEqual(
    art.map(({ text }) => text),
    diagram.lines,
  );
  assert.ok(art.every(({ fill }) => fill === undefined));
});
