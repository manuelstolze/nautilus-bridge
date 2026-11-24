---
status: partly superseded by ADR 0015 and ADR 0021
---

# The viewer starts and stops the watcher

Partly replaces ADR 0010, which rejected refreshing from the viewer because the viewer is read-only and runs only while it is open.

The change owner wants one command to start everything on a machine. `bridge view` therefore starts `bridge watch` as its child process, with its own `--interval` and `--max-agents`, unless the change owner passes `--no-watch`. When a watcher already holds the machine's lock, the viewer uses that watcher and never stops it. When the viewer closes, it stops the watcher it started with an interrupt and waits until the watcher exits, so no delegation or cleanup is cut in half. The viewer itself stays read-only: it writes nothing to the Logbook, Charts, or a target repository. Only the watcher does, as ADR 0010 describes. A watcher that cannot start, or stops on an error, leaves the viewer running and shows why; the viewer does not restart it.

The viewer shows the watcher log on its own screen, opened with `l`. It reads the log file of its machine, whoever started the watcher, so the log is visible with `--no-watch` too. The watcher writes one log file per UTC day and keeps 14 days, so a long-running machine does not collect one large file.

## Considered options

- **Open the watcher in its own Herdr pane.** Rejected: the change owner wants the watcher to start and stop with the viewer, not to leave a pane to manage.
- **Run the poll loop inside the viewer process.** Rejected: the viewer would write to the Logbook itself and stop being read-only, which constitution rule IV forbids.
- **Open both from the Herdr project layout.** Rejected: it only works with that layout, and the viewer still could not show the watcher's state.
- **Restart a failed watcher automatically.** Rejected: most start failures, such as a logged-out `gh`, repeat until the change owner acts, so a restart would only loop.
- **One log file per change.** Rejected: watcher events that belong to no change still need a file, and the change ID on each line already tells changes apart.

## Consequences

- The watcher runs only while a viewer runs, unless the change owner starts `bridge watch` by hand. Queued changes wait and dependents stay blocked while no viewer is open.
- The viewer needs what the watcher needs only to start it: without the Logbook, `gh` or `glab`, or Herdr, it runs without a watcher and says so.
- The watcher writes nothing to standard output when the viewer runs it, so its lines do not break the viewer's screen. The log file is the only record.
- The old `watch.log` is renamed once to the date of its last line, and then ages out like the other daily files.
- Constitution rule IV's "read-only viewer" is clarified through the `update-constitution` skill: the viewer starts and stops the watcher but writes nothing itself.
