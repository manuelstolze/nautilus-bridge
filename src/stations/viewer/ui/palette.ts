// The viewer's palette: one fixed set of colours based on gruvbox dark, named
// by what they are for. The viewer writes each colour at the depth the
// terminal supports: 24-bit, the 256 colours, or the 16 ANSI colours. With
// NO_COLOR it writes no colour and no text style (ADR 0025).

import { RESET } from "./text.ts";

// Every colour of the viewer, in one table. Change a look here only.
export const PALETTE = {
  base: "#1d2021",
  surface0: "#282828",
  surface1: "#3c3836",
  surface2: "#504945",
  text: "#ebdbb2",
  subtext: "#a89984",
  accent: "#fe8019",
  success: "#98971a",
  warning: "#d79921",
  danger: "#cc241d",
  info: "#458588",
  neutral: "#665c54",
} as const;

export type Token = keyof typeof PALETTE;
export const TOKENS = Object.keys(PALETTE) as Token[];

// The tones of pills, cells, and marks.
export type Tone = "accent" | "success" | "warning" | "danger" | "info" | "neutral";

// The nearest of the 16 ANSI colours for each token, as its index 0-15.
// On a gruvbox terminal ANSI black is the background, so the surfaces can
// look flat at this depth.
const ANSI_16: Record<Token, number> = {
  base: 0,
  surface0: 0,
  surface1: 8,
  surface2: 8,
  text: 7,
  subtext: 7,
  accent: 11,
  success: 2,
  warning: 3,
  danger: 1,
  info: 4,
  neutral: 8,
};

export type ColorDepth = 24 | 256 | 16 | "none";
type Environment = Readonly<Record<string, string | undefined>>;

// The colour depth from the environment: none with NO_COLOR, 24-bit when
// COLORTERM says so, 256 colours when TERM names them, and 16 otherwise.
export function colorDepth(env: Environment): ColorDepth {
  if (Object.hasOwn(env, "NO_COLOR")) return "none";
  const colorTerm = (env.COLORTERM ?? "").toLowerCase();
  if (colorTerm === "truecolor" || colorTerm === "24bit") return 24;
  if ((env.TERM ?? "").includes("256color")) return 256;
  return 16;
}

// The depth the viewer draws colours at while colour is on. The viewer's
// colour flag decides whether colour is on at all.
let activeDepth: Exclude<ColorDepth, "none"> = depthWithColor(process.env);

function depthWithColor(env: Environment): Exclude<ColorDepth, "none"> {
  const { NO_COLOR: _ignored, ...rest } = env;
  const depth = colorDepth(rest);
  return depth === "none" ? 16 : depth;
}

// Sets the depth colours are written at and returns the one before.
export function setColorDepth(depth: Exclude<ColorDepth, "none">): Exclude<ColorDepth, "none"> {
  const previous = activeDepth;
  activeDepth = depth;
  return previous;
}

export function getColorDepth(): Exclude<ColorDepth, "none"> {
  return activeDepth;
}

export function rgb(token: Token): [number, number, number] {
  const hex = PALETTE[token].slice(1);
  return [0, 2, 4].map((offset) => Number.parseInt(hex.slice(offset, offset + 2), 16)) as [number, number, number];
}

const CUBE_LEVELS = [0, 95, 135, 175, 215, 255];

function nearestLevel(value: number): number {
  let best = 0;
  for (let index = 1; index < CUBE_LEVELS.length; index += 1) {
    if (Math.abs(CUBE_LEVELS[index] - value) < Math.abs(CUBE_LEVELS[best] - value)) best = index;
  }
  return best;
}

function distance(left: readonly number[], right: readonly number[]): number {
  return left.reduce((sum, value, index) => sum + (value - right[index]) ** 2, 0);
}

// The nearest of the 256 colours: the 6×6×6 cube from 16 or the grey ramp
// from 232, whichever is closer.
export function nearest256(token: Token): number {
  const color = rgb(token);
  const cube = color.map(nearestLevel);
  const cubeColor = cube.map((level) => CUBE_LEVELS[level]);
  const average = (color[0] + color[1] + color[2]) / 3;
  const grey = Math.max(0, Math.min(23, Math.round((average - 8) / 10)));
  const greyValue = 8 + grey * 10;
  return distance(color, [greyValue, greyValue, greyValue]) < distance(color, cubeColor)
    ? 232 + grey
    : 16 + cube[0] * 36 + cube[1] * 6 + cube[2];
}

// The SGR parameters of a token as a foreground or background colour at
// the given depth.
export function colorCode(token: Token, layer: "fg" | "bg", depth: Exclude<ColorDepth, "none"> = activeDepth): string {
  if (depth === 24) return `${layer === "fg" ? 38 : 48};2;${rgb(token).join(";")}`;
  if (depth === 256) return `${layer === "fg" ? 38 : 48};5;${nearest256(token)}`;
  const index = ANSI_16[token];
  const base = index < 8 ? 30 + index : 90 + index - 8;
  return String(layer === "fg" ? base : base + 10);
}

// The old 16-colour names, kept until every screen uses the tokens.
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
// A text style: an attribute, a token as the foreground, or bg: and a token
// as the background.
export type Style = Attribute | Token | `bg:${Token}` | ColorName | `bg:${ColorName}`;

export const COLOR_NAMES = Object.keys(FOREGROUND) as ColorName[];

function code(style: Style): string {
  if (Object.hasOwn(ATTRIBUTES, style)) return String(ATTRIBUTES[style as Attribute]);
  const background = style.startsWith("bg:");
  const name = background ? style.slice(3) : style;
  if (Object.hasOwn(PALETTE, name)) return colorCode(name as Token, background ? "bg" : "fg");
  const value = FOREGROUND[name as ColorName];
  return String(background ? value + 10 : value);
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
