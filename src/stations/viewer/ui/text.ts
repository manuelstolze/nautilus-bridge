// Text helpers for the viewer's content. Width is measured in code points.
// ANSI style sequences count as no width and are kept whole.

export const RESET = "\u001b[0m";
const STYLE = /^\u001b\[[0-9;]*m/;

// The number of columns a text takes, without its style sequences.
export function visibleWidth(text: string): number {
  return Array.from(text.replace(/\u001b\[[0-9;]*m/g, "")).length;
}

// Cuts a text to a width, ending with "…" when it is too long, and pads it
// with spaces. Style sequences stay whole, and a styled text is reset before
// the padding, so its style never reaches past the given width.
export function fitText(text: string, width: number): string {
  const safeWidth = Math.max(0, Math.floor(width));
  const styled = text.includes("\u001b[");
  const overflow = visibleWidth(text) > safeWidth;
  const limit = overflow ? Math.max(0, safeWidth - 1) : safeWidth;
  let result = "";
  let used = 0;
  let rest = text;
  while (rest.length > 0) {
    const style = STYLE.exec(rest);
    if (style) {
      result += style[0];
      rest = rest.slice(style[0].length);
      continue;
    }
    const character = String.fromCodePoint(rest.codePointAt(0) ?? 0);
    if (used >= limit) break;
    result += character;
    used += 1;
    rest = rest.slice(character.length);
  }
  if (overflow && safeWidth > 0) {
    result += "…";
    used += 1;
  }
  return `${result}${styled ? RESET : ""}${" ".repeat(Math.max(0, safeWidth - used))}`;
}

// Slices a styled line by visible code-point columns. Styles that are active
// at the left edge are reopened, and a styled result always ends with RESET.
export function sliceColumns(text: string, start: number, width: number): string {
  const from = Math.max(0, Math.floor(start));
  const to = from + Math.max(0, Math.floor(width));
  const styled = text.includes("\u001b[");
  const activeStyles: string[] = [];
  let result = "";
  let column = 0;
  let started = false;
  let rest = text;

  while (rest.length > 0) {
    const style = STYLE.exec(rest);
    if (style) {
      const codes = style[0]
        .slice(2, -1)
        .split(";")
        .map((code) => Number(code || 0));
      if (codes.includes(0)) activeStyles.length = 0;
      if (codes.some((code) => code !== 0)) activeStyles.push(style[0]);
      if (started && column >= from && column < to) result += style[0];
      rest = rest.slice(style[0].length);
      continue;
    }

    const character = String.fromCodePoint(rest.codePointAt(0) ?? 0);
    if (column >= from && column < to) {
      if (!started) result += activeStyles.join("");
      result += character;
      started = true;
    }
    column += 1;
    rest = rest.slice(character.length);
  }

  return `${result}${styled ? RESET : ""}`;
}
