#!/usr/bin/env node
// Checks relative links and anchors in the repository's tracked Markdown
// files and exits with code 1 when one is broken. It reads Markdown links,
// reference definitions, and HTML src, srcset, and href attributes, skips
// code spans and fenced blocks, and checks anchors by GitHub's heading slugs.
// Files that the package ships to the deck (guide/, RULES.md, templates/, and the
// bridge-* skills) may link only to files the package ships, which "files" in
// package.json lists.
// Run it from the repository root. It uses only Node and Git.
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, statSync } from "node:fs";
import { dirname, join, normalize } from "node:path";

// Example links in the engineering skills' format guides point nowhere.
const IGNORED_FILES = new Set([
  ".agents/skills/engineering/domain-modeling/ADR-FORMAT.md",
  ".agents/skills/engineering/domain-modeling/GLOSSARY-FORMAT.md",
]);

// The files that carry the deck's text. Their links must stay inside the package.
const SHIPPED_TEXT = [/^guide\//, /^RULES\.md$/, /^templates\//, /^\.agents\/skills\/bridge-[^/]+\//];
const shipped = JSON.parse(readFileSync("package.json", "utf8")).files ?? [];

const listed = spawnSync("git", ["ls-files", "-z", "--", "*.md"], { encoding: "utf8" });
if (listed.status !== 0) {
  console.error(`check-links: git ls-files failed: ${listed.stderr.trim()}`);
  process.exit(2);
}
const files = listed.stdout.split("\0").filter((file) => file && !IGNORED_FILES.has(file));

const slugCache = new Map();
const problems = [];
for (const file of files) {
  for (const { line, target } of linksOf(readFileSync(file, "utf8"))) {
    const problem = checkTarget(file, target) ?? checkShipped(file, target);
    if (problem) problems.push(`${file}:${line}: ${problem}`);
  }
}

if (problems.length > 0) {
  for (const problem of problems) console.error(problem);
  console.error(`check-links: ${problems.length} broken link${problems.length === 1 ? "" : "s"}`);
  process.exit(1);
}
console.log(`check-links: ${files.length} files, no broken links`);

// Returns a reason when a relative target or its anchor does not exist.
function checkTarget(file, target) {
  if (/^[a-z][a-z0-9+.-]*:/i.test(target) || target.startsWith("//")) return undefined;
  const [rawPath, anchor] = splitAnchor(target);
  const path = rawPath ? normalize(join(dirname(file), decodeURIComponent(rawPath))) : file;
  if (!existsSync(path)) return `missing file ${target}`;
  if (anchor === undefined || !path.endsWith(".md") || statSync(path).isDirectory()) return undefined;
  if (!slugsOf(path).has(decodeURIComponent(anchor).toLowerCase())) return `missing anchor ${target}`;
  return undefined;
}

// Returns a reason when a file that ships links to a path the package does not ship.
function checkShipped(file, target) {
  if (!SHIPPED_TEXT.some((pattern) => pattern.test(file))) return undefined;
  if (/^[a-z][a-z0-9+.-]*:/i.test(target) || target.startsWith("//")) return undefined;
  const [rawPath] = splitAnchor(target);
  if (!rawPath) return undefined;
  const path = normalize(join(dirname(file), decodeURIComponent(rawPath)));
  const isShipped = shipped.some((entry) => (entry.endsWith("/") ? path.startsWith(entry) : path === entry));
  return isShipped ? undefined : `links to ${target}, which the package does not ship`;
}

function splitAnchor(target) {
  const index = target.indexOf("#");
  return index < 0 ? [target, undefined] : [target.slice(0, index), target.slice(index + 1)];
}

// The links of one file with their line numbers, outside code.
function linksOf(text) {
  const links = [];
  let fence;
  text.split("\n").forEach((rawLine, index) => {
    const marker = /^\s*(`{3,}|~{3,})/.exec(rawLine)?.[1];
    if (fence) {
      if (marker && marker[0] === fence[0] && marker.length >= fence.length) fence = undefined;
      return;
    }
    if (marker) {
      fence = marker;
      return;
    }
    const line = rawLine.replace(/(`+)(?:(?!\1).)+?\1/g, "");
    const targets = [];
    for (const match of line.matchAll(/\]\(\s*<?([^)\s>]+)>?(?:\s+"[^"]*")?\s*\)/g)) targets.push(match[1]);
    for (const match of line.matchAll(/^\s*\[[^\]]+\]:\s*<?(\S+?)>?(?:\s|$)/g)) targets.push(match[1]);
    for (const match of line.matchAll(/\b(?:src|href)="([^"]+)"/g)) targets.push(match[1]);
    for (const match of line.matchAll(/\bsrcset="([^"]+)"/g)) {
      for (const candidate of match[1].split(",")) targets.push(candidate.trim().split(/\s+/)[0]);
    }
    for (const target of targets) if (target) links.push({ line: index + 1, target });
  });
  return links;
}

// GitHub's heading anchors: lowercase, punctuation removed, spaces as
// hyphens, and -1, -2, ... for repeated headings.
function slugsOf(path) {
  if (slugCache.has(path)) return slugCache.get(path);
  const slugs = new Set();
  const counts = new Map();
  let fence;
  for (const line of readFileSync(path, "utf8").split("\n")) {
    const marker = /^\s*(`{3,}|~{3,})/.exec(line)?.[1];
    if (fence) {
      if (marker && marker[0] === fence[0] && marker.length >= fence.length) fence = undefined;
      continue;
    }
    if (marker) {
      fence = marker;
      continue;
    }
    for (const match of line.matchAll(/<a\s+(?:id|name)="([^"]+)"/g)) slugs.add(match[1].toLowerCase());
    const heading = /^#{1,6}\s+(.*?)\s*#*\s*$/.exec(line)?.[1];
    if (heading === undefined) continue;
    const base = heading
      .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
      .replace(/<[^>]+>/g, "")
      .toLowerCase()
      .replace(/[^\p{L}\p{N}\s_-]/gu, "")
      .replace(/ /g, "-");
    const count = counts.get(base) ?? 0;
    counts.set(base, count + 1);
    slugs.add(count === 0 ? base : `${base}-${count}`);
  }
  slugCache.set(path, slugs);
  return slugs;
}
