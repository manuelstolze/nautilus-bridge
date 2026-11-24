// The readiness screen's model: short check labels, fix hints, the list's
// rows in their two sections, and pass counts. Pure functions only; the
// viewer draws them in view.ts and ui/screens/readiness.ts.

import {
  READINESS_CHECK_NAMES,
  type CheckKind,
  type ReadinessReport,
  type ReadinessRepository,
  type ReadinessStatus,
} from "../../shared/readiness-file.ts";

type CheckName = (typeof READINESS_CHECK_NAMES)[number];

// The short label of each check, for the overview's pass counts.
export const CHECK_LABELS: Readonly<Record<CheckName, string>> = {
  "README.md": "README",
  "CONTRIBUTING.md": "CONTRIBUTING",
  "AGENTS.md or CLAUDE.md": "AGENTS/CLAUDE",
  "## Agent skills heading": "Agent skills",
  "GLOSSARY.md or GLOSSARY-MAP.md": "GLOSSARY",
  "docs/adr/ contains a file": "ADRs",
  "CONSTITUTION.md": "CONSTITUTION",
};

// What to do when a check fails, one line each.
export const FIX_HINTS: Readonly<Record<CheckName, string>> = {
  "README.md": "Add a non-empty README.md at the repository root.",
  "CONTRIBUTING.md": "Add a non-empty CONTRIBUTING.md at the repository root.",
  "AGENTS.md or CLAUDE.md": "Add a non-empty AGENTS.md or CLAUDE.md at the repository root.",
  "## Agent skills heading": "Add a line that is exactly `## Agent skills` to AGENTS.md or CLAUDE.md.",
  "GLOSSARY.md or GLOSSARY-MAP.md": "Add a non-empty GLOSSARY.md or GLOSSARY-MAP.md at the repository root.",
  "docs/adr/ contains a file": "Add at least one file to docs/adr/.",
  "CONSTITUTION.md": "Add a non-empty CONSTITUTION.md at the repository root.",
};

function known(name: string): name is CheckName {
  return Object.hasOwn(CHECK_LABELS, name);
}

// A check's short label; an unknown check keeps its name.
export function checkLabel(name: string): string {
  return known(name) ? CHECK_LABELS[name] : name;
}

// A check's fix hint, or none for a check without one.
export function fixHint(name: string): string | undefined {
  return known(name) ? FIX_HINTS[name] : undefined;
}

// The statuses in the overview's badge order.
export const STATUS_ORDER: readonly ReadinessStatus[] = ["ready", "partly ready", "not ready", "check failed", "not checked"];

// The statuses of a checked repository, in the stacked bar's order.
export const CHECKED_STATUSES: readonly ReadinessStatus[] = ["ready", "partly ready", "not ready"];

export function isChecked(repository: Pick<ReadinessRepository, "status">): boolean {
  return CHECKED_STATUSES.includes(repository.status);
}

export type ReadinessSection = "checked" | "other";
export type ReadinessRow = { section: ReadinessSection; repository: ReadinessRepository };

export const OTHER_SECTION_TITLE = "Not checked or failed";

// The rank of each status in the list: checked repositories first, worst
// first, then those that failed or were not checked.
const LIST_RANK: Record<ReadinessStatus, number> = {
  "not ready": 0,
  "partly ready": 1,
  ready: 2,
  "check failed": 3,
  "not checked": 4,
};

// The list's rows in order, each with its section. No report gives no rows.
export function readinessRows(report: ReadinessReport | undefined): ReadinessRow[] {
  if (!report) return [];
  return [...report.repositories]
    .sort((left, right) => LIST_RANK[left.status] - LIST_RANK[right.status] || left.id.localeCompare(right.id))
    .map((repository) => ({ section: isChecked(repository) ? "checked" : "other", repository }));
}

export type CheckPassCount = { name: string; label: string; kind: CheckKind; passed: number; total: number };

// How many checked repositories pass each check, in report order. The kind
// of a check comes from the report; the total counts checked repositories.
export function checkPassCounts(report: ReadinessReport | undefined): CheckPassCount[] {
  if (!report) return [];
  const checked = report.repositories.filter(isChecked);
  const counts = new Map<string, CheckPassCount>();
  const order = [...READINESS_CHECK_NAMES as readonly string[]];
  for (const repository of report.repositories) {
    for (const check of repository.checks) if (!order.includes(check.name)) order.push(check.name);
  }
  for (const name of order) {
    const kind = report.repositories.flatMap((repository) => repository.checks).find((check) => check.name === name)?.kind;
    if (!kind) continue;
    counts.set(name, { name, label: checkLabel(name), kind, passed: 0, total: checked.length });
  }
  for (const repository of checked) {
    for (const check of repository.checks) {
      const count = counts.get(check.name);
      if (count && check.passed) count.passed += 1;
    }
  }
  return [...counts.values()];
}

export type KindCount = { passed: number; total: number };

// A repository's passed and total checks of each kind.
export function kindCounts(repository: Pick<ReadinessRepository, "checks">): Record<CheckKind, KindCount> {
  const result: Record<CheckKind, KindCount> = { required: { passed: 0, total: 0 }, recommended: { passed: 0, total: 0 } };
  for (const check of repository.checks) {
    result[check.kind].total += 1;
    if (check.passed) result[check.kind].passed += 1;
  }
  return result;
}
