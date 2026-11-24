import { renderToString } from "ink";
import type { ReactNode } from "react";
import { visibleWidth } from "../../../../src/stations/viewer/ui/text.ts";

// Renders an Ink element as the terminal shows it: exactly `height` lines,
// each filled to `width` columns. Ink drops the spaces at the end of a line,
// which the terminal shows as blank, so they are added back here.
export function renderLines(element: ReactNode, width: number, height: number): string[] {
  const lines = renderToString(element, { columns: width }).split("\n").slice(0, Math.max(0, height));
  while (lines.length < height) lines.push("");
  return lines.map((line) => `${line}${" ".repeat(Math.max(0, width - visibleWidth(line)))}`);
}

// A visible character and the SGR codes active on it: 1 bold, 2 dim, 7
// reverse, and the colour codes.
export type StyledChar = { char: string; styles: ReadonlySet<number> };

const CLOSES: Readonly<Record<number, readonly number[]>> = {
  22: [1, 2],
  27: [7],
  39: [30, 31, 32, 33, 34, 35, 36, 37, 90, 91, 92, 93, 94, 95, 96, 97],
  49: [40, 41, 42, 43, 44, 45, 46, 47, 100, 101, 102, 103, 104, 105, 106, 107],
};

// Reads a styled line into its characters and their active styles, so tests
// check what a character looks like rather than how Ink spelled its codes.
export function styledChars(line: string): StyledChar[] {
  const active = new Set<number>();
  const result: StyledChar[] = [];
  for (const part of line.split(/(\u001b\[[0-9;]*m)/)) {
    const style = /^\u001b\[([0-9;]*)m$/.exec(part);
    if (!style) {
      for (const char of part) result.push({ char, styles: new Set(active) });
      continue;
    }
    for (const code of style[1].split(";").map((value) => Number(value || 0))) {
      if (code === 0) active.clear();
      else if (CLOSES[code]) for (const closed of CLOSES[code]) active.delete(closed);
      else active.add(code);
    }
  }
  return result;
}

// The styles on the first character of `text` in the line, or undefined
// when the line does not contain it.
export function stylesAt(line: string, text: string): ReadonlySet<number> | undefined {
  const chars = styledChars(line);
  const visible = chars.map(({ char }) => char).join("");
  const index = visible.indexOf(text);
  return index < 0 ? undefined : chars[Array.from(visible.slice(0, index)).length].styles;
}
