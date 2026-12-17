import type { WatcherState as WatcherFailures } from "../../shared/watcher-files.ts";
import { remoteLocation } from "../../shared/remote.ts";
import type { Verdict } from "../../shared/review-report.ts";
import { paint, type Tone } from "./ui/palette.ts";
import {
  cardText,
  docCellsText,
  docPillsText,
  fillLine,
  headingText,
  pillText,
  selectedRowText,
  type Focus,
} from "./ui/style.ts";
import { fitText, visibleWidth } from "./ui/text.ts";
import {
  type ReaderDocument,
  type ChangeRow,
  type ViewState,
  type DisplayLine,
  DOCUMENT_KINDS,
  visibleRows,
  isUnrecorded,
} from "./view-state.ts";
import { clockTime, oneLine } from "./view-text.ts";

// The change list: rows, pills, cards, and the document switcher.

// The row names to try, longest first: the ID, slug, and ticket, then
// without the ticket. The ID of an unrecorded change already holds its
// repository and slug.
function rowNames(record: ChangeRow): string[] {
  if (isUnrecorded(record)) return [record.id];
  const name = `${record.id} ${record.slug}`;
  return record.ticket ? [`${name} ${record.ticket}`, name] : [name];
}

function isBlocked(record: ChangeRow): boolean {
  return !isUnrecorded(record) && record.blockedBy.length > 0 && !["done", "abandoned"].includes(record.statuses.spec);
}

// The queue and claim state of an open recorded change.
function isOpenRecorded(record: ChangeRow): boolean {
  return !isUnrecorded(record) && !["done", "abandoned"].includes(record.statuses.spec);
}

const VIEWER_HARNESS_TYPES = ["claude", "pi", "copilot"] as const;

// The target machine or claim pill of an open recorded change.
function workflowPill(record: ChangeRow, color: boolean): string | undefined {
  if (!isOpenRecorded(record)) return undefined;
  if (record.claimedBy) return pillText(`@${record.claimedBy}`, "info", color);
  if (!record.queued || !record.targetMachine) return undefined;
  return pillText(`Queued for ${record.targetMachine}`, "info", color);
}

// The harness pill of an open, unclaimed queued change.
function harnessPill(record: ChangeRow, color: boolean): string | undefined {
  if (!isOpenRecorded(record) || record.claimedBy || !record.queued) return undefined;
  const harnessType = record.harnessType;
  if (!harnessType) return pillText("no harness", "warning", color);
  const tone = (VIEWER_HARNESS_TYPES as readonly string[]).includes(harnessType) ? "info" : "neutral";
  const model = record.harnessModel && record.harnessModel !== "none" ? ` · ${record.harnessModel}` : "";
  return pillText(`${harnessType}${model}`, tone, color);
}

function reviewRequestPill(record: ChangeRow, color: boolean): string | undefined {
  if (!isOpenRecorded(record) || record.claimedBy || !record.queued || !record.reviewRequest) return undefined;
  return pillText("review", "info", color);
}

const MERGE_REQUEST_TONES: Record<string, Tone> = {
  merged: "success",
  open: "info",
  draft: "warning",
  closed: "neutral",
};

const VERDICT_TONES: Record<Verdict, Tone> = { clean: "success", findings: "warning", incomplete: "neutral" };

// The latest review's verdict as a pill; none for a change without a review.
function reviewPill(record: ChangeRow, color: boolean): string | undefined {
  return record.review
    ? pillText(`review ${record.review.verdict}`, VERDICT_TONES[record.review.verdict], color)
    : undefined;
}

// The merge request status as a pill; none without a merge request status.
function mergeRequestPill(record: ChangeRow, color: boolean): string | undefined {
  const status = isUnrecorded(record) ? undefined : record.mergeRequestStatus;
  if (!status) return undefined;
  return pillText(
    `mr ${status}`,
    Object.hasOwn(MERGE_REQUEST_TONES, status) ? MERGE_REQUEST_TONES[status] : "neutral",
    color,
  );
}

// The pills of a change after its documents: blocked, queued or claimed,
// the merge request status, and the latest review's verdict.
function changePills(record: ChangeRow, color: boolean): string[] {
  return [
    isBlocked(record) ? pillText("blocked", "danger", color) : undefined,
    workflowPill(record, color),
    harnessPill(record, color),
    reviewRequestPill(record, color),
    mergeRequestPill(record, color),
    reviewPill(record, color),
  ].filter((pill): pill is string => pill !== undefined);
}

function workflowLine(record: ChangeRow): string | undefined {
  if (!isOpenRecorded(record)) return undefined;
  if (record.claimedBy) return `Claimed by ${record.claimedBy}`;
  if (record.queued) return record.targetMachine ? `Queued for ${record.targetMachine}` : "Queued";
  return undefined;
}

