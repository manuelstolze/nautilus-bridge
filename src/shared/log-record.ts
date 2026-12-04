import { record } from "./json.ts";

// The record format of a Bridge log (ADR 0037): one event in the
// OpenTelemetry logs data model, written as one line of a daily log.

export type LogAttributeValue = string | number | boolean | null;

export type LogRecord = {
  Timestamp: string;
  SeverityText: string;
  SeverityNumber: number;
  Body: string;
  Attributes: Record<string, LogAttributeValue> & { "event.name": string };
};

export type Severity = "INFO" | "WARN" | "ERROR";

// The OpenTelemetry severity numbers of INFO, WARN, and ERROR.
export const SEVERITY_NUMBERS: Record<Severity, number> = { INFO: 9, WARN: 13, ERROR: 17 };

// The record of an event at a time, with the time to the second in UTC and the
// body on one line.
export function logRecord(
  name: string,
  severity: Severity,
  body: string,
  attributes: Record<string, LogAttributeValue>,
  time: Date,
): LogRecord {
  return {
    Timestamp: timestamp(time),
    SeverityText: severity,
    SeverityNumber: SEVERITY_NUMBERS[severity],
    Body: oneLine(body),
    Attributes: { "event.name": name, ...attributes },
  };
}

// The record of a daily-log line, or `unreadable` when the line is not a
// JSON object with the record fields.
export function parseLogRecord(line: string): LogRecord | "unreadable" {
  let value: unknown;
  try {
    value = JSON.parse(line);
  } catch {
    return "unreadable";
  }
  const item = record(value);
  const attributes = record(item?.Attributes);
  if (!item || !attributes) return "unreadable";
  if (typeof item.Timestamp !== "string" || !Number.isFinite(Date.parse(item.Timestamp))) return "unreadable";
  if (typeof item.SeverityText !== "string" || typeof item.SeverityNumber !== "number") return "unreadable";
  if (typeof item.Body !== "string" || typeof attributes["event.name"] !== "string") return "unreadable";
  return value as LogRecord;
}

export function timestamp(time: Date): string {
  return time.toISOString().replace(/\.\d{3}Z$/, "Z");
}

function oneLine(text: string): string {
  return text.replace(/\s*\r?\n\s*/g, " ");
}
