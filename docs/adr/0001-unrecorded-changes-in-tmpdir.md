---
status: accepted
---

# Unrecorded changes live in $TMPDIR behind an explicit flag

The Bridge must work without `nautilus-logbook`. In that case the documents of an unrecorded change are written to `$TMPDIR/nautilus-bridge/<repository-id>/<slug>/` and last only until the computer restarts. They are not committed, and approval is the `status: approved` frontmatter. Every stage and `bridge delegate` must be given `--unrecorded` to take this path. Without the flag, the Logbook flow does not change. The change owner can choose an unrecorded change even when the Logbook is available. When the Logbook is missing, the Bridge says so and asks the change owner to confirm.

## Considered options

- **Documents inline in the delegation prompt.** Rejected: `delegate` sends the prompt as one flattened line into the agent's pane. The agent cannot reread the documents, and resume would need a copy anyway.
- **A lasting folder (the main checkout's `.git/` or a cache folder).** Rejected: that is storing the documents without the Logbook's checks. Changes that must last belong in the Logbook.
- **Detect by ID form or by looking up both places.** Rejected: implicit and ambiguous. The flag keeps the Logbook path exactly as it is.

## Consequences

- An unrecorded change cannot be resumed after a restart. `delegate --resume` stops when the folder is gone.
- An unrecorded change cannot be moved into the Logbook later.
- Without Logbook templates, the skills name the sections of each document.
