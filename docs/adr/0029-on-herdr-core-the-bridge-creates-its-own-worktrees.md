---
status: partly superseded by ADR 0031 and ADR 0032
---

# On herdr-core the Bridge creates its own worktrees

The change owner is moving from Herdr TUI (`herdr`) to herdr-core (`hc`), the terminal core under herdr-app. herdr-core has labelled terminals that report their agent's status, but no worktrees, workspaces, tabs, harness picker, or `agent start --kind`, and herdr-app only arranges terminals. For a limited overlap the Bridge supports both, picks the backend from where it runs, and keeps each change on the backend that started it, found from what exists: hc terminals labelled with the change ID, or a Herdr workspace for its worktree.

On herdr-core, the Bridge creates the worktree itself with Git, at the path layout Herdr TUI uses: `~/.herdr/worktrees/<repository folder>/<branch, lower-cased, "/" replaced by "-">`. Both backends then use one place, and the folder trust Claude already has there keeps working.

On herdr-core, the Bridge starts `pi` or `claude` directly in a plain hc terminal in the worktree, with `hc run --bg --no-parent`, labelled `nautilus.change=<change-id>` and its role, and sends the prompt once `hc get` reports the agent `idle`. The harness type is always known when the Bridge delegates, so the picker adds nothing, and herdr-app stays optional. A review opens one such terminal per review axis.

A spike on 2026-11-25 with hc 0.1.22 confirmed what this relies on. Claude Code reported `blocked` (its folder-trust question), `idle`, `working`, and `done` as `status.state`. Pi 1.6.1 reported `idle`; without a model configured it could not start a turn, so its `working` and `blocked` states were not seen, and the change owner chose to start Pi like Claude. A `--no-parent` terminal kept running after the shell that started it ended.

## Considered options

- **A Nautilus-owned worktree folder, or a folder beside the repository.** Rejected: worktrees of the two backends would live in two places, and Claude would ask about trust again.
- **hc templates per harness type.** Rejected: templates live in the change owner's hc configuration, which the Bridge would have to install and keep in step.
- **The harness picker in an hc terminal.** Rejected: the Bridge always knows the harness type, so the picker only adds a step that can fail.
- **herdr-app spaces and tabs for a change's terminals.** Rejected: herdr-app would become required, and hc labels already group a change's terminals. See [ADR 0030](0030-on-herdr-core-each-change-gets-its-own-herdr-app-space.md) for the later herdr-core decision that keeps herdr-app optional.
