import assert from "node:assert/strict";
import test from "node:test";
import { compose, drawPanel, fitText, sliceColumns, splitLayout, visibleWidth } from "../../../src/stations/viewer/panels.ts";

const ANSI = /\u001b\[[0-9;]*m/;

function plain(text: string): string {
  return text.replace(/\u001b\[[0-9;]*m/g, "");
}

test("the split layout gives the left column a third of the width and at least 44 columns", () => {
  for (const [width, height, left] of [[100, 30, 44], [120, 40, 44], [300, 60, 100], [133, 40, 44], [150, 40, 50]] as const) {
    const layout = splitLayout(width, height, 6);
    assert.equal(layout.changes.width, left, `${width}x${height}`);
    assert.equal(layout.details.width, left);
    assert.equal(layout.document.x, left);
    assert.equal(layout.document.width, width - left);
    assert.equal(layout.document.height, height - 1);
    assert.deepEqual(layout.help, { x: 0, y: height - 1, width, height: 1 });
    assert.equal(layout.details.height, 8, "the details panel fits six content rows and its border");
    assert.equal(layout.changes.height + layout.details.height, height - 1);
    assert.equal(layout.details.y, layout.changes.height);
  }
});

test("on a short screen the details panel shrinks first and the changes panel keeps three content rows", () => {
  const roomy = splitLayout(120, 20, 10);
  assert.equal(roomy.details.height, 12);
  assert.equal(roomy.changes.height, 7);

  const short = splitLayout(120, 12, 10);
  assert.equal(short.changes.height, 5, "three content rows and the border");
  assert.equal(short.details.height, 6);

  const tiny = splitLayout(120, 7, 10);
  assert.equal(tiny.changes.height, 6);
  assert.equal(tiny.details.height, 0, "no room for a details row");
});

test("a panel draws a rounded border with its title and clips its content", () => {
  const rows = drawPanel({
    rect: { x: 0, y: 0, width: 12, height: 4 },
    title: "A title longer than the border",
    lines: ["short", "a line that is much wider than the inside", "a third line that does not fit"],
    focused: false,
    color: false,
  });
  assert.deepEqual(rows, [
    "╭─ A titl…─╮",
    "│short     │",
    "│a line th…│",
    "╰──────────╯",
  ]);
  for (const row of rows) assert.equal(visibleWidth(row), 12);
  const titled = drawPanel({ rect: { x: 0, y: 0, width: 14, height: 3 }, title: "Ok", lines: [], focused: false, color: false });
  assert.deepEqual(titled, ["╭─ Ok ───────╮", "│            │", "╰────────────╯"]);
});

test("styled content is reset at the panel edge and the border stays intact", () => {
  const rows = drawPanel({
    rect: { x: 0, y: 0, width: 10, height: 4 },
    title: "Doc",
    lines: ["\u001b[1m# A long heading\u001b[0m", "\u001b[2mdim"],
    focused: false,
    color: true,
  });
  assert.equal(rows[1], "│\u001b[1m# A lon…\u001b[0m│");
  assert.equal(rows[2], "│\u001b[2mdim\u001b[0m     │");
  for (const row of rows) {
    assert.equal(visibleWidth(row), 10);
    assert.ok(plain(row).startsWith("│") || plain(row).startsWith("╭") || plain(row).startsWith("╰"));
  }
});

test("a focused panel has a green bold border with colour and a star before its title without", () => {
  const rect = { x: 0, y: 0, width: 16, height: 3 };
  const focused = drawPanel({ rect, title: "Changes", lines: ["row"], focused: true, color: true });
  for (const row of focused) assert.match(row, /\u001b\[1;32m/);
  assert.equal(plain(focused[0]), "╭─ Changes ────╮");
  const unfocused = drawPanel({ rect, title: "Changes", lines: ["row"], focused: false, color: true });
  for (const row of unfocused) assert.doesNotMatch(row, ANSI);

  const plainFocused = drawPanel({ rect, title: "Changes", lines: ["row"], focused: true, color: false });
  assert.equal(plainFocused[0], "╭─ * Changes ──╮");
  for (const row of plainFocused) assert.doesNotMatch(row, ANSI);
});

test("compose places panels side by side, fills each line to the width, and puts the help line last", () => {
  const layout = splitLayout(100, 10, 2);
  const panel = (rect: typeof layout.changes, title: string) => ({
    rect,
    rows: drawPanel({ rect, title, lines: [title.toLowerCase()], focused: title === "Changes", color: true }),
  });
  const lines = compose(100, 10, [panel(layout.changes, "Changes"), panel(layout.details, "Details"), panel(layout.document, "Document")], "help keys");
  assert.equal(lines.length, 10);
  for (const line of lines) assert.equal(visibleWidth(line), 100);
  assert.equal(plain(lines.at(-1) ?? "").trimEnd(), "help keys");
  assert.match(plain(lines[0]), /^╭─ Changes ─+╮╭─ Document ─+╮$/);
  assert.match(plain(lines[layout.details.y]), /^╭─ Details ─+╮│ +│$/);
  assert.match(plain(lines[1]), /^│changes +││document +│$/);
  assert.match(plain(lines[8]), /^╰─+╯╰─+╯$/);
});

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
