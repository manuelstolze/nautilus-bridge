import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
export type CheckKind = "required" | "recommended";
export type ReadinessStatus = "ready" | "partly ready" | "not ready" | "check failed" | "not checked";
export type ReadinessCheck = { name: string; kind: CheckKind; passed: boolean };

export const READINESS_FILE_NAME = "readiness.json";
export const READINESS_TOTAL = 7;
export const READINESS_CHECK_NAMES = [
  "README.md",
  "CONTRIBUTING.md",
  "AGENTS.md or CLAUDE.md",
  "## Agent skills heading",
  "GLOSSARY.md or GLOSSARY-MAP.md",
  "docs/adr/ contains a file",
  "CONSTITUTION.md",
] as const;

export type ReadinessTotals = {
  ready: number;
  partly_ready: number;
  not_ready: number;
  check_failed: number;
  not_checked: number;
};
export type ReadinessRepository = {
  id: string;
  status: ReadinessStatus;
  passed: number;
  total: 7;
  checks: ReadinessCheck[];
  reason?: string;
};
export type ReadinessReport = {
  checked_at: string;
  totals: ReadinessTotals;
  repositories: ReadinessRepository[];
};

const STATUSES: readonly ReadinessStatus[] = ["ready", "partly ready", "not ready", "check failed", "not checked"];
const TOTAL_KEYS: readonly (keyof ReadinessTotals)[] = ["ready", "partly_ready", "not_ready", "check_failed", "not_checked"];

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function count(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

function parseCheck(value: unknown): ReadinessCheck | undefined {
  if (!isRecord(value) || typeof value.name !== "string" || typeof value.passed !== "boolean") return undefined;
  if (value.kind !== "required" && value.kind !== "recommended") return undefined;
  return { name: value.name, kind: value.kind as CheckKind, passed: value.passed };
}

function parseRepository(value: unknown): ReadinessRepository | undefined {
  if (!isRecord(value) || typeof value.id !== "string" || !STATUSES.includes(value.status as ReadinessStatus)) return undefined;
  if (!count(value.passed) || value.total !== READINESS_TOTAL || !Array.isArray(value.checks)) return undefined;
  const checks = value.checks.map(parseCheck);
  if (checks.some((check) => check === undefined) || checks.length !== READINESS_TOTAL) return undefined;
  if (value.reason !== undefined && typeof value.reason !== "string") return undefined;
  return {
    id: value.id,
    status: value.status as ReadinessStatus,
    passed: value.passed,
    total: READINESS_TOTAL,
    checks: checks as ReadinessCheck[],
    ...(typeof value.reason === "string" ? { reason: value.reason } : {}),
  };
}

export function readinessPath(directory: string): string {
  return join(directory, READINESS_FILE_NAME);
}

export function parseReadiness(text: string): ReadinessReport | undefined {
  try {
    const value: unknown = JSON.parse(text);
    if (!isRecord(value) || typeof value.checked_at !== "string" || !Number.isFinite(Date.parse(value.checked_at))) return undefined;
    if (!isRecord(value.totals) || !Array.isArray(value.repositories)) return undefined;
    const totals = {} as ReadinessTotals;
    for (const key of TOTAL_KEYS) {
      if (!count(value.totals[key])) return undefined;
      totals[key] = value.totals[key];
    }
    const repositories = value.repositories.map(parseRepository);
    if (repositories.some((repository) => repository === undefined)) return undefined;
    return { checked_at: value.checked_at, totals, repositories: repositories as ReadinessRepository[] };
  } catch {
    return undefined;
  }
}

export function readReadiness(directory: string): ReadinessReport | undefined {
  try {
    return parseReadiness(readFileSync(readinessPath(directory), "utf8"));
  } catch {
    return undefined;
  }
}

export function writeReadiness(directory: string, report: ReadinessReport): void {
  mkdirSync(directory, { recursive: true });
  const path = readinessPath(directory);
  const temporaryPath = join(directory, `.readiness-${process.pid}-${randomUUID()}.tmp`);
  try {
    writeFileSync(temporaryPath, `${JSON.stringify(report)}\n`, { flag: "wx" });
    renameSync(temporaryPath, path);
  } finally {
    rmSync(temporaryPath, { force: true });
  }
}
