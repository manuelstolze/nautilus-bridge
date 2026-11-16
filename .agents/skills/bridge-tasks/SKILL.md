---
name: bridge-tasks
description: Use when the owner asks to draft tasks for a change with an approved specification and plan.
---

# Draft the task list

Create an ordered task list that covers the approved plan. Do not implement the tasks.

## Choose the path

1. Find `nautilus-logbook` with `NAUTILUS_LOGBOOK`, else `$NAUTILUS_HOME/nautilus-logbook`. When `NAUTILUS_HOME` is unset, use the default module home from `discoverModules` in `src/shared/modules.ts`.
2. Take the unrecorded path when the owner asks for an unrecorded change, even when the Logbook is available.
3. When the Logbook is missing, tell the owner where you looked and ask them to confirm an unrecorded change. Stop if they do not confirm.
4. Otherwise, take the recorded path. Never decide the path from the form of a change ID.

## Check the change

1. Read the change status through the Logbook command:

   ```sh
   npm --prefix "$LOGBOOK" run -s logbook -- show <change-id> --json
   ```

2. Stop unless `spec.md` and `plan.md` are both `approved`. Ask the owner if the change ID is unclear.
3. Read the approved `spec.md` and `plan.md` from the Logbook change folder. Do not edit them.

For an unrecorded change `<repository-id>/<slug>`, use the folder `${TMPDIR:-/tmp}/nautilus-bridge/<repository-id>/<slug>/` instead. Stop if it is missing; unrecorded changes do not survive a restart. Read `status` from the frontmatter of `spec.md` and `plan.md` there, and stop unless both are `approved`.

## Draft and review tasks

1. Check the Logbook's `changes/` repository as described in "Check the changes repository" below.
2. Copy `$LOGBOOK/templates/tasks.md` to the change folder.
3. Write ordered tasks that together cover every acceptance criterion and follow the approved plan.
4. Give each task a clear outcome and an observable check. Include important failure and boundary cases.
5. Keep `tasks.md` at `status: draft`. Do not track implementation progress in it.
6. Run `npm --prefix "$LOGBOOK" run -s logbook -- check`.
7. Show the full task list to the owner and ask for approval. Do not approve it yourself.

For an unrecorded change, do not copy a template or run `logbook check`. Write `tasks.md` in the change folder, starting with `status: draft` frontmatter like `spec.md`, titled `# Tasks: <title>`, with the sections Task list and Verification. They match the Logbook template.

## Record approval

Only after the owner clearly approves `tasks.md` in this session:

1. Set its status to `approved` and add the current `approved: YYYY-MM-DD` date.
2. Run `npm --prefix "$LOGBOOK" run -s logbook -- check` and confirm it passes.
3. Check the `changes/` repository as described in "Check the changes repository" below.
4. Review the changes with `git -C "$LOGBOOK/changes" status` and `git -C "$LOGBOOK/changes" diff`. Stage only this change's `tasks.md`, with a path relative to `changes/`. `<folder>` is the change `path` from `logbook show` without its leading `changes/`:

   ```sh
   git -C "$LOGBOOK/changes" add <folder>/tasks.md
   ```
5. Commit in the `changes/` repository with this exact message:

   ```sh
   git -C "$LOGBOOK/changes" commit -m "📝 docs(logbook): approve <change-id> tasks"
   ```

For an unrecorded change, do only step 1. Do not run `logbook check` and do not commit.

If the approved specification or plan does not support a required task, stop and ask the owner. Do not change approved documents as part of this stage.

If an approved unrecorded `tasks.md` needs a change that changes its meaning, stop and ask the owner before editing it. Then set it back to `status: draft`, remove its `approved` date, and ask the owner to approve it again.

## Check the changes repository

The Logbook keeps change folders in `changes/`, a separate Git repository that the Logbook ignores. Run:

```sh
npm --prefix "$LOGBOOK" run -s logbook -- check --json
```

If a warning starts with `changes/ not found` or `changes/ is not a Git repository`, stop before creating or committing anything. Show the warning and tell the owner to set the repository up with the absolute path:

```sh
git init "$LOGBOOK/changes"
```

Show other warnings and continue.
