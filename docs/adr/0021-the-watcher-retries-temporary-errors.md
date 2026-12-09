---
status: accepted
---

# The watcher retries temporary errors

Partly replaces ADR 0012, in which a watcher stopped on any error and the viewer showed why.

The watcher is the normal way to delegate, so it keeps running through temporary errors. It retries external failures (exit code 4, ADR 0017) with exponential backoff that starts at the poll interval and is capped at 15 minutes. There is no retry limit, and the watcher logs each attempt. Failures are isolated per change and per host: one failing change or host does not stop the others, which keep their normal poll.

The watcher stops only on errors that need the change owner:

- a new `unauthenticated` error code, for a lost login;
- usage errors;
- an unsupported module version;
- lock errors.

External failures of the Logbook are all retried for now.

The viewer shows a retried change as `retrying since HH:MM (<reason>)` on its row, and a failure of the whole watcher in its status line. It still does not restart a stopped watcher, as ADR 0012 decided: the errors that stop the watcher repeat until the change owner acts.

## Considered options

- **Keep stopping on every error.** Rejected: a host outage or a short network failure stops delegation and marking done on that machine until the change owner notices and starts the watcher again.
- **A fixed retry count, then stop.** Rejected: an outage longer than the count stops the watcher anyway, and the change owner has to restart it for an error that has already gone.
- **A process manager, such as launchd, restarts the watcher.** Rejected: it restarts the whole watcher on any error, also on errors that need the change owner, depends on the operating system, and the viewer would no longer be the one that starts the watcher (ADR 0012).
- **Retry per poll instead of per change.** Rejected: one failing change or host would hold back every other change in the same poll.

## Consequences

- The Bridge adds the `unauthenticated` error code, a minor version change under ADR 0017.
- Logbook external failures are all retried, so a Logbook remote that rejects credentials shows as retrying until the Logbook reports `unauthenticated` in its own change.
- A timeout from the 60-second limits that NBR-0062 adds counts as an external failure.
- `guide/watch.md` and `guide/view.md` change with the code.
