// The text of the viewer's shared parts: fills, strips, pills, document
// cells, headings, cards, the tab bar, the selected row, the stacked bar, and
// the status and warning lines. Each is a pure function of its props and a
// colour flag, with a form without colour for NO_COLOR. view.ts measures and
// builds screens with them without loading Ink; ui/parts.ts draws them.

import { paint, sgr, type ColorName, type Token, type Tone } from "./palette.ts";
import { fitText, RESET, visibleWidth } from "./text.ts";

// A line cut or padded to the width on a filled background. Styled parts
// inside keep their own colours, and the fill returns after each of them.
export function fillLine(text: string, width: number, tone: Token, color: boolean, foreground: Token = "text"): string {
  const fitted = fitText(text, width);
  if (!color || width <= 0) return fitted;
  const open = sgr(`bg:${tone}`, foreground);
  return `${open}${fitted.replaceAll(RESET, `${RESET}${open}`)}${RESET}`;
}

// The text colour on each pill tone, chosen to read on the fill.
const PILL_TEXT: Record<Tone, Token> = {
  accent: "base",
  success: "base",
  warning: "base",
  danger: "text",
  info: "base",
  neutral: "text",
};

// A short label on a filled tone, or the label in brackets without colour.
// Both forms are the label's width plus two.
export function pillText(label: string, tone: Tone, color: boolean): string {
  return color ? paint(` ${label} `, [`bg:${tone}`, PILL_TEXT[tone], "bold"], true) : `[${label}]`;
}

// The tone of each document status. An unknown status reads as a problem.
const DOCUMENT_TONES: Record<string, Tone> = {
  approved: "success",
  draft: "warning",
  done: "info",
  abandoned: "neutral",
  missing: "neutral",
};

const DOCUMENT_MARKERS: Record<string, string> = {
  draft: "○",
  approved: "●",
  done: "✓",
  abandoned: "✗",
  missing: "·",
};

export function documentTone(status: string): Tone {
  return Object.hasOwn(DOCUMENT_TONES, status) ? DOCUMENT_TONES[status] : "danger";
}

// One small filled cell per document status with colour; without colour
// the markers ○ ● ✓ ✗ · and ? for an unknown status. Both are five columns
// wide for three statuses.
export function docCellsText(statuses: string[], color: boolean): string {
  return statuses.map((status) => {
    if (color) return paint("■", [documentTone(status)], true);
    return Object.hasOwn(DOCUMENT_MARKERS, status) ? DOCUMENT_MARKERS[status] : "?";
  }).join(" ");
}

// Labelled pills for the documents, such as " spec " in the status tone,
// or [spec approved] without colour.
export function docPillsText(documents: Array<[string, string]>, color: boolean): string[] {
  return documents.map(([name, status]) =>
    color ? pillText(name, documentTone(status), true) : pillText(`${name} ${status}`, "neutral", false));
}

export type Focus = "focused" | "unfocused" | "only";

// A heading in the accent colour and bold when its side has focus or is the
// only one, and dim when the other side has focus. Without colour a focused
// side's heading starts with a star.
export function headingText(text: string, focus: Focus, color: boolean): string {
  if (!color) return focus === "focused" ? `* ${text}` : text;
  return focus === "unfocused" ? paint(text, ["subtext"], true) : paint(text, ["accent", "bold"], true);
}

// A one-row strip on a fill: the left text, and the right text at the end.
// The left text is cut first.
export function stripText(left: string, right: string, width: number, tone: Token, color: boolean): string {
  const room = Math.max(0, width - visibleWidth(right) - (right ? 1 : 0));
  const leftText = visibleWidth(left) > room ? fitText(left, room) : left;
  const gap = Math.max(right ? 1 : 0, width - visibleWidth(leftText) - visibleWidth(right));
  return fillLine(`${leftText}${" ".repeat(gap)}${right}`, width, tone, color);
}

export type Tab = { key?: string; label: string };

// The tabs on a filled strip. The active tab is a block in the accent colour
// with colour, and in brackets without; the others show key and name dim.
export function tabBarText(tabs: Tab[], active: number, width: number, color: boolean): string {
  const parts = tabs.map((tab, index) => {
    const name = tab.key ? `${tab.key} ${tab.label}` : tab.label;
    if (index !== active) return color ? paint(` ${name} `, ["subtext"], true) : ` ${name} `;
    return color ? pillText(name, "accent", true) : `[${name}]`;
  });
  const text = parts.join(" ");
  return color ? fillLine(text, width, "base", true) : fitText(text, width).trimEnd();
}

// A row of a list. With colour the selected row is on the lighter surface
// with an accent bar at its left edge; without colour it starts with "> ".
// Every row keeps two columns for the bar or pointer.
export function selectedRowText(text: string, width: number, selected: boolean, color: boolean): string {
  if (!color) return fitText(`${selected ? "> " : "  "}${text}`, width);
  if (!selected) return fitText(`  ${text}`, width);
  return fillLine(`${paint("▌", ["accent"], true)} ${text}`, width, "surface2", true);
}

// ColorName is accepted until the readiness screen uses the tones.
export type BarPart = { count: number; tone: Tone | ColorName };

// The shades that tell the parts apart without colour, in part order.
export const BAR_SHADES = ["█", "▓", "░"] as const;

