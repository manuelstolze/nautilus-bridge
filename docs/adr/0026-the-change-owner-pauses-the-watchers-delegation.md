---
status: accepted
---

# The change owner pauses the watcher's delegation

The delegation pause is a per-machine state in the Bridge state directory. `bridge watch --pause` and `--resume` write it; the viewer reads it and calls those commands. The watcher keeps following merge requests, marking changes done, and cleaning up; manual `bridge delegate` ignores the pause. This extends ADR 0015.

## Considered options

- **A viewer-written flag file.** Rejected: the viewer stays read-only and writes nothing itself.
- **A signal to the running watcher.** Rejected: the pause must work when no watcher runs and survive restarts.
- **A pause shared by all machines.** Rejected: the change owner controls delegation separately on each machine.
- **Separate switches for cleanup and merge request tracking.** Rejected: this change pauses delegation only.
