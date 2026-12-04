---
status: accepted
---

# One-shot commands record failed module calls in a command log

The one-shot commands `delegate`, `review`, `prepare`, `specify`, `queue`, and `unqueue` append one record to `commands-YYYY-MM-DD.jsonl` in the state directory for each failed call to a Nautilus module (Logbook, Charts), in the record format of [ADR 0037](0037-the-watcher-log-follows-the-opentelemetry-logs-data-model.md). A person at a terminal reads the error on screen, but an agent session that runs `bridge prepare`, `bridge queue`, or `bridge delegate` may be gone later, and nobody can tell which module call failed. The command log is always on, records failures only, redacts secret-like values, and never changes a command's output or exit code. It is a second daily log beside the watcher log, with its own 14-day retention, because the watcher log means one machine's watcher events, which the viewer and `bridge watch --log` show.

## Considered options

- **Record at the runner seam (chosen).** One wrapper around the injected runner covers every module call of a one-shot command, and `watch` and `view` stay untouched.
- **Record inside `moduleTransport` or `moduleFailure`.** Rejected: every caller needs a log, and the watcher and the viewer would write too.
- **Record in `renderError`.** Rejected: it sees only a command's final error, not the failed call, and misses failures that the command recovers from.
- **Append to the watcher log.** Rejected: it changes the watcher log's meaning and the viewer's log screen.
- **Record every command error or every call.** Rejected: errors are on screen, and a trace of all calls is not an error record.
- **An opt-in switch.** Rejected: the runs that need the record are agent runs, which would not turn it on in advance.

## Consequences

- Each failed module call is one `WARN` record with the event `bridge.command.module_failed`; a failure that the command recovers from is recorded too.
- `bridge describe --json` lists the event under the six commands, and renaming or removing it is a breaking change.
- A log that cannot be written gives one warning line on standard error, and the command goes on.
