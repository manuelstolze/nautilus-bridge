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

// A visible character and the SGR codes active on it: the attributes as
// numbers (1 bold, 2 dim, 7 reverse), and the foreground and background as
// their code strings, such as "38;2;40;40;40" or "31".
export type StyledChar = { char: string; styles: ReadonlySet<number | string> };

const ATTRIBUTE_CLOSES: Readonly<Record<number, readonly number[]>> = { 22: [1, 2], 23: [3], 27: [7], 29: [9] };

function layerOf(code: string): "fg" | "bg" | undefined {
  const first = Number(code.split(";")[0]);
  if ((first >= 30 && first <= 38) || (first >= 90 && first <= 97)) return "fg";
  if ((first >= 40 && first <= 48) || (first >= 100 && first <= 107)) return "bg";
  return undefined;
}

// Reads a styled line into its characters and their active styles, so tests
// check what a character looks like rather than how Ink spelled its codes.
export function styledChars(line: string): StyledChar[] {
  const active = new Set<number | string>();
  const result: StyledChar[] = [];
  const clearLayer = (layer: "fg" | "bg") => {
    for (const value of active) if (typeof value === "string" && layerOf(value) === layer) active.delete(value);
  };
  for (const part of line.split(/(\u001b\[[0-9;]*m)/)) {
    const style = /^\u001b\[([0-9;]*)m$/.exec(part);
    if (!style) {
      for (const char of part) result.push({ char, styles: new Set(active) });
      continue;
    }
    const codes = style[1].split(";").map((value) => Number(value || 0));
    for (let index = 0; index < codes.length; index += 1) {
      const code = codes[index];
      if (code === 0) active.clear();
      else if (code === 39) clearLayer("fg");
      else if (code === 49) clearLayer("bg");
      else if (ATTRIBUTE_CLOSES[code]) for (const closed of ATTRIBUTE_CLOSES[code]) active.delete(closed);
      else if (code === 38 || code === 48) {
        const length = codes[index + 1] === 5 ? 2 : 4;
        const value = codes.slice(index, index + 1 + length).join(";");
        clearLayer(code === 38 ? "fg" : "bg");
        active.add(value);
        index += length;
      } else if (layerOf(String(code))) {
        clearLayer(layerOf(String(code))!);
        active.add(String(code));
      } else active.add(code);
    }
  }
  return result;
}

// The styles on the first character of `text` in the line, or undefined
// when the line does not contain it.
export function stylesAt(line: string, text: string): ReadonlySet<number | string> | undefined {
  const chars = styledChars(line);
  const visible = chars.map(({ char }) => char).join("");
  const index = visible.indexOf(text);
  return index < 0 ? undefined : chars[Array.from(visible.slice(0, index)).length].styles;
}
