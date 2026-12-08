import { record } from "./json.ts";
import type { JsonRecord } from "./types.ts";

export const ERROR_CODES = {
  usage: { category: "usage", exitCode: 1, meaning: "the command, an argument, or an option is invalid" },
  "not-found": { category: "not-found", exitCode: 2, meaning: "the requested item does not exist" },
  "volume-not-found": { category: "not-found", exitCode: 2, meaning: "no volume with this name is registered" },
  "entry-not-found": { category: "not-found", exitCode: 2, meaning: "no entry has this repository ID" },
  "unknown-repository": { category: "not-found", exitCode: 2, meaning: "Charts lists no repository with this ID" },
  "change-not-found": { category: "not-found", exitCode: 2, meaning: "no change has this change ID" },
  "unrecorded-change-not-found": {
    category: "not-found",
    exitCode: 2,
    meaning: "the unrecorded change does not exist",
  },
  refused: { category: "refused", exitCode: 3, meaning: "a rule refuses the command" },
  "not-approved": { category: "refused", exitCode: 3, meaning: "a required document is not approved" },
  "prerequisites-open": { category: "refused", exitCode: 3, meaning: "one or more prerequisites are not done" },
  "branch-mismatch": { category: "refused", exitCode: 3, meaning: "the recorded branch does not match" },
  "worktree-exists": { category: "refused", exitCode: 3, meaning: "a worktree already exists for the branch" },
  "ticket-mismatch": { category: "refused", exitCode: 3, meaning: "the ticket does not match the repository" },
  "deck-missing": { category: "refused", exitCode: 3, meaning: "no deck is set up, or its folder is missing" },
  "deck-conflict": {
    category: "refused",
    exitCode: 3,
    meaning: "the deck has an entry that bridge deck init does not replace",
  },
  external: { category: "external", exitCode: 4, meaning: "an external command or resource failed" },
  "logbook-unavailable": { category: "external", exitCode: 4, meaning: "the Logbook command is not available" },
  "module-version-unsupported": {
    category: "external",
    exitCode: 4,
    meaning: "a required module version is not supported",
  },
  "repository-unavailable": { category: "external", exitCode: 4, meaning: "the target repository is not available" },
  "not-in-herdr": {
    category: "external",
    exitCode: 4,
    meaning: "the command is not running inside Herdr TUI or herdr-core",
  },
  "unsupported-runtime": { category: "external", exitCode: 4, meaning: "the Node.js runtime is not supported" },
  "claim-held": { category: "refused", exitCode: 3, meaning: "another machine holds the change claim" },
  "claim-raced": { category: "refused", exitCode: 3, meaning: "the remote changed during the claim" },
  "push-rejected": { category: "refused", exitCode: 3, meaning: "the remote rejected the claim push" },
  "invalid-document": { category: "refused", exitCode: 3, meaning: "a document fails validation" },
  "approval-order": { category: "refused", exitCode: 3, meaning: "a document must be approved first" },
  "remote-unreachable": { category: "external", exitCode: 4, meaning: "the change volume remote cannot be reached" },
  unauthenticated: { category: "external", exitCode: 4, meaning: "a tool's login is missing or was rejected" },
  "worktree-missing": { category: "usage", exitCode: 1, meaning: "the change has no worktree on this machine" },
  "review-missing": { category: "usage", exitCode: 1, meaning: "the change has no complete review report" },
  "not-a-repository": { category: "usage", exitCode: 1, meaning: "the path is not in a Git repository" },
} as const satisfies Record<
  string,
  {
    category: ErrorCategory;
    exitCode: number;
    meaning: string;
  }
>;

export type ErrorCategory = "usage" | "not-found" | "refused" | "external";
export type ErrorCode = keyof typeof ERROR_CODES;
// `code` stays a string: a code forwarded from another module reaches the
// output unchanged.
export type BridgeError = {
  code: string;
  category: ErrorCategory;
  message: string;
  details: JsonRecord;
};

export function bridgeError(code: ErrorCode, message: string, details: unknown = {}): BridgeError {
  return { code, category: ERROR_CODES[code].category, message, details: record(details) ?? {} };
}

// Forwards a code that another module returned. A code the Bridge lists
// keeps its category; any other code is external.
export function moduleError(code: string, message: string, details: unknown = {}): BridgeError {
  const category = Object.hasOwn(ERROR_CODES, code) ? ERROR_CODES[code as ErrorCode].category : "external";
  return { code, category, message, details: record(details) ?? {} };
}

export function bridgeErrorOutput(error: Pick<BridgeError, "code" | "message" | "details">): {
  error: { code: string; message: string; details: JsonRecord };
} {
  return { error: { code: error.code, message: error.message, details: error.details } };
}

// Each category is also a code, so its exit code comes from ERROR_CODES.
export function errorExitCode(error: Pick<BridgeError, "category">): number {
  return ERROR_CODES[error.category].exitCode;
}
