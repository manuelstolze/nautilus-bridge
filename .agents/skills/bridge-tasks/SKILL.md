---
name: bridge-tasks
description: Draft the ordered task list for a change with an approved specification and plan, record its approval, and queue the change for the watcher. Use when the change owner asks to draft or change tasks, or when bridge-specify hands over an approved change. Never implements.
---

# Draft the task list

Create an ordered task list that covers the approved plan. Do not implement the tasks.

Started directly, this skill drafts inline. When `bridge-specify` starts it in a subagent, draft and write the task list, then return whether the write succeeded, the task count, and the acceptance-criterion coverage result (all covered or the uncovered IDs), and stop. After a resume with feedback, return those fields plus a short list of what changed. Do not return the task-list body. The main session asks for approval, records it, and queues the change.

## Choose the path

1. Find the `logbook` command on `PATH`. When `NAUTILUS_LOGBOOK` names a checkout, use `node "$NAUTILUS_LOGBOOK/bin/logbook.js"` instead. A missing command means the Logbook is unavailable.
2. For an unrecorded change the change owner asks for, read [Check the change](rare-paths.md#check-the-change) in `rare-paths.md`, even when the Logbook is available.
3. When the Logbook command is unavailable, tell the change owner and ask them to confirm an unrecorded change. If they confirm, read [Check the change](rare-paths.md#check-the-change); otherwise stop.
4. When the Logbook is available and the change owner did not ask for an unrecorded change, take the recorded path. Never decide the path from the form of a change ID.

## Check the change

For a recorded change:

1. Read its status through the Logbook command:

   ```sh
   logbook show <change-id> --json
   ```

2. Stop unless `spec.md` and `plan.md` are both `approved`. Ask the change owner if the change ID is unclear.
3. Read the approved specification and plan with `logbook show <change-id> --document spec --json` and `logbook show <change-id> --document plan --json`. Do not read their file paths.

## Draft and review tasks

State each task's outcome in its title line, in one or two sentences, as the observable result: what a user, a test, or a reviewer sees when the task is done. Code-level choices, such as function names, data shapes, and libraries, live in the plan's `D<n>` decisions or approach, and the task's `Plan:` line points to them. The title line holds the whole outcome, so a task has no `Outcome:` sub-bullet.

Every task has a `Covers:` line with the requirement and acceptance criterion IDs it covers, a `Plan:` line with the plan section, affected area, or `D<n>` decision IDs it follows, a `Files:` line with the paths or globs from the plan's affected files that the task reads or changes, or `None`, and a `Check:` line. Put them in the order `Covers:`, `Plan:`, `Files:`, `Check:`. This applies to recorded and unrecorded task lists. `Files:` is where the implementation agent starts, not a limit: it reads those files first and others only after a search. A task that adds or changes tests names its test file in `Files:`.

Before showing a task-list draft, check that every acceptance criterion appears in at least one `Covers:` line and that every ID in those lines exists in the approved specification. Correct any ID that does not exist. If a criterion is uncovered, name it to the change owner and add coverage before showing the draft. When the specification has no IDs, refer to its requirements and acceptance criteria by position in `Covers:`, such as `requirement 2` and `acceptance criterion 3`, and do not change the specification.

For a recorded change:

1. Run `logbook check --json` before drafting. Show its warnings. If a Logbook command fails, read `error.message`, show it, and stop. Use `error.code` for a decision; do not infer a code from the message:

   ```sh
   logbook check --json
   ```
2. Draft ordered tasks that together cover every acceptance criterion and follow the approved plan. Give each task an outcome as described above and an observable check. Include important failure and boundary cases.
3. Write the task list with `logbook write <change-id> tasks --json`. Send the body on standard input, starting with `# Tasks: <title>` and using the `Task list` and `Verification` sections. Do not copy a template or add frontmatter; the Logbook creates and manages it. The `write` command checks the change and refuses a body that adds errors.
4. Do not run `logbook check` or read the task list back after `write`. After a successful write, [ask for approval](#ask-for-approval).

For an unrecorded change, read [Draft the task list](rare-paths.md#draft-the-task-list) instead.

## Ask for approval

Show the change ID and every open question that needs the change owner's answer (or `None`), and ask for approval. Do not print the document bodies. After a rewrite for feedback, show only a short list of what changed, then ask again. Never approve a document yourself.

## Record approval

Only after the change owner clearly approves `tasks.md` in this session:

1. Record the approval through the Logbook command:

   ```sh
   logbook approve <change-id> tasks --json
   ```
2. Report the statuses and any sync warnings from the `approve` result. Do not run `logbook check` or read the task list back.

For an unrecorded change, read [Record approval](rare-paths.md#record-approval) instead.

If the approved specification or plan does not support a required task, stop and ask the change owner. Do not change approved documents as part of this stage.

## Queue the change

This step is only for a recorded change. After the task list is approved, propose queuing it so a watcher delegates it when ready. Queuing is the change owner's request to delegate (session rule II in `RULES.md`). Do not queue without the change owner's `yes` on the confirm line.

1. When the opening Logbook result is not in hand, for example after a subagent drafted the task list, read it with `logbook show <change-id> --json`. Use its `repository` field to find the target repository in Charts. Find the `charts` command on `PATH`. When `NAUTILUS_CHARTS` names a checkout, use `node "$NAUTILUS_CHARTS/bin/charts.js"` instead. A missing command means Charts is unavailable. Read the repository entry with:

   ```sh
   charts show <repository-id> --json
   ```

   When `local_path_status` is `ok`, read the target repository's instructions for its branch rules. If Charts has no usable path but the change owner gave a path for this change, read the rules there. If neither gives a usable path, use the default branch pattern below; do not ask for a path.
2. Choose the type from the approved specification: `docs` for a documentation-only change, `fix` for a defect, or `feat` for new behaviour. If the specification does not make the type clear, ask the change owner for the type before showing the confirm line. First derive the scope from the Logbook ticket and Charts `resolved_ticket_key`, as [Ticket scope](../../../guide/delegate.md#ticket-scope) says: the ticket, else `<ticket key>-0`, else the change ID. Read the target repository's branch rules next. If the Logbook already records a branch, keep it for the first proposal. Otherwise, follow those rules; if there are no rules or they cannot be read, use `<type>/<scope>_<slug>`. For example, use `feat/ABC-1234_<slug>` when the scope is `ABC-1234`.
3. Read saved defaults with `bridge settings --json`. Use the change's recorded `harness_type` when set. Otherwise use saved `harness_type`; choose Pi only when none is saved. Use the recorded `harness_model` when set. Otherwise use saved `harness_model` only when the chosen harness type matches the saved type; use `default` when it does not. Use the recorded `review_request`, or `no` when none is set.
4. Show one line: `Queue <change-id> on <branch> with <harness-type>, model <model>, review <yes|no>? (yes / change / no)`. On `change`, let the change owner edit the branch, harness type, model, or review request, then show the line again. On `no` or no answer, queue nothing. Do not split this into separate confirmation questions.
5. Only after the change owner answers `yes`, run the queue step from the Bridge repository root:

   ```sh
   bridge queue <change-id> --branch <branch> --harness-type <pi|claude|copilot> --model <model> [--review|--no-review] [--machine <name>|--any-machine] [--repo-path <path>] --json
   ```

   Pass `--review` when the review request is `yes`; pass `--no-review` when it is `no`. Without `--machine` or `--any-machine`, the change targets this machine, and only this machine's watcher delegates it. Pass `--machine <name>` only when the change owner names another machine. Pass `--any-machine` only when the change owner asks for an untargeted change; a watcher delegates it only while that machine's `delegate_untargeted` setting is on (`bridge settings --delegate-untargeted on`).

   If a selected branch or harness differs from the values already in the opening Logbook result, first update those values through `logbook record <change-id> [--branch <branch>] [--harness-type <pi|claude|copilot>] --json`, so that `bridge queue` finds the selected values already recorded and does not stop with `branch-mismatch`. Do this only after `yes`, then run `bridge queue`. Pass `--repo-path` only when Charts has no usable local path for the target repository and the change owner gave one.
6. Report the result. When the JSON result has a `warnings` entry about a branch that does not contain the scope, show it to the change owner and offer to change the branch; the change is queued either way. For a failed JSON command, read `error.message` and branch on `error.code`. When `error.code` is `not-approved`, read `error.details.documents`; when it is `claim-held`, tell the change owner that the claim is held. In either case, stop and do not retry unless the change owner asks. To take a queued change out of the queue later, the change owner runs `bridge unqueue <change-id>`.

## Changes after approval

For a small fix to a recorded task list, use `logbook write <change-id> tasks --fix "<what>"`. It keeps every status and approval date. For a change that affects meaning:

1. Stop and ask the change owner.
2. After they agree, draft the new task list and write it with `logbook write` without `--fix`. The Logbook resets the specification, plan, and task list to `draft`. Do not read the reset documents back.
3. Return to `bridge-specify` to get approval for the specification and plan. This skill never approves them.
4. After they are approved, ask for approval of the task list. Only on its clear approval, run `logbook approve <change-id> tasks --json`.

For an unrecorded change, read [Changes after approval](rare-paths.md#changes-after-approval) instead.
