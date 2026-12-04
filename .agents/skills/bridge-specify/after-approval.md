# Changes after approval

Read this when an approved specification or plan of a recorded change needs a change.

For a recorded change, use `logbook write <change-id> <spec|plan> --fix "<what>"` for a small fix. It keeps every status and approval date. For a change that affects meaning, stop and ask the change owner. After the change owner agrees, write the new body with `logbook write` without `--fix`. The Logbook resets the specification, plan, and any task list to `draft`. Do not read the reset documents back just to show them. Ask for approval again as "Ask for approval" in `SKILL.md` says. Then run `logbook approve <change-id> spec plan`. After the change owner approves the new documents, draft the task list again as "After approval" in `SKILL.md` says; the path is already known.
