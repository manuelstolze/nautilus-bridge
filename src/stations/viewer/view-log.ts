import { parseLogRecord } from "../../shared/log-record.ts";
import { knownEvent, WATCHER_SUBJECT } from "../../shared/watch-events.ts";
import { paint, type Tone } from "./ui/palette.ts";
import { headingText, pillText, stripText } from "./ui/style.ts";
import { type ViewerNotice, type ViewState } from "./view-state.ts";
import { wrapLine, errorMessage } from "./view-text.ts";
import { watcherPill, stateHelpLine, screenArea, type ScreenView, column } from "./view-screens.ts";

// The watcher log screen: entries, filters, and its view.

// One watcher log entry: its time, subject, event label, remaining text,
// tone, and severity. A viewer notice is an entry of its own that no file
// holds (ADR 0037).
export type LogEntry = {
  time: string;
  subject: string;
  event: string;
  rest: string;
  tone: Tone;
  severity: string;
  source?: "viewer";
};

// The entry of a daily-file line: its label and tone come from its event
// name, and an unknown name shows the neutral label `event` with its
// severity's tone. A line that is not a record stays plain text.
export function parseLogEntry(line: string): LogEntry | null {
  const record = parseLogRecord(line);
  if (record === "unreadable") return null;
  const attributes = record.Attributes;
  const name = attributes["event.name"];
  const spec = knownEvent(name);
  const status = name === "bridge.watch.mr.status" ? String(attributes["merge_request.status"]) : undefined;
  const merged = status === "merged";
  const event = status === undefined ? (spec?.label ?? "event") : merged ? "merged" : `mr ${status}`;
  return {
    time: record.Timestamp.slice(11, 19),
    subject: String(attributes["change.id"] ?? attributes["host.name"] ?? WATCHER_SUBJECT),
    event,
    rest: withoutLead(record.Body, status ?? spec?.label),
    tone: merged ? "success" : severityTone(record.SeverityText, spec?.accent),
    severity: record.SeverityText,
  };
}

function severityTone(severity: string, accent: Tone | undefined): Tone {
  if (severity === "ERROR") return "danger";
  if (severity === "WARN") return "warning";
  return accent ?? "neutral";
}

// The body without the label it starts with, so that the pill does not
// repeat it.
function withoutLead(body: string, lead: string | undefined): string {
  if (!lead || !body.toLocaleLowerCase().startsWith(lead.toLocaleLowerCase())) return body;
  const after = body.slice(lead.length);
  if (after !== "" && !/^[\s:,.]/.test(after)) return body;
  return after.replace(/^[\s:,.]+/, "");
}

// A viewer notice as a log entry: a danger notice is an ERROR, a warning a
// WARN, and other notices INFO.
function noticeEntry(notice: ViewerNotice): LogEntry {
  const severity = notice.tone === "danger" ? "ERROR" : notice.tone === "warning" ? "WARN" : "INFO";
  return {
    time: notice.time.slice(11, 19),
    subject: "viewer",
    event: notice.tone === "danger" ? "error" : notice.tone === "warning" ? "warning" : "notice",
    rest: notice.text,
    tone: notice.tone,
    severity,
    source: "viewer",
  };
}

export function addViewerNotice(state: ViewState, notice: ViewerNotice): ViewState {
  const viewerNotices = [...(state.viewerNotices ?? []), notice]
    .map((item, index) => ({ item, index, time: Date.parse(item.time) }))
    .sort((left, right) => {
      const leftTime = Number.isFinite(left.time) ? left.time : Number.POSITIVE_INFINITY;
      const rightTime = Number.isFinite(right.time) ? right.time : Number.POSITIVE_INFINITY;
      return leftTime - rightTime || left.index - right.index;
    })
    .slice(-200)
    .map(({ item }) => item);
  return { ...state, viewerNotices };
}

// A row of the log: a file line with its entry, or a viewer notice.
type LogItem = { line: string; entry: LogEntry | null };

// A log row wrapped to the width. An entry shows a dim time, an event pill,
// then the subject and the rest; any other line is plain text.
function logLineRows(item: LogItem, width: number, color: boolean): string[] {
  const parsed = item.entry;
  if (!parsed) return wrapLine(item.line, width);
  const prefix = `${parsed.time} [${parsed.event}] `;
  const rows = wrapLine(`${prefix}${parsed.subject}${parsed.rest ? ` ${parsed.rest}` : ""}`, width);
  if (!color || Array.from(rows[0]).length < Array.from(prefix).length) return rows;
  const styled = `${paint(parsed.time, ["subtext"], true)} ${pillText(parsed.event, parsed.tone, true)} `;
  return [`${styled}${Array.from(rows[0]).slice(Array.from(prefix).length).join("")}`, ...rows.slice(1)];
}

