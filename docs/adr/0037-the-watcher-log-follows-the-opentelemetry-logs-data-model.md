---
status: accepted
---

# The watcher log follows the OpenTelemetry logs data model

The watcher writes each event as one JSON object per line to `watch-YYYY-MM-DD.jsonl`, with the fields of the OpenTelemetry logs data model: `Timestamp`, `SeverityText` and `SeverityNumber` (INFO, WARN, or ERROR), `Body` with the event's sentence, and `Attributes` with a stable `event.name` and the event's fields, such as `change.id`. Every event name and its attributes are listed in `bridge describe --json`, and renaming or removing one is a breaking change. The watcher's standard output keeps today's readable line, and `bridge watch --log` prints the file readably. We chose a general, vendor-neutral standard because the goal is a better format for every watcher event, not security logging.

## Considered options

- **IEC 62351-14.** Rejected: it logs cyber security events of power-system equipment. Most watcher events, such as a delegation, a cleanup, or a prerequisite wait, have no class in it, so every line would carry an invented code.
- **RFC 5424 syslog with structured data.** Rejected: hard to parse in the viewer and to read raw, and it adds nothing the watcher needs without a syslog collector.
- **logfmt.** Rejected: a convention, not a formal standard.
- **Two files per day, readable text and JSONL.** Rejected: two records of one event can drift; `bridge watch --log` gives the readable view instead.

## Consequences

- Daily `.log` files in the old line format are no longer shown and age out under the existing retention.
- Scripts and agents can select events by `event.name` and `change.id` instead of matching text.
