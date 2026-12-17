---
name: bridge-delegate
description: Delegate an approved change to an implementation agent in a worktree inside Herdr, resume a delegation, or recover a change that the watcher marked as needing the change owner. Use only when the change owner directly asks to delegate, resume, or recover a change.
---

# Delegate an approved change

Delegate the approved change to one implementation agent in a worktree, inside Herdr TUI or herdr-core. The implementation agent does not review its own branch; the change owner can start an advisory review with `bridge review` and still reviews the merge request (ADR 0022, ADR 0027).

Delegating a recorded change claims it for this machine first (ADR 0009). The machine name is `NAUTILUS_MACHINE`, else the lowercased host name. A change claimed by another machine is refused. A watcher may also delegate a queued change on its own: one targeted at its machine, which `bridge queue` sets by default, or an untargeted change while its `delegate_untargeted` setting is on. Delegating a queued change by hand is allowed on any machine, whatever its target machine, and its claim makes the watcher skip it.

## Recover a watcher failure

Use this path when `bridge watch` marks a change as needing the change owner.

1. Run `logbook show <change-id> --json`. Show the needs-owner reason from `bridge view` or the watcher log. Find and show the worktree path with `herdr worktree list --cwd <repository-path>` or `git -C <repository-path> worktree list --porcelain`, for the active backend.
2. Offer the change owner two choices:
   - **Resume:** use the full command from the watcher reason as it stands, without retyping it or dropping its options. Ask the change owner to confirm this command in the current session before running it.
   - **Stop:** ask the change owner to release the claim with the Logbook's `logbook-status` skill. Then run `bridge unqueue <change-id>`.

## Choose the path

1. Find the `logbook` command on `PATH`. When `NAUTILUS_LOGBOOK` names a checkout, use `node "$NAUTILUS_LOGBOOK/bin/logbook.js"` instead. A missing command means the Logbook is unavailable.
2. Take the unrecorded path when the change owner asks for an unrecorded change, even when the Logbook is available.
3. When the Logbook is missing, tell the change owner where you looked and ask them to confirm an unrecorded change. Stop if they do not confirm.
4. Otherwise, take the recorded path. Never decide the path from the form of a change ID.

## Check approval and repository details

1. Run `logbook show`:

   ```sh
   logbook show <change-id> --json
   ```

   Stop unless `spec.md`, `plan.md`, and `tasks.md` are all approved. Before asking for a branch, base, or harness type, check `prerequisites` from this result. A missing or empty list does not block. Any prerequisite status other than `done` blocks; show its ID and status as the reason, except `null`, which has the reason `not in the Logbook`. Keep the recorded order. If any prerequisite blocks, show all blockers and stop without asking for a branch, base, or harness type. The `delegate` command checks again before it claims or creates anything.

   If `claimed_by` names another machine, tell the change owner that machine holds the change and stop. Only the change owner releases a claim, with the Logbook's `logbook-status` skill.

   For an unrecorded change `<repository-id>/<slug>`, skip `logbook show`. The command reads `${TMPDIR:-/tmp}/nautilus-bridge/<repository-id>/<slug>/` and checks approval itself. Unrecorded changes have no prerequisites.
