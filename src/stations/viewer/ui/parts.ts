// The viewer's shared Ink parts: a panel, a tab bar, a status badge, a
// stacked bar, a selected row, and the help and warning lines. Each takes
// only props and a colour flag, has a form without colour for NO_COLOR, and
// knows nothing about changes or readiness. Styles come from the palette as
// SGR codes in the text, so Ink measures and clips them but adds none.
//
// Ink components are written with React.createElement, because Node runs the
// Bridge's TypeScript without JSX or a build step.

import React from "react";
import { Box, Text } from "ink";
import { paint, sgr, type ColorName } from "./palette.ts";
import { fitText, RESET, visibleWidth } from "./text.ts";

export const h = React.createElement;

const FOCUS: Parameters<typeof paint>[1] = ["bold", "green"];

// One row of text that Ink cuts at the width instead of wrapping it.
function Row({ text }: { text: string }): React.ReactElement {
  return h(Text, { wrap: "truncate-end" }, text);
}

export type PanelProps = {
  title: string;
  lines: string[];
  width: number;
  height: number;
  focused: boolean;
  color: boolean;
};

export type PanelBorder = { top: string; side: string; bottom: string };

// The panel's rounded border with the title in its top border. A focused
// panel's border is green and bold with colour, and its title has a star
// before it without colour. A title too long for the border is cut.
export function panelBorder({ title, width, focused, color }: Pick<PanelProps, "title" | "width" | "focused" | "color">): PanelBorder {
  const inner = Math.max(0, width - 2);
  const border = (text: string) => paint(text, focused ? FOCUS : [], color);
  const label = focused && !color ? `* ${title}` : title;
  const spaced = ` ${label} `;
  const titleText = inner < 3 ? "" : visibleWidth(spaced) > inner - 2 ? fitText(spaced, inner - 2) : spaced;
  const titleWidth = titleText ? visibleWidth(titleText) + 1 : 0;
  return {
    top: border(`╭${titleText ? `─${titleText}` : ""}${"─".repeat(Math.max(0, inner - titleWidth))}╮`),
    side: border("│"),
    bottom: border(`╰${"─".repeat(inner)}╯`),
  };
}

// A bordered panel of a fixed size. Its lines are clipped to the inside, and
// a styled line is reset at the panel edge.
export function Panel({ title, lines, width, height, focused, color }: PanelProps): React.ReactElement {
  const boxWidth = Math.max(0, width);
  const boxHeight = Math.max(0, height);
  if (boxWidth < 2 || boxHeight === 0) return h(Box, { width: boxWidth, height: boxHeight, flexShrink: 0 });
  const inner = boxWidth - 2;
  const inside = Math.max(0, boxHeight - 2);
  const { top, side, bottom } = panelBorder({ title, width: boxWidth, focused, color });
  const sides = Array.from({ length: inside }, () => side).join("\n");
  const content = lines.slice(0, inside);
  const body = Array.from({ length: inside }, (_, index) => fitText(content[index] ?? "", inner)).join("\n");
  return h(
    Box,
    { flexDirection: "column", width: boxWidth, height: boxHeight, flexShrink: 0 },
    h(Row, { text: top }),
    inside > 0
      ? h(
        Box,
        { flexDirection: "row", height: inside },
        h(Text, null, sides),
        inner > 0 ? h(Box, { width: inner, height: inside, overflow: "hidden" }, h(Text, { wrap: "truncate-end" }, body)) : null,
        h(Text, null, sides),
      )
      : null,
    boxHeight >= 2 ? h(Row, { text: bottom }) : null,
  );
}

export type Tab = { key?: string; label: string };

// The tabs in one row. The active tab is in reverse video and bold with
// colour, and in brackets without; the others are padded to the same width.
export function tabBarText(tabs: Tab[], active: number, width: number, color: boolean): string {
  const parts = tabs.map((tab, index) => {
    const name = tab.key ? `${tab.key} ${tab.label}` : tab.label;
    if (index !== active) return ` ${name} `;
    return color ? paint(` ${name} `, ["reverse", "bold"], true) : `[${name}]`;
  });
  return fitText(parts.join(" "), width).trimEnd();
}

export function TabBar({ tabs, active, width, color }: { tabs: Tab[]; active: number; width: number; color: boolean }): React.ReactElement {
  return h(Box, { width: Math.max(0, width), height: 1, flexShrink: 0 }, h(Row, { text: tabBarText(tabs, active, width, color) }));
}

// A short status label. With colour it is the tone in reverse video and
// bold; without colour it is in brackets.
export function badgeText(label: string, tone: ColorName, color: boolean): string {
  return color ? paint(` ${label} `, ["reverse", "bold", tone], true) : `[${label}]`;
}

export function Badge({ label, tone, color }: { label: string; tone: ColorName; color: boolean }): React.ReactElement {
  return h(Row, { text: badgeText(label, tone, color) });
}

export type BarPart = { count: number; tone: ColorName };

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

export function StackedBar({ parts, width, color }: { parts: BarPart[]; width: number; color: boolean }): React.ReactElement {
  return h(Row, { text: stackedBarText(parts, width, color) });
}

const REVERSE = sgr("reverse");

// Reverse video across a whole line, also after the resets of styled parts.
export function reverseVideo(text: string): string {
  return `${REVERSE}${text.replaceAll(RESET, `${RESET}${REVERSE}`)}${RESET}`;
}

// A row of a list fitted to the width. The selected row is in reverse video
// with colour, and starts with "> " without colour.
export function selectedRowText(text: string, width: number, selected: boolean, color: boolean): string {
  if (!color) return fitText(`${selected ? "> " : "  "}${text}`, width);
  return selected ? reverseVideo(fitText(text, width)) : fitText(text, width);
}

export function SelectedRow({ text, width, selected, color }: { text: string; width: number; selected: boolean; color: boolean }): React.ReactElement {
  return h(Row, { text: selectedRowText(text, width, selected, color) });
}

// The help line: the keys and status of the screen, cut to the width.
export function HelpLine({ text, width }: { text: string; width: number }): React.ReactElement {
  return h(Box, { width: Math.max(0, width), height: 1, flexShrink: 0 }, h(Row, { text: fitText(text, width) }));
}

export function warningText(message: string, width: number, color: boolean): string {
  return fitText(`${color ? "⚠ " : "warning: "}${message}`, width).trimEnd();
}

// One warning line above the help line.
export function WarningLine({ message, width, color }: { message: string; width: number; color: boolean }): React.ReactElement {
  return h(Box, { width: Math.max(0, width), height: 1, flexShrink: 0 }, h(Row, { text: warningText(message, width, color) }));
}
