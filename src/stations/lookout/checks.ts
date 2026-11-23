import { READINESS_CHECK_NAMES } from "../../shared/readiness-file.ts";
import type { CheckKind, ReadinessCheck, ReadinessStatus } from "../../shared/readiness-file.ts";
export type { CheckKind, ReadinessCheck, ReadinessStatus } from "../../shared/readiness-file.ts";
export type RepositoryContents = {
  files: ReadonlyMap<string, string>;
  adrFiles: readonly string[];
};
export type RepositoryReadResult =
  | { kind: "read"; contents: RepositoryContents }
  | { kind: "check failed" | "not checked"; reason: string };
export type ReadinessEvaluation = {
  status: ReadinessStatus;
  passed: number;
  total: 7;
  checks: ReadinessCheck[];
  reason?: string;
};

type CheckInput = { name: string; kind: CheckKind; passed: (contents: RepositoryContents) => boolean };

const checkInputs: readonly CheckInput[] = [
  { name: READINESS_CHECK_NAMES[0], kind: "required", passed: ({ files }) => nonEmpty(files, "README.md") },
  { name: READINESS_CHECK_NAMES[1], kind: "required", passed: ({ files }) => nonEmpty(files, "CONTRIBUTING.md") },
  {
    name: READINESS_CHECK_NAMES[2],
    kind: "required",
    passed: ({ files }) => nonEmpty(files, "AGENTS.md") || nonEmpty(files, "CLAUDE.md"),
  },
  {
    name: READINESS_CHECK_NAMES[3],
    kind: "required",
    passed: ({ files }) => ["AGENTS.md", "CLAUDE.md"].some((file) =>
      (files.get(file) ?? "").split(/\r?\n/).some((line) => line.trimEnd() === "## Agent skills")),
  },
  {
    name: READINESS_CHECK_NAMES[4],
    kind: "recommended",
    passed: ({ files }) => nonEmpty(files, "GLOSSARY.md") || nonEmpty(files, "GLOSSARY-MAP.md"),
  },
  { name: READINESS_CHECK_NAMES[5], kind: "recommended", passed: ({ adrFiles }) => adrFiles.length > 0 },
  { name: READINESS_CHECK_NAMES[6], kind: "recommended", passed: ({ files }) => nonEmpty(files, "CONSTITUTION.md") },
];

function nonEmpty(files: ReadonlyMap<string, string>, name: string): boolean {
  return (files.get(name) ?? "").trim().length > 0;
}

export function checkReadiness(result: RepositoryReadResult): ReadinessEvaluation {
  if (result.kind !== "read") {
    return {
      status: result.kind,
      passed: 0,
      total: checkInputs.length as 7,
      checks: checkInputs.map(({ name, kind }) => ({ name, kind, passed: false })),
      reason: result.reason,
    };
  }

  const checks = checkInputs.map(({ name, kind, passed }) => ({ name, kind, passed: passed(result.contents) }));
  const required = checks.filter((check) => check.kind === "required");
  const requiredPassed = required.filter((check) => check.passed).length;
  const status: ReadinessStatus = requiredPassed === required.length
    ? "ready"
    : requiredPassed > 0 ? "partly ready" : "not ready";

  return {
    status,
    passed: checks.filter((check) => check.passed).length,
    total: checkInputs.length as 7,
    checks,
  };
}