// The card of one change inside its padding: the ID and slug as its title,
// the document, blocked, queued or claimed, and merge request pills, then
// the facts that are set with dim labels, the Blocked by lines, and the
// queued or claimed line. Every line wraps to the width.
export function cardLines(
  record: ChangeRow | undefined,
  width: number,
  color = false,
  focus: Focus = "only",
): string[] {
  if (!record) return [fitText(headingText("No change selected", focus, color), Math.max(1, width)).trimEnd()];
  const facts: Array<[string, string | null | undefined]> = [
    ["Repository", record.repository],
    ["Volume", isUnrecorded(record) ? null : record.volume],
    ["Ticket", record.ticket],
  ];
  if (!isUnrecorded(record)) {
    facts.push(
      ["Branch", record.branch],
      ["Remote", record.remote],
      ["MR", record.mergeRequest],
      [
        "Harness",
        record.harnessType
          ? record.harnessModel && record.harnessModel !== "none"
            ? `${record.harnessType}, model ${record.harnessModel}`
            : record.harnessType
          : null,
      ],
    );
  }
  if (record.reviewRequest) facts.push(["Review", "requested"]);
  if (record.review) facts.push(["Review", `${record.review.verdict} at ${record.review.commit.slice(0, 7)}`]);
  const notes = isBlocked(record) ? record.blockedBy.map(({ id, reason }) => `Blocked by ${id} (${reason})`) : [];
  const workflow = workflowLine(record);
  if (workflow) notes.push(workflow);
  return cardText({
    title: isUnrecorded(record) ? record.id : `${record.id} ${record.slug}`,
    pills: [
      ...docPillsText(
        DOCUMENT_KINDS.map((kind) => [kind, record.statuses[kind]]),
        color,
      ),
      ...changePills(record, color),
    ],
    facts: facts.filter((fact): fact is [string, string] => typeof fact[1] === "string" && fact[1] !== ""),
    notes,
    width,
    focus,
    color,
  });
}

// The document cells for spec, plan, and tasks, in that order.
function documentCells(record: ChangeRow, color: boolean): string {
  return docCellsText(
    DOCUMENT_KINDS.map((kind) => record.statuses[kind]),
    color,
  );
}

// The cells and pills of a row.
function rowStatus(record: ChangeRow, color: boolean): string {
  return [documentCells(record, color), ...changePills(record, color)].join(" ");
}

// The watcher's marker for a recorded change: it needs the change owner, it
// is retried, or its host is retried. The short form is for narrow layouts.
export function failureMarker(record: ChangeRow, failures: WatcherFailures | undefined, short: boolean): string {
  if (!failures || isUnrecorded(record)) return "";
  const owner = failures.needsOwner[record.id];
  if (owner) return short ? "needs you" : `needs you: ${oneLine(owner.reason)}`;
  const change = failures.changes[record.id];
  if (change) return short ? "retrying" : `retrying since ${clockTime(change.since)} (${oneLine(change.reason)})`;
  if (!isOpenRecorded(record)) return "";
  const host = remoteLocation(record.remote ?? "")?.host;
  const failing = host === undefined ? undefined : failures.hosts[host];
  if (!failing) return "";
  return short ? "retrying" : `retrying since ${clockTime(failing.since)} (${host}: ${oneLine(failing.reason)})`;
}

// A failure marker in its tone: needs you in danger, retrying in warning.
function markerText(marker: string, color: boolean): string {
  return paint(marker, [marker.startsWith("needs you") ? "danger" : "warning"], color);
}

// The minimum slug that a cut row keeps, without the "…".
const MIN_SLUG = 8;

// One change as list lines of at most width columns, without the selection
// bar. From 60 columns a row shows the name, cells, pills, and the long
// marker; the marker goes on a line of its own when it does not fit. A name
// that does not fit drops the ticket, then cuts the slug to at least eight
// characters and "…", then leaves the slug out. From 40 to 59 columns a row
// shows the ID, cells, and the short marker.
export function changeRowLines(
  record: ChangeRow,
  failures: WatcherFailures | undefined,
  width: number,
  color: boolean,
  narrow = false,
): string[] {
  if (narrow) {
    const short = failureMarker(record, failures, true);
    return [`${record.id}  ${documentCells(record, color)}${short ? `  ${markerText(short, color)}` : ""}`];
  }
  const status = rowStatus(record, color);
  const marker = failureMarker(record, failures, false);
  const names = rowNames(record);
  const fits = (text: string) => visibleWidth(text) <= width;
  if (marker) {
    for (const name of names) {
      const row = `${name}  ${status}  ${markerText(marker, color)}`;
      if (fits(row)) return [row];
    }
  }
  const markerLines = marker ? [`  ${markerText(fitText(marker, Math.max(1, width - 2)).trimEnd(), color)}`] : [];
  for (const name of names) {
    const row = `${name}  ${status}`;
    if (fits(row)) return [row, ...markerLines];
  }
  if (!isUnrecorded(record)) {
    const room = width - visibleWidth(`${record.id}   ${status}`);
    if (room >= MIN_SLUG + 1) {
      const slug = Array.from(record.slug)
        .slice(0, room - 1)
        .join("");
      return [`${record.id} ${slug}…  ${status}`, ...markerLines];
    }
  }
  return [`${record.id}  ${status}`, ...markerLines];
}

