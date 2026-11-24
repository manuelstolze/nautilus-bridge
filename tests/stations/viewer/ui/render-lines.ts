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
