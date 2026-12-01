---
status: accepted
---

# A stop command stops this machine's watcher

Partly replaces ADR 0015. `bridge watch --stop` stops the watcher that holds this machine's live lock, wherever it was started: from the terminal viewer, a Herdr pane, or an `hc` terminal. It sends SIGTERM once, so the watcher shuts down as it does on Ctrl+C and releases its lock, and waits up to 10 seconds until the process has exited. `bridge watch --status` reports whether that watcher runs and whether queued delegation is paused, so other modules, such as the herdr-app `nautilus` mod, never read the Bridge's state files. The terminal viewer's `w` key keeps ADR 0015's rule: it stops only the watcher that viewer started.

## Considered options

- **Stop only a watcher the caller started.** Rejected: a switch outside the Bridge could not turn off a watcher started in a terminal.
- **Change the viewer's `w` key as well.** Rejected: not asked; the viewer keeps its own child.
- **Escalate to SIGKILL after the time limit.** Rejected: it could leave a claim half-written; `--stop` reports an `external` error instead.
- **Return at once with `watcher stopping`.** Rejected: a caller could not read the true state with `--status` right after.

## Consequences

- When `--stop` ends the viewer's watcher from outside, the viewer shows it as stopped.
- With no watcher running, `--stop` succeeds, so a switch can call it again safely.
