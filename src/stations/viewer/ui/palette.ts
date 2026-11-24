// The only styles the viewer writes: the 16 ANSI foreground and background
// colours, reverse video, bold, and dim. They follow the terminal's theme.
// Panels keep the terminal background, so no 256-colour or truecolor code
// is ever written.

import { RESET } from "./text.ts";

const FOREGROUND = {
  black: 30,
  red: 31,
  green: 32,
  yellow: 33,
  blue: 34,
  magenta: 35,
  cyan: 36,
  white: 37,
  gray: 90,
  brightRed: 91,
  brightGreen: 92,
  brightYellow: 93,
  brightBlue: 94,
  brightMagenta: 95,
  brightCyan: 96,
  brightWhite: 97,
} as const;

const ATTRIBUTES = { bold: 1, dim: 2, reverse: 7 } as const;

export type ColorName = keyof typeof FOREGROUND;
export type Attribute = keyof typeof ATTRIBUTES;
export type Style = ColorName | `bg:${ColorName}` | Attribute;

export const COLOR_NAMES = Object.keys(FOREGROUND) as ColorName[];

function code(style: Style): number {
  if (style.startsWith("bg:")) return FOREGROUND[style.slice(3) as ColorName] + 10;
  if (Object.hasOwn(ATTRIBUTES, style)) return ATTRIBUTES[style as Attribute];
  return FOREGROUND[style as ColorName];
}

// One SGR sequence for the styles, in the given order.
export function sgr(...styles: Style[]): string {
  return styles.length === 0 ? "" : `\u001b[${styles.map(code).join(";")}m`;
}

// Styles a text and resets after it. Without colour the text stays as it is.
export function paint(text: string, styles: Style[], color: boolean): string {
  if (!color || styles.length === 0 || text === "") return text;
  return `${sgr(...styles)}${text}${RESET}`;
}

// Reverse video across a whole line, also after the resets of styled parts.
export function reverseVideo(text: string): string {
  const reverse = sgr("reverse");
  return `${reverse}${text.replaceAll(RESET, `${RESET}${reverse}`)}${RESET}`;
}
