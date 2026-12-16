import { record } from "./json.ts";

export type ScopeInput = { changeId: string; ticket: string | null; ticketKey: string | null };
export type TicketMismatchInput = { ticket: string | null; ticketKey: string | null };

export function ticketKeyOf(chartEntry: unknown): string | null {
  const value = record(chartEntry)?.resolved_ticket_key;
  return typeof value === "string" ? value : null;
}

export function scopeOf({ changeId, ticket, ticketKey }: ScopeInput): string {
  if (ticket !== null) return ticket;
  return ticketKey === null ? changeId : `${ticketKey}-0`;
}

export function ticketMismatch({ ticket, ticketKey }: TicketMismatchInput): string | null {
  if (ticket === null || ticketKey === null) return null;

  const prefix = `${ticketKey}-`;
  const number = ticket.startsWith(prefix) ? ticket.slice(prefix.length) : "";
  if (/^[0-9]+$/.test(number)) return null;

  return `ticket ${ticket} does not match ticket key ${ticketKey}; expected ${ticketKey}-<number>`;
}

export function branchScopeWarning(branch: string, scope: string): string | null {
  if (containsScope(branch, scope)) return null;

  return `branch ${branch} does not contain the scope ${scope}; the default branch is <type>/${scope}_<slug>, unless the target repository's branch rules say otherwise`;
}

function containsScope(branch: string, scope: string): boolean {
  for (let at = branch.indexOf(scope); at !== -1; at = branch.indexOf(scope, at + 1)) {
    const before = at === 0 ? "" : branch[at - 1];
    const after = branch[at + scope.length] ?? "";
    if (/^[/_-]?$/.test(before) && /^[_/-]?$/.test(after)) return true;
  }
  return false;
}
