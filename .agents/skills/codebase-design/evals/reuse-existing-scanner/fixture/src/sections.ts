export type Fence = { start: number; end: number | null; marker: string };
export type Section = { heading: string; lines: string[] };

const OPENING = /^ {0,3}(`{3,}|~{3,})(.*)$/;

// Finds fenced code blocks by CommonMark's rules: a fence closes only with the same
// character, at least as long as its opening, and without an info string.
export function scanFences(lines: string[]): Fence[] {
  const fences: Fence[] = [];
  let open: Fence | undefined;
  lines.forEach((line, index) => {
    if (open) {
      if (closes(line, open.marker)) {
        open.end = index;
        open = undefined;
      }
      return;
    }
    const match = OPENING.exec(line);
    if (!match || (match[1][0] === "`" && match[2].includes("`"))) return;
    open = { start: index, end: null, marker: match[1] };
    fences.push(open);
  });
  return fences;
}

// Splits a document into its `## ` sections. Headings inside code fences do not count.
export function parseSections(text: string): Section[] {
  const lines = text.split("\n");
  const inFence = new Set<number>();
  for (const fence of scanFences(lines)) {
    for (let index = fence.start; index <= (fence.end ?? lines.length - 1); index += 1) inFence.add(index);
  }
  const sections: Section[] = [];
  lines.forEach((line, index) => {
    if (!inFence.has(index) && line.startsWith("## ")) sections.push({ heading: line.slice(3).trim(), lines: [] });
    else sections.at(-1)?.lines.push(line);
  });
  return sections;
}

function closes(line: string, marker: string): boolean {
  const trimmed = line.trim();
  return /^ {0,3}(`{3,}|~{3,})\s*$/.test(line) && trimmed[0] === marker[0] && trimmed.length >= marker.length;
}