function logTimestamp(text: string | undefined): number {
  const time = text ? Date.parse(text) : Number.NaN;
  return Number.isFinite(time) ? time : Number.POSITIVE_INFINITY;
}

function logLinesForDisplay(state: ViewState): LogItem[] {
  const lines = state.logLines.map((line, index) => {
    const record = parseLogRecord(line);
    return {
      item: { line, entry: parseLogEntry(line) },
      index,
      time: logTimestamp(record === "unreadable" ? undefined : record.Timestamp),
    };
  });
  if ((state.logDay ?? "today") === "today") {
    const notices = (state.viewerNotices ?? []).filter((notice) => notice.time.slice(0, 10) === state.logDate);
    for (const [index, notice] of notices.entries()) {
      lines.push({
        item: { line: notice.text, entry: noticeEntry(notice) },
        index: state.logLines.length + index,
        time: logTimestamp(notice.time),
      });
    }
  }
  return lines.sort((left, right) => left.time - right.time || left.index - right.index).map(({ item }) => item);
}

const PROBLEM_SEVERITIES = new Set(["WARN", "ERROR"]);

function logContent(state: ViewState, width: number): string[] {
  const filtered = logLinesForDisplay(state).filter(({ entry }) => {
    if (state.logChangeFilter && entry?.subject !== state.logChangeFilter) return false;
    if (state.logProblemsOnly && (!entry || !PROBLEM_SEVERITIES.has(entry.severity))) return false;
    return true;
  });
  const filtersOn = Boolean(state.logChangeFilter || state.logProblemsOnly);
  if (filtered.length === 0 && filtersOn) return wrapLine(`No lines match the filter for ${state.logDate}.`, width);
  if (!state.logExists && filtered.length === 0) return wrapLine(`No watcher log for ${state.logDate} yet.`, width);
  return filtered.flatMap((item) => logLineRows(item, width, state.color));
}

function logHeaders(state: ViewState): string[] {
  const headers: string[] = [];
  const width = Math.max(1, state.width - 2);
  if (state.logNotice) headers.push(...wrapLine(state.logNotice, width));
  const watcherReason = "reason" in state.watcher ? state.watcher.reason : undefined;
  if (state.watcher.status === "error" || watcherReason) {
    headers.push(
      ...wrapLine(`Watcher stopped on error: ${errorMessage(watcherReason ?? "unknown error")}`, width).map((line) =>
        paint(line, ["danger"], state.color),
      ),
    );
  }
  if (state.logError) {
    headers.push(
      ...wrapLine(`Log read error: ${errorMessage(state.logError)}`, width).map((line) =>
        paint(line, ["danger"], state.color),
      ),
    );
  }
  return headers;
}

// The rows the log shows below its strip and headers.
export function logPageSize(state: ViewState): number {
  return Math.max(0, screenArea(state).height - LOG_STRIP_ROWS - logHeaders(state).length);
}

export function maxLogScroll(state: ViewState): number {
  const width = Math.max(1, state.width - 2);
  return Math.max(0, logContent(state, width).length - logPageSize(state));
}

const LOG_HELP = "[ ] day · c change · e problems · w watcher · d delegation";

// The log's strip with the date and the watcher pill takes its first row.
const LOG_STRIP_ROWS = 1;

// The watcher log over the whole screen: a strip with the log's date and
// the watcher pill, then the notice and error lines, then the log scrolled
// to logScroll.
export function logView(state: ViewState): ScreenView {
  const { width, height } = screenArea(state);
  const headers = logHeaders(state);
  const content = logContent(state, Math.max(1, width - 2));
  const contentHeight = logPageSize(state);
  const start = Math.min(state.logScroll, Math.max(0, content.length - contentHeight));
  const pill = watcherPill(state.watcher, state.failures);
  const filters = [state.logChangeFilter, state.logProblemsOnly ? "problems" : undefined].filter(Boolean).join(" · ");
  const title = `Watcher log ${state.logDate}${filters ? ` · ${filters}` : ""}`;
  const strip = stripText(
    ` ${headingText(title, "only", state.color)}`,
    pillText(pill.label, pill.tone, state.color),
    width,
    "surface1",
    state.color,
  );
  return {
    body: column(width, height, [
      { lines: [strip], width, height: Math.min(LOG_STRIP_ROWS, height), tone: "surface1", padding: 0 },
      {
        lines: [...headers, ...content.slice(start, start + contentHeight)],
        width,
        height: Math.max(0, height - LOG_STRIP_ROWS),
        tone: "surface0",
        padding: 1,
      },
    ]),
    help: stateHelpLine(state, LOG_HELP, "Esc/l back"),
  };
}
