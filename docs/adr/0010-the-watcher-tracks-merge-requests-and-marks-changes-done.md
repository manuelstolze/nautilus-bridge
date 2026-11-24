---
status: partly superseded by ADR 0012 and ADR 0022
---

Partly superseded by ADR 0012: the viewer now starts and stops the watcher.

# The watcher tracks merge requests and marks changes done

Replaces ADR 0005 once the first watcher change lands with the amendment of constitution rule IV.

The implementation agent still pushes its branch and opens a draft merge request as its last step, once every check passes and no code review finding is open. It now gives the merge request the label `nautilus` and creates the label in the repository when it is missing, so the change owner can tell agent-opened merge requests apart on the host. The branch recorded at delegation still finds the merge request on the host, with `gh` for `github.com` and `glab` for every other host, and the Logbook stores a snapshot of its link and status. The Logbook stays storage only and contacts no host (ADR 0002).

What changes is who refreshes the snapshot. The watcher, `bridge watch` in a Herdr pane on each of the change owner's machines, refreshes the merge requests of claimed changes on every poll. When a merge request is merged and the plan and task list are approved, it sets the change to `done` without asking, so a change's dependents are unblocked without the change owner. The change owner's confirmation is now the merge on the host, not a command run afterwards. The machine that holds the change's worktree then removes the worktree, its Herdr workspace, and its local branch, unless the worktree has uncommitted or unpushed work. Every step is logged to the watcher's pane and to a log file on its machine.

## Considered options

- **Keep the manual refresh (ADR 0005).** Rejected: the change owner runs it after every merge, and until then every change that names the merged one as a prerequisite stays blocked.
- **Record the status automatically, but set `done` only on the change owner's command.** Rejected: the merge on the host is already the change owner's decision, and a second confirmation adds a step without adding a check.
- **Refresh from the viewer.** Rejected: the viewer stays read-only and runs only while it is open.
- **A scheduled job that runs `bridge merge-request`.** Rejected: it runs out of sight, and the watcher needs a long-running process anyway to delegate queued changes.
- **Find merge requests by the `nautilus` label or by the change ID in their title.** Rejected: the recorded branch already finds the right merge request without guessing, and the label serves people, not the lookup.

## Consequences

- Constitution rule IV changes in the same change: the Bridge marks a change done when its merge request is merged, not when the change owner runs a command. Its reference moves from ADR 0005 to this ADR, and ADR 0005 gets `Superseded by ADR 0010`.
- A closed merge request is still only recorded and logged. It does not set a change to `abandoned`, and the worktree stays.
- At least one of `gh` and `glab` must be installed and logged in on every machine that runs a watcher. The watcher skips changes on the host of a missing one until it restarts.
- Watchers write `spec.md` only through the Logbook's commands, so several machines can record the same merge request without losing a commit (ADR 0009).
