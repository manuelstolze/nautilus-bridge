---
status: partly superseded by ADR 0034
---

# The change owner turns the watcher on and off

Partly replaces ADR 0012. The change owner can press `w` on the watcher log screen to stop the watcher started by this viewer, or start one when none runs. The viewer does not stop a watcher it did not start and does not restart a failed watcher by itself.

## Considered options

- **Put the key on every screen.** Rejected: watcher control belongs with its log.
- **Stop a watcher started elsewhere.** Rejected: the viewer must not stop a process it did not start.
- **Restart a failed watcher automatically.** Rejected: repeated failures would cause a restart loop before the change owner acts.

## Consequences

- With `--no-watch`, pressing `w` starts a watcher with the default interval and agent limit.
- Each press of `w` is a separate start request. Repeated failures do not restart by themselves.
