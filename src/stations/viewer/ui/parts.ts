// The viewer's shared Ink parts: a surface, a strip, a pill, document cells,
// a card, a tab bar, a selected row, a stacked bar, and the status and
// warning lines. Each takes only props and a colour flag, has a form without
// colour for NO_COLOR, and knows nothing about changes or readiness. Their
// text comes from ui/style.ts with the palette's SGR codes in it, so Ink
// measures and clips them but adds none.
//
// Ink components are written with React.createElement, because Node runs the
// Bridge's TypeScript without JSX or a build step.

import React from "react";
import { Box, Text } from "ink";
import { paint, type ColorName, type Token, type Tone } from "./palette.ts";
import {
  cardText,
  docCellsText,
  fillLine,
  pillText,
  selectedRowText,
  stackedBarText,
  statusBarText,
  stripText,
  tabBarText,
  warningText,
  type BarPart,
  type CardProps,
  type StatusBarProps,
  type Tab,
} from "./style.ts";
import { fitText, visibleWidth } from "./text.ts";

export * from "./style.ts";

export const h = React.createElement;

// One row of text that Ink cuts at the width instead of wrapping it.
function Row({ text }: { text: string }): React.ReactElement {
  return h(Text, { wrap: "truncate-end" }, text);
}

// Rows of a fixed size, one line each.
function Rows({ lines, width, height }: { lines: string[]; width: number; height: number }): React.ReactElement {
  return h(
    Box,
    { flexDirection: "column", width: Math.max(0, width), height: Math.max(0, height), flexShrink: 0, overflow: "hidden" },
    ...lines.slice(0, Math.max(0, height)).map((line, index) => h(Row, { key: index, text: line })),
  );
}

export type SurfaceProps = { lines: string[]; width: number; height: number; tone: Token; color: boolean; padding?: number };

// The lines of a surface: each line after the padding, filled across the
// width, and filled empty rows below them to the height.
export function surfaceLines({ lines, width, height, tone, color, padding = 1 }: Omit<SurfaceProps, "padding"> & { padding?: number }): string[] {
  const safeHeight = Math.max(0, height);
  const pad = " ".repeat(Math.max(0, Math.min(padding, width)));
  const inner = Math.max(0, width - 2 * pad.length);
  return Array.from({ length: safeHeight }, (_, index) => {
    const line = lines[index];
    const text = line === undefined ? "" : `${pad}${fitText(line, inner)}`;
    return fillLine(text, width, tone, color);
  });
}

// A filled box of a given tone and size. Every row is filled to the width,
// so no terminal background shows through.
export function Surface(props: SurfaceProps): React.ReactElement {
  return h(Rows, { lines: surfaceLines(props), width: props.width, height: props.height });
}

export function Strip({ left, right = "", width, tone, color }: { left: string; right?: string; width: number; tone: Token; color: boolean }): React.ReactElement {
  return h(Rows, { lines: [stripText(left, right, width, tone, color)], width, height: 1 });
}

export function Pill({ label, tone, color }: { label: string; tone: Tone; color: boolean }): React.ReactElement {
  return h(Row, { text: pillText(label, tone, color) });
}

export function DocCells({ statuses, color }: { statuses: string[]; color: boolean }): React.ReactElement {
  return h(Row, { text: docCellsText(statuses, color) });
}

// A card on a surface: its title, pills, and facts, cut to its height.
export function Card(props: CardProps & { height: number; tone?: Token }): React.ReactElement {
  const { width, height, tone = "surface1", color } = props;
  return h(Surface, { lines: cardText({ ...props, width: Math.max(1, width - 2) }), width, height, tone, color });
}

export function TabBar({ tabs, active, width, color }: { tabs: Tab[]; active: number; width: number; color: boolean }): React.ReactElement {
  return h(Rows, { lines: [tabBarText(tabs, active, width, color)], width, height: 1 });
}

export function SelectedRow({ text, width, selected, color }: { text: string; width: number; selected: boolean; color: boolean }): React.ReactElement {
  return h(Row, { text: selectedRowText(text, width, selected, color) });
}

export function StackedBar({ parts, width, color }: { parts: BarPart[]; width: number; color: boolean }): React.ReactElement {
  return h(Row, { text: stackedBarText(parts, width, color) });
}

// One row that a screen built already, such as the status bar's text.
export function Line({ text, width }: { text: string; width: number }): React.ReactElement {
  return h(Rows, { lines: [fitText(text, width)], width, height: 1 });
}

export function StatusBar(props: StatusBarProps): React.ReactElement {
  return h(Rows, { lines: [statusBarText(props)], width: props.width, height: 1 });
}

// One warning line above the status bar.
export function WarningLine({ message, width, color }: { message: string; width: number; color: boolean }): React.ReactElement {
  return h(Rows, { lines: [warningText(message, width, color)], width, height: 1 });
}

// The parts below are the boxed design that the screens leave one by one.

const FOCUS: Parameters<typeof paint>[1] = ["bold", "green"];

export type PanelProps = {
  title: string;
  lines: string[];
  width: number;
  height: number;
  focused: boolean;
  color: boolean;
};

export type PanelBorder = { top: string; side: string; bottom: string };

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

export function badgeText(label: string, tone: ColorName, color: boolean): string {
  return color ? paint(` ${label} `, ["reverse", "bold", tone], true) : `[${label}]`;
}

