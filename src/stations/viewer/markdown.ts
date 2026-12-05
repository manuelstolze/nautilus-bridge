import { marked, type Token, type Tokens } from "marked";
import { renderDiagram } from "./diagram.ts";
import { sgr, type Token as PaletteToken } from "./ui/palette.ts";
import { RESET, sliceColumns, visibleWidth } from "./ui/text.ts";

// A rendered line: wrapped prose or a line that pans, and the surface it
// sits on across the content width, such as code and frontmatter.
export type RenderedLine = { text: string; mode: "wrap" | "pan"; fill?: PaletteToken };

const ANSI_STYLE = /\u001b\[[0-9;]*m/g;
const ESCAPE_SEQUENCE =
  /\u001b(?:\[[0-?]*[ -/]*[@-~]|\][^\u0007]*(?:\u0007|\u001b\\)|[PX^_].*?(?:\u0007|\u001b\\)|[@-_])/gs;
const BOLD = "\u001b[1m";
const ITALIC = "\u001b[3m";
const DIM = "\u001b[2m";
const CODE_COLOR = "\u001b[36m";
// Code blocks and frontmatter sit on this surface.
const CODE_FILL: PaletteToken = "surface1";

// Removes terminal control and escape sequences, while keeping line breaks
// and expanding tabs to four-column stops.
export function printable(text: string): string {
  let result = "";
  let column = 0;
  for (const character of text.replace(/\r\n?/g, "\n").replace(ESCAPE_SEQUENCE, "")) {
    if (character === "\n") {
      result += character;
      column = 0;
    } else if (character === "\t") {
      const spaces = 4 - (column % 4);
      result += " ".repeat(spaces);
      column += spaces;
    } else if (!/[\u0000-\u001f\u007f-\u009f]/.test(character)) {
      result += character;
      column += 1;
    }
  }
  return result;
}

function style(text: string, code: string, color: boolean): string {
  if (!color || text === "") return text;
  return `${code}${text.replaceAll(RESET, `${RESET}${code}`)}${RESET}`;
}

function plainText(text: string): string {
  return text.replace(ANSI_STYLE, "");
}

function wrapStyled(text: string, width: number, firstPrefix = "", nextPrefix = firstPrefix): string[] {
  const limit = Math.max(1, Math.floor(width));
  const plain = plainText(text);
  const parts = plain.match(/\n|[^\S\n]+|[^\s]+/gu) ?? [];
  const lines: string[] = [];
  let current = firstPrefix;
  let currentWidth = visibleWidth(firstPrefix);
  let pendingSpace = false;
  let column = 0;
  let hasWord = false;

  const finish = () => {
    lines.push(current);
    current = nextPrefix;
    currentWidth = visibleWidth(nextPrefix);
    pendingSpace = false;
    hasWord = false;
  };

  for (const part of parts) {
    const partWidth = Array.from(part).length;
    const partStart = column;
    column += partWidth;
    if (part === "\n") {
      finish();
      continue;
    }
    if (/^\s+$/u.test(part)) {
      pendingSpace = true;
      continue;
    }

    const gap = pendingSpace && hasWord ? 1 : 0;
    if (hasWord && currentWidth + gap + partWidth > limit) finish();
    const separator = hasWord && pendingSpace ? " " : "";
    if (separator) currentWidth += 1;
    current += separator;
    pendingSpace = false;

    let offset = 0;
    while (offset < partWidth) {
      const available = Math.max(1, limit - currentWidth);
      const count = Math.min(partWidth - offset, available);
      current += sliceColumns(text, partStart + offset, count);
      currentWidth += count;
      offset += count;
      hasWord = true;
      if (offset < partWidth) finish();
    }
  }

  if (current !== "" || lines.length === 0) lines.push(current);
  return lines;
}

function inlineText(tokens: Token[], color: boolean): string {
  return tokens
    .map((token) => {
      switch (token.type) {
        case "text": {
          const value = token as Tokens.Text;
          return value.tokens ? inlineText(value.tokens, color) : value.text;
        }
        case "escape":
          return (token as Tokens.Escape).text;
        case "strong":
          return style(inlineText((token as Tokens.Strong).tokens, color), BOLD, color);
        case "em":
          return style(inlineText((token as Tokens.Em).tokens, color), ITALIC, color);
        case "del":
          return style(inlineText((token as Tokens.Del).tokens, color), "\u001b[9m", color);
        case "codespan":
          return style((token as Tokens.Codespan).text, CODE_COLOR, color);
        case "link": {
          const link = token as Tokens.Link;
          const label = link.tokens.length > 0 ? inlineText(link.tokens, color) : link.text;
          const url = style(`(${link.href})`, DIM, color);
          return `${label} ${url}`;
        }
        case "image": {
          const image = token as Tokens.Image;
          return `${image.text} (${image.href})`;
        }
        case "br":
          return "\n";
        case "html":
          return (token as Tokens.HTML | Tokens.Tag).text.replace(/<[^>]*>/g, "");
        case "checkbox":
          return (token as Tokens.Checkbox).checked ? "☑" : "☐";
        default: {
          const value = token as Tokens.Generic;
          if (value.tokens) return inlineText(value.tokens, color);
          if (typeof value.text === "string") return value.text;
          return "";
        }
      }
    })
    .join("");
}

function rendered(text: string, mode: RenderedLine["mode"] = "wrap", fill?: PaletteToken): RenderedLine {
  return fill ? { text, mode, fill } : { text, mode };
}

// Code lines pan. With colour they sit on a fill; without colour a bar marks
// them.
function codeLines(text: string, color: boolean): RenderedLine[] {
  const source = text.replace(/\n$/, "").split("\n");
  return source.map((line) => (color ? rendered(`  ${line}`, "pan", CODE_FILL) : rendered(`│ ${line}`, "pan")));
}

function renderCode(token: Tokens.Code, width: number, color: boolean): RenderedLine[] {
  if (token.lang?.trim().toLowerCase() === "mermaid") {
    const diagram = renderDiagram(token.text, color);
    if (!diagram.ok) {
      return [
        ...wrapStyled(diagram.reason, width).map((line) => rendered(line)),
        ...codeLines(diagram.source.join("\n"), color),
      ];
    }
    const lines = diagram.lines.map((line) => rendered(line, "pan"));
    if (diagram.legend) lines.push(...wrapStyled(diagram.legend, width).map((line) => rendered(line)));
    return lines;
  }
  return codeLines(token.text, color);
}

function allocateColumns(natural: number[], width: number): { widths: number[]; padding: number } {
  const count = natural.length;
  const padding = width >= count * 3 + 1 ? 1 : 0;
  const budget = Math.max(0, width - count - 1 - count * padding * 2);
  const widths = Array(count).fill(0) as number[];
  for (let remaining = budget; remaining > 0;) {
    let changed = false;
    for (let index = 0; index < count && remaining > 0; index += 1) {
      if (widths[index] < natural[index]) {
        widths[index] += 1;
        remaining -= 1;
        changed = true;
      }
    }
    if (!changed) break;
  }
  return { widths, padding };
}

function renderTable(token: Tokens.Table, width: number, color: boolean): RenderedLine[] {
  const count = Math.max(token.header.length, ...token.rows.map((row) => row.length), 1);
  const cells = [token.header, ...token.rows].map((row) =>
    Array.from({ length: count }, (_, index) => {
      const cell = row[index];
      if (!cell) return "";
      const text = inlineText(cell.tokens, color);
      return cell.header ? style(text, BOLD, color) : text;
    }),
  );
  const natural = Array.from({ length: count }, (_, column) =>
    Math.max(1, ...cells.map((row) => visibleWidth(row[column]))),
  );
  const { widths, padding } = allocateColumns(natural, width);
  const border = (left: string, middle: string, right: string) =>
    `${left}${widths.map((cellWidth) => "─".repeat(cellWidth + padding * 2)).join(middle)}${right}`;
  const output: RenderedLine[] = [rendered(border("┌", "┬", "┐"))];

  const rowLines = (row: string[]): string[] => {
    const wrapped = row.map((cell, index) => (widths[index] > 0 ? wrapStyled(cell, widths[index]) : [""]));
    const height = Math.max(1, ...wrapped.map((lines) => lines.length));
    return Array.from({ length: height }, (_, lineIndex) => {
      const content = wrapped.map((lines, index) => {
        const value = lines[lineIndex] ?? "";
        const cellWidth = widths[index];
        const alignment = token.align[index];
        const extra = Math.max(0, cellWidth - visibleWidth(value));
        const left = alignment === "right" ? extra : alignment === "center" ? Math.floor(extra / 2) : 0;
        const right = extra - left;
        return `${" ".repeat(padding + left)}${value}${" ".repeat(padding + right)}`;
      });
      return `│${content.join("│")}│`;
    });
  };

  for (let rowIndex = 0; rowIndex < cells.length; rowIndex += 1) {
    output.push(...rowLines(cells[rowIndex]).map((line) => rendered(line)));
    if (rowIndex === 0 && cells.length > 1) output.push(rendered(border("├", "┼", "┤")));
  }
  output.push(rendered(border("└", "┴", "┘")));
  return output;
}

function renderList(token: Tokens.List, width: number, color: boolean, indent = 0): RenderedLine[] {
  const output: RenderedLine[] = [];
  const leading = " ".repeat(indent);
  const firstNumber = typeof token.start === "number" ? token.start : 1;
  token.items.forEach((item, index) => {
    const marker = item.task ? `${item.checked ? "☑" : "☐"} ` : token.ordered ? `${firstNumber + index}. ` : "• ";
    const firstPrefix = `${leading}${marker}`;
    const continuation = " ".repeat(visibleWidth(firstPrefix));
    let first = true;
    for (const child of item.tokens) {
      if (child.type === "space" || child.type === "checkbox") continue;
      if (child.type === "list") {
        output.push(...renderList(child as Tokens.List, width, color, indent + 2));
        continue;
      }
      const content =
        child.type === "paragraph"
          ? inlineText((child as Tokens.Paragraph).tokens, color)
          : child.type === "text"
            ? inlineText([child], color)
            : undefined;
      if (content !== undefined) {
        output.push(
          ...wrapStyled(content, width, first ? firstPrefix : continuation, continuation).map((line) => rendered(line)),
        );
        first = false;
      } else {
        output.push(...renderBlock(child, width, color, indent + visibleWidth(marker)));
        first = false;
      }
    }
    if (first) output.push(rendered(firstPrefix.trimEnd()));
  });
  return output;
}

function renderBlockquote(token: Tokens.Blockquote, width: number, color: boolean): RenderedLine[] {
  const innerWidth = Math.max(1, width - 2);
  return renderBlocks(token.tokens, innerWidth, color).map((line) => {
    const prefix = color ? `${DIM}│ ${RESET}` : "│ ";
    return rendered(`${prefix}${line.text}`, line.mode);
  });
}

function headingLine(token: Tokens.Heading, width: number, color: boolean): RenderedLine[] {
  const marker = token.depth === 1 ? "◆ " : token.depth === 2 ? "◇ " : "";
  const heading = style(inlineText(token.tokens, color), color ? sgr("accent", "bold") : BOLD, color);
  return wrapStyled(heading, width, marker, " ".repeat(visibleWidth(marker))).map((line) => rendered(line));
}

function renderBlock(token: Token, width: number, color: boolean, indent = 0): RenderedLine[] {
  switch (token.type) {
    case "space":
      return [rendered("")];
    case "heading":
      return headingLine(token as Tokens.Heading, width, color);
    case "paragraph":
      return wrapStyled(inlineText((token as Tokens.Paragraph).tokens, color), width).map((line) => rendered(line));
    case "text":
      return wrapStyled(inlineText([token], color), width).map((line) => rendered(line));
    case "code":
      return renderCode(token as Tokens.Code, width, color);
    case "list":
      return renderList(token as Tokens.List, width, color, indent);
    case "blockquote":
      return renderBlockquote(token as Tokens.Blockquote, width, color);
    case "table":
      return renderTable(token as Tokens.Table, width, color);
    case "hr":
      return [rendered("─".repeat(Math.max(1, width)))];
    case "html": {
      const text = (token as Tokens.HTML).text.replace(/<[^>]*>/g, "");
      return text ? wrapStyled(text, width).map((line) => rendered(line)) : [];
    }
    default: {
      const value = token as Tokens.Generic;
      if (value.tokens) return renderBlocks(value.tokens, width, color);
      if (typeof value.text === "string") return wrapStyled(value.text, width).map((line) => rendered(line));
      return [];
    }
  }
}

function renderBlocks(tokens: Token[], width: number, color: boolean): RenderedLine[] {
  return tokens.flatMap((token) => renderBlock(token, width, color));
}

function wrapRawLine(line: string, width: number): string[] {
  const characters = Array.from(line);
  const limit = Math.max(1, Math.floor(width));
  if (characters.length === 0) return [""];
  const result: string[] = [];
  for (let offset = 0; offset < characters.length; offset += limit) {
    result.push(characters.slice(offset, offset + limit).join(""));
  }
  return result;
}

function frontmatterLines(lines: string[], width: number, color: boolean): RenderedLine[] {
  return lines.flatMap((line) =>
    wrapRawLine(line, width).map((part) =>
      color ? rendered(`${DIM}${part}${RESET}`, "wrap", CODE_FILL) : rendered(part),
    ),
  );
}

export function renderMarkdown(text: string, width: number, color: boolean): RenderedLine[] {
  const safe = printable(text);
  const source = safe.split("\n");
  let body = source;
  let frontmatter: string[] = [];
  if (source[0] === "---") {
    const close = source.findIndex((line, index) => index > 0 && line === "---");
    const end = close < 0 ? source.length : close + 1;
    frontmatter = source.slice(0, end);
    body = source.slice(end);
  }

  const renderedFrontmatter = frontmatterLines(frontmatter, width, color);
  const tokens = marked.lexer(body.join("\n"));
  const renderedBody = renderBlocks(tokens, width, color);
  const result = [...renderedFrontmatter, ...renderedBody];
  while (result[0]?.text === "") result.shift();
  while (result.at(-1)?.text === "") result.pop();
  return result;
}
