#!/usr/bin/env node
// Checks what `npm pack` would ship and exits with code 1 when the package
// holds development material or lacks something the deck links. The deck's
// links and skills come from src/shared/deck.ts, so the pack and the deck stay
// in step. Run it from the repository root. It uses only Node and npm.
import { spawnSync } from "node:child_process";
import { DECK_LINKS, DECK_SKILLS, RULES_FILE } from "../src/shared/deck.ts";

// The scripts the installed Bridge runs: bin/bridge.js loads the first, and the
// agent pane runs the second. No other file of scripts/ ships.
const RUNTIME_SCRIPTS = ["scripts/bridge.ts", "scripts/start-agent.sh"];
const RUNTIME_ENTRIES = ["bin/bridge.js", "src/", "templates/", ...RUNTIME_SCRIPTS];
const FORBIDDEN = ["docs/", "tests/", "scripts/", ".github/", "brand/", "CONTRIBUTING.md", ".agents/", ".claude/"];

const packed = spawnSync("npm", ["pack", "--dry-run", "--json"], { encoding: "utf8" });
if (packed.status !== 0) {
  console.error(`check-package: npm pack failed: ${packed.stderr.trim()}`);
  process.exit(2);
}
const paths = JSON.parse(packed.stdout)[0].files.map((file) => file.path);

const deckSkillPaths = DECK_SKILLS.map((skill) => `${skill.path}/`);
const problems = [];
for (const path of paths) {
  const forbidden = FORBIDDEN.find((entry) => path === entry || path.startsWith(entry));
  if (forbidden === undefined) continue;
  const allowed =
    RUNTIME_SCRIPTS.includes(path) ||
    (forbidden === ".agents/" && deckSkillPaths.some((skill) => path.startsWith(skill)));
  if (!allowed) problems.push(`the package holds ${path}, which is development material`);
}
const needed = [...RUNTIME_ENTRIES, ...DECK_LINKS.map((entry) => `${entry}/`), RULES_FILE, ...deckSkillPaths];
for (const entry of needed) {
  const found = paths.some((path) => (entry.endsWith("/") ? path.startsWith(entry) : path === entry));
  if (!found) problems.push(`the package lacks ${entry}, which the installed Bridge or the deck needs`);
}

if (problems.length > 0) {
  for (const problem of problems) console.error(problem);
  console.error(`check-package: ${problems.length} problem${problems.length === 1 ? "" : "s"}`);
  process.exit(1);
}
console.log(`check-package: ${paths.length} files, only runtime and deck material`);
