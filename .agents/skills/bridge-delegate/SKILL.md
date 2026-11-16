---
name: bridge-delegate
description: Use only when the owner directly asks to delegate or resume an approved change.
---

# Delegate an approved change

Delegate the approved change to one implementation agent in a Herdr worktree. The Bridge does not do the code review: a Claude implementation agent reviews its own branch, and a Pi implementation agent has no code review yet.

## Choose the path

1. Find `nautilus-logbook` with `NAUTILUS_LOGBOOK`, else `$NAUTILUS_HOME/nautilus-logbook`. When `NAUTILUS_HOME` is unset, use the default module home from `discoverModules` in `scripts/bridge.ts`.
2. Take the unrecorded path when the owner asks for an unrecorded change, even when the Logbook is available.
3. When the Logbook is missing, tell the owner where you looked and ask them to confirm an unrecorded change. Stop if they do not confirm.
4. Otherwise, take the recorded path. Never decide the path from the form of a change ID.

## Check approval and repository details

1. Run `logbook show` through its npm script:

   ```sh
   npm --prefix "$LOGBOOK" run -s logbook -- show <change-id> --json
   ```

   Stop unless `spec.md`, `plan.md`, and `tasks.md` are all approved.

   For an unrecorded change `<repository-id>/<slug>`, skip `logbook show`. The command reads `${TMPDIR:-/tmp}/nautilus-bridge/<repository-id>/<slug>/` and checks approval itself.
2. Find the target repository path through Charts when available. Run `charts show <repository-id> --json` through its npm script and use `local_path` only when `local_path_status` is `ok`. If Charts is missing or has no usable local path, ask the owner for the path and pass it with `--repo-path`.
3. Read the target repository's branch rules. Propose a branch that follows those rules. If there are no rules, use `<type>/<change-id>-<slug>` for a recorded change, such as `feat/NBR-0012-commit-symbolic-links`. For an unrecorded change, use `<type>/<slug>`. Ask the owner to confirm the type.
4. With Charts, use its `default-branch`; use `main` when that field is absent. Without Charts, use the repository's `origin/HEAD`, then `main` if it is not set.
5. Ask the owner which implementation agent to use: Pi (preselected) or Claude. For a resume, the worktree keeps its agent; leave out `--agent` unless the owner names one.
6. Show the owner the change ID, branch, base, repository path, and agent. For an unrecorded change, also show that it is unrecorded. Ask the owner to confirm them before running the command.

## Run the delegation

1. Confirm that the owner directly asked for delegation. For a resume, ask the owner to confirm `--resume` in this session. Do not infer this approval from an earlier request.
2. Run inside Herdr from the Bridge repository root:

   ```sh
   npm run -s bridge -- delegate <change-id> --branch <branch> --base <ref> [--unrecorded] [--agent <pi|claude>] [--repo-path <path>] [--resume] [--timeout <seconds>] [--json]
   ```

   A recorded change ID has the form `<KEY>-<NNNN>`, such as `NBR-0006`. An unrecorded change ID has the form `<repository-id>/<slug>`, and you pass `--unrecorded`.

3. The command checks approval, committed Logbook documents, repository path, and existing worktree state. With `--unrecorded`, it reads approval from the documents' frontmatter, does not check for uncommitted changes, and stops when the folder is gone, because unrecorded changes do not survive a restart. For a recorded change whose target repository has an `origin` remote, it records `remote` and `branch` in `spec.md` and commits that file in `changes/` before it creates a worktree. It stops and names both values when `spec.md` already records a different remote or branch; show them to the owner and ask how to continue. It stops rather than sending another prompt to an agent that is working or blocked, when the worktree runs a different agent than `--agent` names, or when the worktree's agent is unknown and `--agent` is not given. If it stops and names `docs/herdr-setup.md`, point the owner to that guide.
4. Report the command result, workspace, worktree, branch, agent, and agent status. If it times out, leave the workspace for the owner to inspect. Before every send, `delegate` checks that the expected agent is in the pane's foreground. Herdr can refuse a prompt before queuing it if it exceeds the terminal's 1,024-byte line limit. In that case, `delegate` waits and retries within the timeout while the same agent stays idle and in the foreground. It never resends a prompt Herdr accepted. Do not retry the prompt yourself.

The delegation prompt in [`templates/delegate-prompt.md`](../../../templates/delegate-prompt.md) tells the implementation agent how to report, review its branch when it is Claude, open the merge request, and name the change owner's next step.
