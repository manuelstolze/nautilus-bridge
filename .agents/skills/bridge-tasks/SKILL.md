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

For a recorded change:

1. Read its status through the Logbook command:

   ```sh
   npm --prefix "$LOGBOOK" run -s logbook -- show <change-id> --json
   ```

2. Stop unless `spec.md` and `plan.md` are both `approved`. Ask the owner if the change ID is unclear.
3. Read the approved specification and plan with `logbook show <change-id> --document spec --json` and `logbook show <change-id> --document plan --json`. Do not read their file paths.

For an unrecorded change `<repository-id>/<slug>`, use the folder `${TMPDIR:-/tmp}/nautilus-bridge/<repository-id>/<slug>/` instead. Stop if it is missing; unrecorded changes do not survive a restart. Read `status` from the frontmatter of `spec.md` and `plan.md` there, and stop unless both are `approved`.

## Draft and review tasks

For a recorded change:

1. Run `logbook check --json` through the Logbook npm script before drafting. Show its warnings. If a Logbook command fails, show its error and stop:

   ```sh
   npm --prefix "$LOGBOOK" run -s logbook -- check --json
   ```
2. Draft ordered tasks that together cover every acceptance criterion and follow the approved plan. Give each task a clear outcome and an observable check. Include important failure and boundary cases.
3. Write the task list with `logbook write <change-id> tasks --json`. Send the body on standard input, starting with `# Tasks: <title>` and using the `Task list` and `Verification` sections. Do not copy a template or add frontmatter; the Logbook creates and manages it. The `write` command checks the change and refuses a body that adds errors.
4. Do not run `logbook check` or read the task list back after `write`. Show the body written in step 3 to the owner and ask for approval. Do not approve it yourself.

For an unrecorded change, read "Draft the task list" in `rare-paths.md` in this skill's folder instead.

## Record approval

Only after the owner clearly approves `tasks.md` in this session:

1. Record the approval through the Logbook command:

   ```sh
   npm --prefix "$LOGBOOK" run -s logbook -- approve <change-id> tasks --json
   ```
2. Report the statuses and any sync warnings from the `approve` result. Do not run `logbook check` or read the task list back.

For an unrecorded change, keep the existing step: set `tasks.md` to `status: approved` and add the current `approved: YYYY-MM-DD` date in its frontmatter. Do not run `logbook check` or commit.

If the approved specification or plan does not support a required task, stop and ask the owner. Do not change approved documents as part of this stage.

## Queue the change

This step is optional and only for a recorded change. After the task list is approved, offer to queue the change, so a watcher delegates it when it is ready. Queuing counts as the owner's request to delegate ([rule II](../../../CONSTITUTION.md#ii-delegate-only-on-direct-request)), so run nothing without the owner's confirmation.

1. Read the target repository's branch rules. Propose a branch that follows those rules. If there are no rules, use `<type>/<change-id>-<slug>`, such as `feat/NBR-0012-commit-symbolic-links`. Ask the owner to confirm the type.
2. Ask the owner for the harness type: Pi (preselected) or Claude.
3. Show the owner the change ID, branch, and harness type. Ask them to confirm both the branch and the harness type. If they decline or do not answer, stop without queuing.
4. Only after the owner confirms, run from the Bridge repository root:

   ```sh
   npm run -s bridge -- queue <change-id> --branch <branch> --harness-type <pi|claude> [--repo-path <path>] --json
   ```

   Pass `--repo-path` only when Charts has no usable local path for the target repository and the owner gave one.
5. Report the result. If the command refuses, show its message and stop; do not retry with other values unless the owner asks. To take the change out of the queue later, the owner runs `npm run -s bridge -- unqueue <change-id>`.

## Changes after approval

For a recorded task list, use `logbook write <change-id> tasks --fix "<what>"` for a small fix. It keeps every status and approval date. For a change that affects meaning, stop and ask the owner. After the owner agrees, draft the new task list, then write that body with `logbook write` without `--fix`. The Logbook resets the specification, plan, and task list to `draft`. Read the reset specification and plan with `logbook show --document`, show them to the owner, and ask for approval again. Return to `bridge-specify` to get approval for the specification and plan. After they are approved, show the task list body already in hand and ask the owner to approve it. Only then run `logbook approve <change-id> tasks`.

If an approved unrecorded `tasks.md` needs a change that changes its meaning, stop and ask the owner before editing it. Then set it back to `status: draft`, remove its `approved` date, and ask the owner to approve it again.