// The section heading of a recorded change's repository, with its volume when
// the Logbook gives one.
function repositoryHeading(record: ChangeRow): string {
  return record.volume ? `${record.repository} · ${record.volume}` : record.repository;
}

// The list's lines below its heading. The row rules follow ruleWidth:
// below 40 columns no rows, from 40 to 59 the ID and cells, and from 60
// all fields. Rows are cut to width; the selection bar comes on top.
function listBody(state: ViewState, rows: ChangeRow[], ruleWidth: number, width: number): DisplayLine[] {
  if (ruleWidth < 40) return [{ text: "Pane too narrow" }];
  const section = (text: string) => ({ text, section: true });
  const body: DisplayLine[] = [];
  let heading = "";
  let unrecorded = false;
  for (const record of rows) {
    if (isUnrecorded(record)) {
      if (!unrecorded) {
        unrecorded = true;
        body.push(section("Unrecorded"));
      }
    } else if (repositoryHeading(record) !== heading) {
      heading = repositoryHeading(record);
      body.push(section(heading));
    }
    const [row, ...rest] = changeRowLines(record, state.failures, width, state.color, ruleWidth < 60);
    body.push({ text: row, id: record.id }, ...rest.map((text) => ({ text })));
  }
  if (body.length === 0) body.push({ text: "No changes match." });
  return body;
}

// The list's lines of the given width: an optional error line, then the
// rows, scrolled so the selected row stays in view. Section headings are
// strips on the darker surface, and the selected row is filled.
export function changesContent(
  state: ViewState,
  ruleWidth: number,
  width: number,
  height: number,
  error: boolean,
): string[] {
  const headers =
    error && state.error ? [fitText(` ${paint(`Error: ${state.error}`, ["danger"], state.color)}`, width)] : [];
  const rowWidth = Math.max(1, width - 3);
  let body = listBody(state, visibleRows(state), ruleWidth, rowWidth);
  const bodyHeight = Math.max(0, height - headers.length);
  const selectedAt = body.findIndex((line) => line.id === state.selectedId);
  if (bodyHeight > 0 && body.length > bodyHeight && selectedAt >= 0) {
    const start = Math.max(0, Math.min(selectedAt - Math.floor(bodyHeight / 2), body.length - bodyHeight));
    body = body.slice(start, start + bodyHeight);
  } else {
    body = body.slice(0, bodyHeight);
  }
  return [
    ...headers,
    ...body.map((line) => {
      if (line.section) return sectionText(line.text, width, state.color);
      return selectedRowText(
        fitText(line.text, rowWidth).trimEnd(),
        width,
        line.id !== undefined && line.id === state.selectedId,
        state.color,
      );
    }),
  ];
}

// A section heading as a strip on the darker surface.
function sectionText(text: string, width: number, color: boolean): string {
  return fillLine(` ${paint(text, ["subtext", "bold"], color)}`, width, "base", color);
}

export function changesTitle(state: ViewState): string {
  const filter = state.filter || state.filterEditing ? ` /${state.filter}${state.filterEditing ? "▌" : ""}` : "";
  return `Changes (${state.showAll ? "all" : "open"}, ${visibleRows(state).length})${filter}`;
}

// The document switcher: the three documents as tabs on a strip, with the
// current one filled in the accent colour, or [spec] plan tasks without
// colour.
export function switcherText(documentKind: ReaderDocument, width: number, color: boolean, review = false): string {
  const kinds: ReaderDocument[] = review || documentKind === "review" ? [...DOCUMENT_KINDS, "review"] : DOCUMENT_KINDS;
  const tabs = kinds.map((kind) => {
    if (kind === documentKind) return pillText(kind, "accent", color);
    return color ? paint(` ${kind} `, ["subtext"], true) : kind;
  });
  return fillLine(` ${tabs.join(" ")}`, width, "surface0", color);
}