2. Find the target repository path through Charts when available. Run `charts show <repository-id> --json` and use `local_path` only when `local_path_status` is `ok`. When `NAUTILUS_CHARTS` names a checkout, run `node "$NAUTILUS_CHARTS/bin/charts.js"` instead. A missing command means Charts is unavailable. Keep `resolved_ticket_key` from the result. If Charts is missing or has no usable local path, ask the change owner for the path and pass it with `--repo-path`.
3. For a recorded change, first derive the scope from the Logbook ticket and Charts `resolved_ticket_key`, as [Ticket scope](../../../guide/delegate.md#ticket-scope) says: the ticket, else `<ticket key>-0`, else the change ID. Read the target repository's branch rules next. If the Logbook already records a branch, keep it. Otherwise, follow those rules. If there are no rules, use `<type>/<scope>_<slug>` for a recorded change. For example, use `feat/ABC-1234_<slug>` when the scope is `ABC-1234`. For an unrecorded change, use the ticket the change owner names, else `<ticket key>-0` from Charts `resolved_ticket_key`, else `<repository key>-0` with the `key` from `logbook key list --repo <repository-id> --json`. When the Logbook is unavailable or has no key record for the repository, skip this fallback. Only when none exists, use `<type>/<slug>`. Ask the change owner to confirm the type.
4. Use one base order in every case: the Charts `default-branch` when Charts names one, else the repository's `origin/HEAD`, else `main`.
5. Read saved defaults with `bridge settings --json`. Ask for the harness type that runs the implementation agent. Preselect the recorded `harness_type`; otherwise use the saved type. Choose Pi only when no type is saved. For a resume, the worktree keeps its agent; leave out `--harness-type` unless the change owner names one.
6. Ask for the harness model, from the list for that harness type in `bridge describe --json` (`harness_models`). Preselect the recorded `harness_model`; otherwise use the saved model only when the harness type in use matches the saved type. Use `default` when it does not. Pass the choice with `--model <name>`. See [Branch and base](../../../guide/delegate.md#branch-and-base).
7. Show the change owner the change ID, branch, base, repository path, harness type, and harness model. For an unrecorded change, also show that it is unrecorded. Ask the change owner to confirm them before running the command.

## Run the delegation

1. Confirm that the change owner directly asked for delegation. For a resume, ask the change owner to confirm `--resume` in this session. Do not infer this approval from an earlier request.
2. Run inside Herdr TUI or herdr-core from the Bridge repository root:

   ```sh
   bridge delegate <change-id> --branch <branch> --base <ref> [--unrecorded] [--harness-type <pi|claude|copilot>] [--model <name>] [--repo-path <path>] [--resume] [--review] [--with-review] [--timeout <seconds>] [--json]
   ```

   A recorded change ID has the form `<KEY>-<NNNN>`, such as `NBR-0006`. An unrecorded change ID has the form `<repository-id>/<slug>`, and you pass `--unrecorded`. Pass `--json` so a failure includes `error.code`, `error.message`, and `error.details`.

3. The command checks the recorded document statuses with `logbook show --json`.

   - With `--unrecorded`, it reads approval from document frontmatter and stops if the folder is missing because unrecorded changes do not survive a restart.
   - For a recorded change, it computes the machine name and claims the change with `logbook claim --machine <name>`, with `--remote` and `--branch` when the target repository has an `origin` remote, after the approval and prerequisite checks and before any Herdr call. It reports sync warnings and continues. A resume on the claiming machine claims again, which changes nothing.
   - If the machine name is not valid, it stops and names the value and `NAUTILUS_MACHINE`. Ask the change owner to set `NAUTILUS_MACHINE` to a valid name.
   - A failed `bridge delegate --json` command returns `error.code`, `error.message`, and `error.details`. Read `error.message` for the explanation and use `error.code` to choose a branch; do not infer a code from the wording.
   - If `error.code` is `prerequisites-open`, read `error.details.blocked_by`, show every prerequisite ID and reason in order, and stop. If `error.code` is `not-approved`, read `error.details.documents`, show the documents and `error.message`, and stop.
   - If `error.code` is `claim-held`, show `error.message` and the machine in `error.details` when present, then stop; do not retry. If another claim error occurs, show `error.message` and stop.
   - If `error.code` is `branch-mismatch`, show `error.message`, which names the recorded and requested values. Stop and ask how to continue.
   - If `error.code` is `worktree-exists`, show `error.message` and `error.details.resume_command`. Ask whether to run that resume command, and wait for confirmation in this session.
   - If `error.code` is `not-in-herdr`, tell the change owner to run the session inside Herdr TUI or herdr-core, and stop. If `error.code` is `refused` and the message names the other backend, the change stays on the backend that started it: tell the change owner to resume it there, and stop.
   - It also stops rather than sending a prompt to an agent that is working or blocked, to a different agent than `--harness-type` names, or to an unknown agent when `--harness-type` is not given. If it names `guide/herdr-setup.md`, point the change owner to that guide.
4. When the result has a `warnings` entry about a branch that does not contain the scope, show it to the change owner and offer to change the branch; the delegation went ahead. Report the command result, workspace, worktree, branch, agent, and agent status; inside herdr-core there is no workspace, and `hc ls --label nautilus.change=<change-id>` finds the agent's terminal. If it times out, leave the workspace or terminal for the change owner to inspect. For send checks and retries, see [Prompt sending](../../../guide/delegate.md#prompt-sending). Do not retry the prompt yourself.

The delegation prompt in [`templates/delegate-prompt.md`](../../../templates/delegate-prompt.md) tells the implementation agent how to report, warn that code review runs only on request with `bridge review`, open the merge request, and name the change owner's next step.