// Splits the width between the parts by their counts. Every part above zero
// gets at least one cell while the width allows; when it does not, the
// largest parts get the cells.
export function barCells(counts: number[], width: number): number[] {
  const cells = counts.map(() => 0);
  const total = counts.reduce((sum, count) => sum + Math.max(0, count), 0);
  const room = Math.max(0, Math.floor(width));
  const shown = counts.map((count, index) => ({ count: Math.max(0, count), index })).filter(({ count }) => count > 0);
  if (total === 0 || room === 0) return cells;
  if (room < shown.length) {
    const largest = [...shown].sort((left, right) => right.count - left.count || left.index - right.index).slice(0, room);
    for (const { index } of largest) cells[index] = 1;
    return cells;
  }
  for (const { index } of shown) cells[index] = 1;
  const rest = room - shown.length;
  const shares = shown.map(({ count, index }) => ({ index, exact: (count / total) * rest }));
  for (const share of shares) cells[share.index] += Math.floor(share.exact);
  let left = rest - shares.reduce((sum, share) => sum + Math.floor(share.exact), 0);
  const byRemainder = [...shares].sort((a, b) => (b.exact % 1) - (a.exact % 1) || a.index - b.index);
  for (const share of byRemainder) {
    if (left <= 0) break;
    cells[share.index] += 1;
    left -= 1;
  }
  return cells;
}

// A bar of the given width with one run of cells per part. With colour each
// run is a block in its tone; without colour the runs use different shades.
export function stackedBarText(parts: BarPart[], width: number, color: boolean): string {
  const cells = barCells(parts.map(({ count }) => count), width);
  const used = cells.reduce((sum, count) => sum + count, 0);
  const runs = parts.map((part, index) => {
    if (cells[index] === 0) return "";
    if (!color) return BAR_SHADES[index % BAR_SHADES.length].repeat(cells[index]);
    return paint("█".repeat(cells[index]), [part.tone], true);
  });
  return `${runs.join("")}${" ".repeat(Math.max(0, Math.floor(width) - used))}`;
}

// Puts items on lines of at most width columns, separated by separator.
// Lines after the first are indented by the prefix's width.
export function wrapItems(prefix: string, items: string[], width: number, separator = " · "): string[] {
  const indent = " ".repeat(visibleWidth(prefix));
  const lines: string[] = [];
  let line = prefix;
  let empty = true;
  for (const item of items) {
    const candidate = empty ? `${line}${item}` : `${line}${separator}${item}`;
    if (!empty && visibleWidth(candidate) > width) {
      lines.push(line);
      line = `${indent}${item}`;
    } else {
      line = candidate;
    }
    empty = false;
  }
  lines.push(line);
  return lines;
}

const LABEL_WIDTH = 11;

export type CardProps = {
  title: string;
  pills: string[];
  facts: Array<[string, string]>;
  // Lines below the facts, such as Blocked by lines.
  notes?: string[];
  width: number;
  focus: Focus;
  color: boolean;
};

// A card's lines inside its padding: the title as a heading, the pills,
// then each fact with a dim label and a normal value, wrapped to the width.
export function cardText({ title, pills, facts, notes = [], width, focus, color }: CardProps): string[] {
  const inner = Math.max(1, width);
  const lines = [fitText(headingText(title, focus, color), inner).trimEnd()];
  if (pills.length > 0) lines.push(...wrapItems("", pills, inner, " "));
  for (const [label, value] of facts) {
    const labelText = paint(label.padEnd(LABEL_WIDTH), ["subtext"], color);
    lines.push(...wrapPlain(value, Math.max(1, inner - LABEL_WIDTH)).map((part, index) =>
      `${index === 0 ? labelText : " ".repeat(LABEL_WIDTH)}${part}`));
  }
  for (const note of notes) lines.push(...wrapPlain(note, inner));
  return lines;
}

// Cuts a plain text into lines of at most width code points.
export function wrapPlain(text: string, width: number): string[] {
  const characters = Array.from(text);
  const safeWidth = Math.max(1, width);
  if (characters.length === 0) return [""];
  const result: string[] = [];
  for (let offset = 0; offset < characters.length; offset += safeWidth) {
    result.push(characters.slice(offset, offset + safeWidth).join(""));
  }
  return result;
}

export type StatusBarProps = {
  // The keys of the current screen, cut first.
  keys: string;
  // The key that leaves or switches the screen, kept while the width allows.
  action: string;
  // The watcher pill, always shown.
  watcher: { label: string; tone: Tone };
  // The sync pills for the room left, dropped before the keys.
  sync?: (room: number) => string;
  // Whether the action stays with the pill when nothing else fits.
  keepAction?: boolean;
  width: number;
  color: boolean;
};

// The status bar: the keys and the action on the left, then the watcher pill
// and the sync pills at the right end, on a surface fill.
export function statusBarText({ keys, action, watcher, sync, keepAction = false, width, color }: StatusBarProps): string {
  const pill = pillText(watcher.label, watcher.tone, color);
  const fill = (text: string) => fillLine(text, width, "surface1", color);
  const minimum = `${action} ${pill}`;
  if (width < visibleWidth(minimum)) return fill(keepAction ? minimum : pill);
  const room = width - visibleWidth(minimum) - 3;
  const prefix = room > 0 ? fitText(keys, room).trimEnd() : "";
  const left = prefix ? `${prefix} · ${action}` : action;
  const syncRoom = width - visibleWidth(left) - visibleWidth(pill) - 2;
  const items = sync && syncRoom > 0 ? sync(syncRoom) : "";
  return fill(stripLine(left, items ? `${pill} ${items}` : pill, width));
}

function stripLine(left: string, right: string, width: number): string {
  return `${left}${" ".repeat(Math.max(1, width - visibleWidth(left) - visibleWidth(right)))}${right}`;
}

// One warning line above the status bar.
export function warningText(message: string, width: number, color: boolean): string {
  if (!color) return fitText(`warning: ${message}`, width).trimEnd();
  return fillLine(paint(fitText(`⚠ ${message}`, width).trimEnd(), ["warning"], true), width, "base", true);
}
