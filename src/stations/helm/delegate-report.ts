import { bridgeError, moduleError, type BridgeError, type ErrorCode } from "../../shared/errors.ts";
import type { BlockingPrerequisite } from "../../shared/prerequisites.ts";
import type { AgentStatus } from "./agent-pane.ts";

// The report of a delegation, and the helpers that build a stop or success.

export type Report = {
  ok: boolean;
  outcome?: "delegated" | "resumed";
  message: string;
  error?: BridgeError;
  code?: string | undefined;
  claimed?: boolean;
  change?: string;
  workspace?: string | undefined;
  worktree?: string;
  branch?: string;
  base?: string;
  agent?: string;
  agent_status?: AgentStatus;
  warnings?: string[];
  default_branch_warning?: string;
  // The main checkout whose Claude trust this run recorded, and why it could not.
  trusted_repository?: string;
  trust_warning?: string;
  blocked_by?: BlockingPrerequisite[];
};

export function stop(code: ErrorCode, message: string, details: object = {}): Report {
  return failed(bridgeError(code, message, details), details);
}

// Stops with a code that another module returned.
export function forward(code: string, message: string, details: object = {}): Report {
  return failed(moduleError(code, message, details), details);
}

function failed(error: BridgeError, details: object): Report {
  return { ok: false, message: error.message, error, ...details } as Report;
}

export function reportStatus(outcome: "delegated" | "resumed", message: string, details: Partial<Report>): Report {
  return { ok: true, outcome, message, ...details };
}

// Adds warnings to the report details, each text once.
export function addWarnings(details: Partial<Report>, texts: string[]): void {
  const merged = [...new Set([...(details.warnings ?? []), ...texts])];
  if (merged.length > 0) details.warnings = merged;
}

// The details of a stop after the checks: the warnings gathered so far stay
// in the report, and a stop without warnings has no `warnings` field.
export function keeping(details: Partial<Report>, warnings: string[]): Partial<Report> {
  return warnings.length > 0 ? { ...details, warnings: [...warnings] } : details;
}

export type DelegateReport = Report;
