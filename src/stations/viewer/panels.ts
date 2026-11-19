// A small panel layer for the viewer, in the style of gocui: a panel is a
// rectangle with a rounded border, a title in its top border, content clipped
// to its inside, and a focused state. It knows nothing about changes, so later
// changes can add panels and bind actions to them.
//
// Width is measured in code points. ANSI style sequences in content are kept
// whole, count as no width, and are reset at the panel edge.

export type Rect = { x: number; y: number; width: number; height: number };

export type SplitLayout = { changes: Rect; details: Rect; document: Rect; help: Rect };

export type PanelOptions = {
  rect: Rect;
  title: string;
  lines: string[];
  focused: boolean;
  color: boolean;
};

export type PlacedPanel = { rect: Rect; rows: string[] };

export const RESET = "\u001b[0m";
const FOCUS_STYLE = "\u001b[1;32m";
const STYLE = /^\u001b\[[0-9;]*m/;

export const SPLIT_MIN_WIDTH = 100;
const LEFT_MIN_WIDTH = 44;
const CHANGES_MIN_CONTENT = 3;

// Splits the screen into the changes, details, and document panels and the
// help line. The details panel fits its content and shrinks first when the
// screen is short; the changes panel keeps at least three content rows.
export function splitLayout(width: number, height: number, detailsHeight: number, reservedRows = 0): SplitLayout {
  const screenWidth = Math.max(0, width);
  const area = Math.max(0, height - 1 - Math.max(0, reservedRows));
  const left = Math.min(screenWidth, Math.max(LEFT_MIN_WIDTH, Math.floor(screenWidth / 3)));
  const room = area - (CHANGES_MIN_CONTENT + 2);
  let details = Math.min(Math.max(0, detailsHeight) + 2, room);
  if (details < 3) details = 0;
  const changes = area - details;
  return {
    changes: { x: 0, y: 0, width: left, height: changes },
    details: { x: 0, y: changes, width: left, height: details },
    document: { x: left, y: 0, width: screenWidth - left, height: area },
    help: { x: 0, y: area + Math.max(0, reservedRows), width: screenWidth, height: Math.min(1, Math.max(0, height)) },
  };
}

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
      const codes = style[0].slice(2, -1).split(";").map((code) => Number(code || 0));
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

// Draws a panel as one string per row, each exactly the panel's width.
export function drawPanel({ rect, title, lines, focused, color }: PanelOptions): string[] {
  const width = Math.max(0, rect.width);
  const height = Math.max(0, rect.height);
  if (width < 2) return Array.from({ length: height }, () => " ".repeat(width));
  const inner = width - 2;
  const border = (text: string) => (focused && color ? `${FOCUS_STYLE}${text}${RESET}` : text);
  const label = focused && !color ? `* ${title}` : title;
  const spaced = ` ${label} `;
  const titleText = inner < 3 ? "" : visibleWidth(spaced) > inner - 2 ? fitText(spaced, inner - 2) : spaced;
  const titleWidth = titleText ? visibleWidth(titleText) + 1 : 0;
  const top = border(`╭${titleText ? `─${titleText}` : ""}${"─".repeat(inner - titleWidth)}╮`);
  const bottom = border(`╰${"─".repeat(inner)}╯`);
  const side = border("│");
  const rows: string[] = [];
  if (height >= 1) rows.push(top);
  for (let index = 0; index < height - 2; index += 1) {
    rows.push(`${side}${fitText(lines[index] ?? "", inner)}${side}`);
  }
  if (height >= 2) rows.push(bottom);
  return rows;
}

// Places panel rows side by side into full screen lines, with the help line
// last. Every line is exactly the screen width.
export function compose(width: number, height: number, panels: PlacedPanel[], help: string, warning?: string): string[] {
  const screenWidth = Math.max(0, width);
  const lines: string[] = [];
  const footerRows = warning === undefined ? 1 : 2;
  for (let y = 0; y < Math.max(0, height - footerRows); y += 1) {
    let line = "";
    let column = 0;
    const covering = panels
      .filter(({ rect }) => rect.width > 0 && y >= rect.y && y < rect.y + rect.height)
      .sort((left, right) => left.rect.x - right.rect.x);
    for (const { rect, rows } of covering) {
      if (rect.x < column) continue;
      line += " ".repeat(rect.x - column);
      line += fitText(rows[y - rect.y] ?? "", Math.min(rect.width, screenWidth - rect.x));
      column = Math.min(screenWidth, rect.x + rect.width);
    }
    lines.push(line + " ".repeat(Math.max(0, screenWidth - column)));
  }
  if (warning !== undefined && height >= 2) lines.push(fitText(warning, screenWidth));
  if (height >= 1) lines.push(fitText(help, screenWidth));
  return lines;
}
