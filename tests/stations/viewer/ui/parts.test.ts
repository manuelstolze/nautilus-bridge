import assert from "node:assert/strict";
import { after, before } from "node:test";
import test from "node:test";
import {
  barCells,
  Card,
  DocCells,
  h,
  Pill,
  SelectedRow,
  StackedBar,
  StatusBar,
  Strip,
  Surface,
  TabBar,
  WarningLine,
} from "../../../../src/stations/viewer/ui/parts.ts";
import { colorCode, setColorDepth, type Token } from "../../../../src/stations/viewer/ui/palette.ts";
import { visibleWidth } from "../../../../src/stations/viewer/ui/text.ts";
import { renderLines, styledChars, stylesAt } from "./render-lines.ts";

const ANY_ESCAPE = /\u001b/;
const TABS = [{ label: "Changes" }, { key: "l", label: "Log" }, { key: "r", label: "Readiness" }];

let previousDepth: ReturnType<typeof setColorDepth>;
before(() => {
  previousDepth = setColorDepth(24);
});
after(() => {
  setColorDepth(previousDepth);
});

function plain(text: string): string {
  return text.replace(/\u001b\[[0-9;]*m/g, "");
}

const fg = (token: Token) => colorCode(token, "fg", 24);
const bg = (token: Token) => colorCode(token, "bg", 24);

// Every part, once with and once without colour, as screen lines.
function everyPart(color: boolean): string[] {
  const statusBar = { keys: "j/k move", action: "l log", watcher: { label: "watcher on", tone: "success" as const }, width: 40, color };
  return [
    ...renderLines(h(Surface, { lines: ["a line"], width: 20, height: 2, tone: "surface0", color }), 20, 2),
    ...renderLines(h(Strip, { left: "left", right: "right", width: 20, tone: "surface1", color }), 20, 1),
    ...renderLines(h(Pill, { label: "queued", tone: "info", color }), 20, 1),
    ...renderLines(h(DocCells, { statuses: ["approved", "draft", "done"], color }), 20, 1),
    ...renderLines(h(Card, { title: "NBR-0001 slug", pills: ["p"], facts: [["Branch", "feat/x"]], width: 30, height: 4, focus: "only", color }), 30, 4),
    ...renderLines(h(TabBar, { tabs: TABS, active: 1, width: 40, color }), 40, 1),
    ...renderLines(h(StackedBar, { parts: [{ count: 3, tone: "success" }, { count: 0, tone: "warning" }, { count: 1, tone: "danger" }], width: 12, color }), 12, 1),
    ...renderLines(h(SelectedRow, { text: "a row", width: 12, selected: true, color }), 12, 1),
    ...renderLines(h(StatusBar, statusBar), 40, 1),
    ...renderLines(h(WarningLine, { message: "careful", width: 20, color }), 20, 1),
  ];
}

test("a surface and a strip fill every cell of their width with their tone", () => {
  const surface = renderLines(h(Surface, { lines: ["short", "\u001b[1mbold\u001b[0m text"], width: 16, height: 3, tone: "surface1", color: true }), 16, 3);
  assert.deepEqual(surface.map(plain), [" short          ", " bold text      ", "                "]);
  for (const line of surface) {
    const chars = styledChars(line);
    assert.equal(chars.length, 16);
    assert.ok(chars.every(({ styles }) => styles.has(bg("surface1"))), line);
  }
  assert.ok(stylesAt(surface[1], "bold")?.has(1));
  assert.ok(!stylesAt(surface[1], "text")?.has(1), "a style inside ends before the fill goes on");

  const [strip] = renderLines(h(Strip, { left: "2026-11-24", right: "watcher on", width: 30, tone: "base", color: true }), 30, 1);
  assert.equal(plain(strip), `2026-11-24${" ".repeat(10)}watcher on`);
  assert.ok(styledChars(strip).every(({ styles }) => styles.has(bg("base"))), strip);
  const [cut] = renderLines(h(Strip, { left: "a long left text", right: "right", width: 12, tone: "base", color: false }), 12, 1);
  assert.equal(cut, "a lon… right");
});

test("pills are filled in their tone with colour and in brackets without", () => {
  for (const tone of ["accent", "success", "warning", "danger", "info", "neutral"] as const) {
    const [line] = renderLines(h(Pill, { label: tone, tone, color: true }), 20, 1);
    assert.equal(plain(line).trimEnd(), ` ${tone}`);
    const styles = stylesAt(line, tone);
    assert.ok(styles?.has(bg(tone)) && styles.has(1), `${tone}: ${line}`);
    const [noColor] = renderLines(h(Pill, { label: tone, tone, color: false }), 20, 1);
    assert.equal(noColor.trimEnd(), `[${tone}]`);
  }
});

test("document cells are coloured by status and become markers without colour", () => {
  const statuses = ["approved", "draft", "done", "abandoned", "missing", "invalid"];
  const [line] = renderLines(h(DocCells, { statuses, color: true }), 20, 1);
  const cells = styledChars(line).filter(({ char }) => char === "■");
  assert.deepEqual(cells.map(({ styles }) => [...styles].find((value) => typeof value === "string")), [
    fg("success"), fg("warning"), fg("info"), fg("neutral"), fg("neutral"), fg("danger"),
  ]);
  const [noColor] = renderLines(h(DocCells, { statuses, color: false }), 20, 1);
  assert.equal(noColor.trimEnd(), "● ○ ✓ ✗ · ?");
  assert.equal(visibleWidth(plain(line).trimEnd()), visibleWidth(noColor.trimEnd()));
});

test("a card shows its title, pills, and facts with dim labels on a surface", () => {
  const lines = renderLines(h(Card, {
    title: "NBR-0069 viewer-visual-language",
    pills: ["[spec approved]", "[queued]"],
    facts: [["Repository", "nautilus-bridge"], ["Branch", "feat/NBR-0069-viewer-visual-language"]],
    width: 40,
    height: 5,
    focus: "only",
    color: false,
  }), 40, 5);
  assert.deepEqual(lines.map((line) => line.trimEnd()), [
    " NBR-0069 viewer-visual-language",
    " [spec approved] [queued]",
    " Repository nautilus-bridge",
    " Branch     feat/NBR-0069-viewer-visual",
    "            -language",
  ]);
  const colored = renderLines(h(Card, {
    title: "NBR-0069 slug", pills: [], facts: [["Branch", "feat/x"]], width: 30, height: 3, focus: "only", color: true,
  }), 30, 3);
  assert.ok(stylesAt(colored[0], "NBR-0069")?.has(fg("accent")));
  assert.ok(stylesAt(colored[1], "Branch")?.has(fg("subtext")));
  assert.ok(stylesAt(colored[1], "feat/x")?.has(fg("text")));
  for (const line of colored) assert.ok(styledChars(line).every(({ styles }) => styles.has(bg("surface1"))), line);
});

test("the tab bar is a filled strip with the active tab in the accent colour", () => {
  for (const [active, name] of [[0, "Changes"], [1, "l Log"], [2, "r Readiness"]] as const) {
    const [colored] = renderLines(h(TabBar, { tabs: TABS, active, width: 60, color: true }), 60, 1);
    const text = plain(colored);
    assert.ok(text.indexOf("Changes") < text.indexOf("l Log") && text.indexOf("l Log") < text.indexOf("r Readiness"), text);
    assert.ok(stylesAt(colored, ` ${name} `)?.has(bg("accent")), colored);
    for (const other of ["Changes", "l Log", "r Readiness"].filter((label) => label !== name)) {
      assert.ok(stylesAt(colored, other)?.has(fg("subtext")), other);
    }
    assert.ok(styledChars(colored).every(({ styles }) => styles.has(bg("base")) || styles.has(bg("accent"))));
    const [noColor] = renderLines(h(TabBar, { tabs: TABS, active, width: 60, color: false }), 60, 1);
    assert.doesNotMatch(noColor, ANY_ESCAPE);
    assert.ok(noColor.includes(`[${name}]`), noColor);
    assert.equal((noColor.match(/\[/g) ?? []).length, 1);
  }
  const [narrow] = renderLines(h(TabBar, { tabs: TABS, active: 0, width: 12, color: false }), 12, 1);
  assert.equal(visibleWidth(narrow), 12);
  assert.ok(narrow.trimEnd().endsWith("…"), narrow);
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

  const parts = [{ count: 3, tone: "success" as const }, { count: 0, tone: "warning" as const }, { count: 1, tone: "danger" as const }];
  const [noColor] = renderLines(h(StackedBar, { parts, width: 12, color: false }), 12, 1);
  assert.equal(noColor, `${"█".repeat(9)}${"░".repeat(3)}`);
  const [colored] = renderLines(h(StackedBar, { parts, width: 12, color: true }), 12, 1);
  assert.equal(plain(colored), "█".repeat(12));
  const tones = styledChars(colored).map(({ styles }) => [...styles][0]);
  assert.deepEqual(tones, [...Array(9).fill(fg("success")), ...Array(3).fill(fg("danger"))]);
  const [one] = renderLines(h(StackedBar, { parts, width: 1, color: false }), 1, 1);
  assert.equal(one, "█");
  const [none] = renderLines(h(StackedBar, { parts: [{ count: 0, tone: "success" }], width: 4, color: false }), 4, 1);
  assert.equal(none, "    ");
});

test("a selected row is filled with an accent bar with colour and has a pointer without", () => {
  const [colored] = renderLines(h(SelectedRow, { text: "a \u001b[32mgreen\u001b[0m row", width: 16, selected: true, color: true }), 16, 1);
  assert.equal(plain(colored), "▌ a green row   ");
  assert.ok(stylesAt(colored, "▌")?.has(fg("accent")));
  assert.ok(styledChars(colored).every(({ styles }) => styles.has(bg("surface2"))), "the fill lasts after the styled part and fills the row");
  const [other] = renderLines(h(SelectedRow, { text: "a row", width: 16, selected: false, color: true }), 16, 1);
  assert.equal(other.trimEnd(), "  a row");
  assert.doesNotMatch(other, ANY_ESCAPE);
  const [pointer] = renderLines(h(SelectedRow, { text: "a row", width: 16, selected: true, color: false }), 16, 1);
  assert.equal(pointer.trimEnd(), "> a row");
  const [unselected] = renderLines(h(SelectedRow, { text: "a row", width: 16, selected: false, color: false }), 16, 1);
  assert.equal(unselected.trimEnd(), "  a row");
});

test("the status bar keeps the watcher pill and drops sync pills before keys", () => {
  const sync = (room: number) => (room >= 20 ? "[private synced <1m]" : room >= 9 ? "[private]" : "");
  const props = { keys: "↑↓ j/k move · q quit", action: "l log", watcher: { label: "watcher on", tone: "success" as const }, sync, color: false };
  const bar = (width: number) => renderLines(h(StatusBar, { ...props, width }), width, 1)[0];
  assert.equal(bar(80), `↑↓ j/k move · q quit · l log${" ".repeat(19)}[watcher on] [private synced <1m]`);
  assert.equal(bar(60), `↑↓ j/k move · q quit · l log${" ".repeat(10)}[watcher on] [private]`);
  assert.equal(bar(46).trimEnd(), "↑↓ j/k move · q quit · l log      [watcher on]");
  assert.equal(bar(30).trimEnd(), "↑↓ j/k m… · l log [watcher on]");
  assert.equal(bar(18).trimEnd(), "l log [watcher on]");
  assert.equal(bar(12).trimEnd(), "[watcher on]");
  assert.equal(renderLines(h(StatusBar, { ...props, keepAction: true, width: 14 }), 14, 1)[0], "l log [watche…");
  const [colored] = renderLines(h(StatusBar, { ...props, color: true, width: 60 }), 60, 1);
  assert.ok(stylesAt(colored, "watcher on")?.has(bg("success")));
  assert.ok(stylesAt(colored, "j/k")?.has(bg("surface1")));
  assert.ok(styledChars(colored).every(({ styles }) => styles.has(bg("surface1")) || styles.has(bg("success"))));
});

test("the warning line is cut to the width", () => {
  const [warning] = renderLines(h(WarningLine, { message: "a warning that is too long", width: 16, color: true }), 16, 1);
  assert.equal(plain(warning), "⚠ a warning tha…");
  assert.ok(stylesAt(warning, "warning")?.has(fg("warning")));
  const [noColor] = renderLines(h(WarningLine, { message: "sync", width: 16, color: false }), 16, 1);
  assert.equal(noColor.trimEnd(), "warning: sync");
});

test("parts write palette colours with colour and no escape without", () => {
  const colored = everyPart(true).join("\n");
  assert.match(colored, /\u001b\[[0-9;]*48;2;/);
  assert.doesNotMatch(everyPart(false).join("\n"), ANY_ESCAPE);
});
