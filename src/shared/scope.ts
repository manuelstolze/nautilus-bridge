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
