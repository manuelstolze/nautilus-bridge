import { renderMermaidASCII, type AsciiRenderOptions } from "beautiful-mermaid";
import { RESET } from "./ui/text.ts";

const DIM = "\u001b[2m";
const FLOWCHART_LR = /^\s*flowchart\s+LR(?:\s|$)/im;
const NODE_LABEL = /\b([A-Za-z_][\w-]*)\s*(?:\[\s*(?:\(\s*)?|\(\s*(?:\[\s*)?|\{\s*)"((?:\\.|[^"\\])*)"/g;
const INLINE_CLASS = /\b([A-Za-z_][\w-]*)\s*(?:\[[^\]]*\]|\([^)]*\)|\{[^}]*\})?\s*:::\s*([A-Za-z_][\w-]*)/g;
const CLASS_DEFINITION = /^\s*classDef\s+([A-Za-z_][\w-]*)\b/gm;
const CLASS_STATEMENT = /^\s*class\s+([\w,\s-]+?)\s+([A-Za-z_][\w-]*)\s*;?\s*$/gm;

export type DiagramResult =
  { ok: true; lines: string[]; legend?: string | undefined } | { ok: false; reason: string; source: string[] };

type DiagramRenderer = (source: string, options: AsciiRenderOptions) => string;

const RENDER_OPTIONS: AsciiRenderOptions = {
  paddingX: 2,
  paddingY: 1,
  boxBorderPadding: 0,
  colorMode: "none",
};

function firstLabelLine(label: string): string {
  return label
    .replace(/<br\s*\/?\s*>/gi, "\n")
    .split(/\r?\n/, 1)[0]
    .replace(/<[^>]*>/g, "")
    .replace(/&nbsp;/gi, " ")
    .trim();
}

function classLegend(source: string, color: boolean): string | undefined {
  const labels = new Map<string, string>();
  for (const match of source.matchAll(NODE_LABEL)) {
    labels.set(match[1], firstLabelLine(match[2]));
  }

  const classes = [...new Set([...source.matchAll(CLASS_DEFINITION)].map((match) => match[1]))];
  if (classes.length === 0) return undefined;
  const members = new Map(classes.map((name) => [name, [] as string[]]));
  const assign = (node: string, className: string) => {
    const nodes = members.get(className);
    if (!nodes) return;
    const label = labels.get(node) || node;
    if (!nodes.includes(label)) nodes.push(label);
  };

  for (const match of source.matchAll(INLINE_CLASS)) assign(match[1], match[2]);
  for (const match of source.matchAll(CLASS_STATEMENT)) {
    for (const node of match[1]
      .split(",")
      .map((part) => part.trim())
      .filter(Boolean))
      assign(node, match[2]);
  }

  const colors: Record<string, string> = { new: "\u001b[32m", changed: "\u001b[33m", removed: "\u001b[31m" };
  const entries = classes.flatMap((name) => {
    const nodes = members.get(name) ?? [];
    if (nodes.length === 0) return [];
    const label = color && colors[name] ? `${colors[name]}${name}${RESET}` : name;
    return [`${label}: ${nodes.join(", ")}`];
  });
  return entries.length > 0 ? entries.join(" · ") : undefined;
}

function errorReason(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  return (
    message
      .replace(/\u001b\[[0-9;?]*[ -/]*[@-~]/g, "")
      .replace(/[\u0000-\u001f\u007f-\u009f]+/g, " ")
      .replace(/\s+/g, " ")
      .trim() || "unknown error"
  );
}

export function renderDiagram(
  source: string,
  color: boolean,
  renderer: DiagramRenderer = renderMermaidASCII,
): DiagramResult {
  try {
    if (!FLOWCHART_LR.test(source)) throw new Error("unsupported diagram type");
    const rendered = renderer(source, RENDER_OPTIONS);
    const lines = rendered.split(/\r?\n/);
    if (lines.every((line) => line.trim() === "")) throw new Error("diagram renderer returned no output");
    return { ok: true, lines, legend: classLegend(source, color) };
  } catch (error) {
    const reason = errorReason(error);
    return {
      ok: false,
      reason: color
        ? `${DIM}diagram could not be rendered: ${reason}${RESET}`
        : `diagram could not be rendered: ${reason}`,
      source: source.split(/\r?\n/),
    };
  }
}
