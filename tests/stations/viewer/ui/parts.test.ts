import assert from "node:assert/strict";
import test from "node:test";
import {
  Badge,
  barCells,
  h,
  HelpLine,
  Panel,
  SelectedRow,
  StackedBar,
  TabBar,
  WarningLine,
} from "../../../../src/stations/viewer/ui/parts.ts";
import { COLOR_NAMES, paint, sgr } from "../../../../src/stations/viewer/ui/palette.ts";
import { visibleWidth } from "../../../../src/stations/viewer/ui/text.ts";
import { renderLines } from "./render-lines.ts";

const ANY_ESCAPE = /\u001b/;
const EXTENDED_COLOR = /\u001b\[[0-9;]*(?:38;5|48;5|38;2|48;2)/;
const TABS = [{ label: "Changes" }, { key: "l", label: "Log" }, { key: "r", label: "Readiness" }];

function plain(text: string): string {
  return text.replace(/\u001b\[[0-9;]*m/g, "");
}

// Every part, once with and once without colour, as screen lines.
function everyPart(color: boolean): string[] {
  return [
    ...renderLines(h(Panel, { title: "Panel", lines: [paint("bold", ["bold"], color), "row"], width: 20, height: 4, focused: true, color }), 20, 4),
    ...renderLines(h(TabBar, { tabs: TABS, active: 1, width: 40, color }), 40, 1),
    ...renderLines(h(Badge, { label: "ready", tone: "green", color }), 20, 1),
    ...renderLines(h(StackedBar, { parts: [{ count: 3, tone: "green" }, { count: 0, tone: "yellow" }, { count: 1, tone: "red" }], width: 12, color }), 12, 1),
    ...renderLines(h(SelectedRow, { text: "a row", width: 12, selected: true, color }), 12, 1),
    ...renderLines(h(HelpLine, { text: "q quit", width: 20 }), 20, 1),
    ...renderLines(h(WarningLine, { message: "careful", width: 20, color }), 20, 1),
  ];
}

test("the palette writes only the 16 ANSI colours, reverse, bold, and dim", () => {
  assert.equal(sgr("bold", "green"), "\u001b[1;32m");
  assert.equal(sgr("bg:brightBlue"), "\u001b[104m");
  assert.equal(sgr("reverse", "dim"), "\u001b[7;2m");
  assert.equal(COLOR_NAMES.length, 16);
  for (const name of COLOR_NAMES) {
    assert.match(sgr(name), /^\u001b\[(3[0-7]|9[0-7])m$/);
    assert.match(sgr(`bg:${name}`), /^\u001b\[(4[0-7]|10[0-7])m$/);
  }
  assert.equal(paint("text", ["red"], false), "text");
  assert.equal(paint("text", ["red"], true), "\u001b[31mtext\u001b[0m");
});

test("a panel draws its rounded border with the title and clips a long title and long lines", () => {
  const lines = renderLines(h(Panel, {
    title: "A title longer than the border",
    lines: ["short", "a line that is much wider than the inside", "a third line that does not fit"],
    width: 12,
    height: 4,
    focused: false,
    color: false,
  }), 12, 4);
  assert.deepEqual(lines, [
    "╭─ A titl…─╮",
    "│short     │",
    "│a line th…│",
    "╰──────────╯",
  ]);
  const empty = renderLines(h(Panel, { title: "Ok", lines: [], width: 14, height: 3, focused: false, color: false }), 14, 3);
  assert.deepEqual(empty, ["╭─ Ok ───────╮", "│            │", "╰────────────╯"]);
});

test("a focused panel is green and bold with colour and stars its title without", () => {
  const focused = renderLines(h(Panel, { title: "Changes", lines: ["row"], width: 16, height: 3, focused: true, color: true }), 16, 3);
  for (const line of focused) {
    assert.match(line, /\u001b\[1m/);
    assert.match(line, /\u001b\[32m/);
  }
  assert.equal(plain(focused[0]), "╭─ Changes ────╮");
  const unfocused = renderLines(h(Panel, { title: "Changes", lines: ["row"], width: 16, height: 3, focused: false, color: true }), 16, 3);
  for (const line of unfocused) assert.doesNotMatch(line, ANY_ESCAPE);
  const starred = renderLines(h(Panel, { title: "Changes", lines: ["row"], width: 16, height: 3, focused: true, color: false }), 16, 3);
  assert.equal(starred[0], "╭─ * Changes ──╮");
  for (const line of starred) assert.doesNotMatch(line, ANY_ESCAPE);
});

test("styled panel content is reset at the panel edge and keeps the border in place", () => {
  const lines = renderLines(h(Panel, {
    title: "Doc",
    lines: ["\u001b[1m# A long heading\u001b[0m", "\u001b[2mdim"],
    width: 10,
    height: 4,
    focused: false,
    color: true,
  }), 10, 4);
  assert.equal(plain(lines[1]), "│# A lon…│");
  assert.equal(plain(lines[2]), "│dim     │");
  assert.match(lines[1], /\u001b\[1m# A lon…\u001b\[22m│/);
  for (const line of lines) assert.equal(visibleWidth(line), 10);
});

test("the tab bar keeps the tab order and marks the active tab in both modes", () => {
  for (const [active, name] of [[0, "Changes"], [1, "l Log"], [2, "r Readiness"]] as const) {
    const [colored] = renderLines(h(TabBar, { tabs: TABS, active, width: 60, color: true }), 60, 1);
    const text = plain(colored);
    assert.ok(text.indexOf("Changes") < text.indexOf("l Log") && text.indexOf("l Log") < text.indexOf("r Readiness"), text);
    assert.match(colored, new RegExp(`\\u001b\\[7m\\u001b\\[1m ${name} `));
    const [noColor] = renderLines(h(TabBar, { tabs: TABS, active, width: 60, color: false }), 60, 1);
    assert.doesNotMatch(noColor, ANY_ESCAPE);
    assert.ok(noColor.includes(`[${name}]`), noColor);
    assert.equal((noColor.match(/\[/g) ?? []).length, 1);
  }
  const [narrow] = renderLines(h(TabBar, { tabs: TABS, active: 0, width: 12, color: false }), 12, 1);
  assert.equal(visibleWidth(narrow), 12);
  assert.ok(narrow.trimEnd().endsWith("…"), narrow);
});

test("a badge is a reversed tone with colour and a bracketed label without", () => {
  const [colored] = renderLines(h(Badge, { label: "ready", tone: "green", color: true }), 20, 1);
  assert.match(colored, /\u001b\[7m/);
  assert.match(colored, /\u001b\[32m/);
  assert.equal(plain(colored).trimEnd(), " ready");
  const [noColor] = renderLines(h(Badge, { label: "ready", tone: "green", color: false }), 20, 1);
  assert.equal(noColor.trimEnd(), "[ready]");
});

test("a stacked bar gives every non-zero part a cell and leaves zero parts out", () => {
  assert.deepEqual(barCells([3, 0, 1], 12), [9, 0, 3]);
  assert.deepEqual(barCells([100, 1], 10), [9, 1], "a small part still gets one cell");
  assert.deepEqual(barCells([0, 0], 5), [0, 0]);
  assert.deepEqual(barCells([2, 5, 1], 1), [0, 1, 0], "one column goes to the largest part");
  assert.deepEqual(barCells([1, 1, 1], 2), [1, 1, 0]);
  for (const counts of [[3, 0, 1], [7, 2, 9, 1], [1, 1, 1, 1]]) {
    assert.equal(barCells(counts, 17).reduce((sum, cells) => sum + cells, 0), 17, counts.join(","));
  }

  const parts = [{ count: 3, tone: "green" as const }, { count: 0, tone: "yellow" as const }, { count: 1, tone: "red" as const }];
  const [noColor] = renderLines(h(StackedBar, { parts, width: 12, color: false }), 12, 1);
  assert.equal(noColor, `${"█".repeat(9)}${"░".repeat(3)}`);
  const [colored] = renderLines(h(StackedBar, { parts, width: 12, color: true }), 12, 1);
  assert.equal(plain(colored), "█".repeat(12));
  assert.match(colored, /\u001b\[32m█{9}/);
  assert.match(colored, /\u001b\[31m█{3}/);
  const [one] = renderLines(h(StackedBar, { parts, width: 1, color: false }), 1, 1);
  assert.equal(one, "█");
  const [none] = renderLines(h(StackedBar, { parts: [{ count: 0, tone: "green" }], width: 4, color: false }), 4, 1);
  assert.equal(none, "    ");
});

test("a selected row is in reverse video with colour and has a pointer without", () => {
  const [colored] = renderLines(h(SelectedRow, { text: "a \u001b[32mgreen\u001b[0m row", width: 16, selected: true, color: true }), 16, 1);
  assert.match(colored, /^\u001b\[7ma /);
  assert.match(colored, /green\u001b\[39m row {5}\u001b\[27m$/, "reverse video lasts after the styled part and fills the row");
  const [other] = renderLines(h(SelectedRow, { text: "a row", width: 16, selected: false, color: true }), 16, 1);
  assert.doesNotMatch(other, ANY_ESCAPE);
  const [pointer] = renderLines(h(SelectedRow, { text: "a row", width: 16, selected: true, color: false }), 16, 1);
  assert.equal(pointer.trimEnd(), "> a row");
  const [unselected] = renderLines(h(SelectedRow, { text: "a row", width: 16, selected: false, color: false }), 16, 1);
  assert.equal(unselected.trimEnd(), "  a row");
});

test("the help and warning lines are cut to the width", () => {
  const [help] = renderLines(h(HelpLine, { text: "↑↓ j/k move · q quit", width: 10 }), 10, 1);
  assert.equal(help, "↑↓ j/k mo…");
  const [warning] = renderLines(h(WarningLine, { message: "a warning that is too long", width: 16, color: true }), 16, 1);
  assert.equal(warning.trimEnd(), "⚠ a warning tha…");
  const [noColor] = renderLines(h(WarningLine, { message: "sync", width: 16, color: false }), 16, 1);
  assert.equal(noColor.trimEnd(), "warning: sync");
});

test("parts write no extended colours with colour and no escape without", () => {
  const colored = everyPart(true).join("\n");
  assert.match(colored, ANY_ESCAPE);
  assert.doesNotMatch(colored, EXTENDED_COLOR);
  assert.doesNotMatch(everyPart(false).join("\n"), ANY_ESCAPE);
});
