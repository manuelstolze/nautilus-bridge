---
status: accepted
---

# The viewer changes watcher settings through the settings command

The change viewer has a settings screen, opened with `,`, that shows this machine's watcher settings and changes or resets them. It changes them only by running `bridge settings --<flag> <value> --json`, one call per confirmed value, and reads them with `bridge settings --json` when the screen opens and after each change. `bridge settings` stays the single writer and validates every value, and it tells a running watcher to reload (ADR 0044); the viewer still writes nothing itself (ADR 0012, ADR 0026). The viewer reads the allowed models for each harness type from the Bridge's own code, since the settings report does not list them. When a new harness type leaves the saved model invalid, the screen asks for a model first and sends both in one call. This extends ADR 0012, ADR 0026, and ADR 0044, and [constitution rule II](../../CONSTITUTION.md#ii-the-bridge-stays-within-its-responsibilities) names it.

## Considered options

- **The viewer writes `settings.json` itself.** Rejected: the viewer would stop writing nothing itself, and a second writer would repeat the validation and the reload signal.
- **A show-only screen.** Rejected: the change owner would still leave the viewer to change a setting.
- **A save-all step for several edits.** Rejected: one call per value keeps each failure tied to the value that caused it.
- **A panel on the log screen or a popup over any screen.** Rejected: the log screen stays about the watcher's activity, and a screen of its own leaves room for inline editing and errors.
- **Adding the model list to the `bridge settings --json` report.** Rejected: `bridge settings` stays unchanged; the model list is the Bridge's own read-only code.
