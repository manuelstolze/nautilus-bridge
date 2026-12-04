const READ_LIMIT = 4096;
const EXCERPT_LIMIT = 200;
const REDACTED = "[redacted]";
const SECRET_KEYS = "token|secret|password|passwd|api_key|apikey|authorization|cookie|credential";
const SECRET_PATTERNS: Array<[RegExp, string]> = [
  [new RegExp(`([\\w-]*(?:${SECRET_KEYS})[\\w-]*["']?[ \\t]*[=:][ \\t]*["']?)(?:Bearer[ \\t]+)?[^\\s,;"'&}]+`, "gi"), `$1${REDACTED}`],
  [/\b(Bearer[ \t]+)[^\s,;"'&}]+/gi, `$1${REDACTED}`],
  [/\b(?:ghp_|gho_|ghs_|github_pat_|glpat-|sk-|xoxb-|xoxp-)[\w-]+/g, REDACTED],
  [/[A-Za-z0-9+/]{40,}={0,2}/g, REDACTED],
];

// One short line of a command's output for a message: secret-like values
// replaced, control characters removed, cut to 200 characters with the full
// length noted, and `(empty output)` for nothing.
export function outputExcerpt(output: string): string {
  const line = redactSecrets(oneLine(withoutControlCharacters(firstPart(output)))).trim();
  if (line === "") return "(empty output)";
  return cut(line, output.length);
}

// Replaces secret-like values with `[redacted]`; keeps line breaks and the
// text around each value.
export function redactSecrets(text: string): string {
  return SECRET_PATTERNS.reduce((result, [pattern, replacement]) => result.replace(pattern, replacement), text);
}

function firstPart(output: string): string {
  return output.slice(0, READ_LIMIT);
}

function withoutControlCharacters(text: string): string {
  // eslint-disable-next-line no-control-regex
  return text.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, "");
}

function oneLine(text: string): string {
  return text.replace(/\s+/g, " ");
}

function cut(line: string, length: number): string {
  if (line.length <= EXCERPT_LIMIT) return line;
  return `${line.slice(0, EXCERPT_LIMIT)}… (${length} characters)`;
}
