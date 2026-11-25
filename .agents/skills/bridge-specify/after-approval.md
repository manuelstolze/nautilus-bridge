# Changes after approval

Read this when an approved specification or plan needs a change.

For a recorded change, use `logbook write <change-id> <spec|plan> --fix "<what>"` for a small fix. It keeps every status and approval date. For a change that affects meaning, stop and ask the change owner. After the change owner agrees, write the new body with `logbook write` without `--fix`. The Logbook resets the specification, plan, and any task list to `draft`. Read the documents with `logbook show --document`, show them to the change owner, and ask for approval again. Then run `logbook approve <change-id> spec plan`. After the change owner approves the new documents, draft the task list again as "After approval" in `SKILL.md` says; the path is already known.

For an unrecorded change, read "Changes after approval" in `rare-paths.md` in this skill's folder instead.
