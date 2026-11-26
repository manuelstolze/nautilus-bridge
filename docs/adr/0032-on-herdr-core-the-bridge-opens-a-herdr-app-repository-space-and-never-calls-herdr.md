---
status: accepted
---

# On herdr-core the Bridge opens a herdr-app repository space and never calls Herdr

herdr-app nests a worktree's space under its repository only while a space for the repository's main checkout is open, so a delegated change's space appeared on its own when the change owner had none. NBR-0085 grouped worktrees under a Herdr TUI repository workspace instead, but herdr-app never shows Herdr TUI workspaces, and that made the herdr-core path depend on the `herdr` command and server. On 2026-11-26 the change owner decided that on herdr-core every implementation delegation, resume, and review makes sure a **repository space** exists: any live hc terminal with a `herdr.space` label that started in the main checkout counts, the owner's too; otherwise the Bridge starts one idle, kept, background shell there, labelled `herdr.space=nautilus-repo-<repository-id>` and `nautilus.role=repository`. A failure is a warning, since the space only affects how herdr-app shows things. On herdr-core the Bridge never runs `herdr`: worktrees are plain Git worktrees, a change belongs to herdr-core only when an hc terminal carries its label, cleanup ends the change's terminals and removes the checkout and branch with Git and keeps the repository space, and `bridge watch --once` outside both backends asks hc before Herdr. This partly supersedes ADR 0029 (asking Herdr whether it holds a change) and ADR 0031 (Herdr grouping on herdr-core), and extends ADR 0030, whose per-change `herdr.space` labels stay.

## Considered options

- **An upstream herdr-app change alone.** Rejected: it needs a release or a forked `spaces` mod before it helps.
- **Calling herdr-app commands.** Rejected: herdr-app is not reachable from WSL, and ADR 0030 keeps contact to labels.
- **Always using the Bridge's own repository space.** Rejected: herdr-app nests under the first matching space, so it would add a second space next to the owner's.
- **Keeping one `herdr` call for ownership or cleanup.** Rejected: the Herdr TUI is going away, and hc labels decide ownership without it; a worktree without an hc terminal is kept rather than taken over.
