# The Bridge records Copilot's folder trust and starts implementation agents with all tools allowed

GitHub Copilot CLI (`copilot`) is a third harness type. Started interactively in a folder it does not trust yet, it asks whether to trust the folder; and it asks before every tool it runs. Either question blocks an unattended implementation agent. `--trust-folder` trusts a folder for one `-p` (prompt-mode) session only, and the Bridge types the prompt into a running interactive agent, so interactive sessions cannot use it. `copilot config` cannot change `trustedFolders`; Copilot adds a folder to that array in its `config.json` (in `~/.copilot`, or `COPILOT_HOME`) when the user chooses to remember it at the question.

## Folder trust

The Bridge follows [ADR 0042](0042-the-bridge-records-claudes-repository-trust-in-claudes-file.md) for Copilot: the same `trustRepository` opt-in, the same moments (`bridge delegate`, also with `--resume`, watcher delegations, `bridge review`, and `bridge specify`, on both backends), the same atomic write with a read-back, and a warning that names the folder when it fails. The Bridge adds the repository's main checkout, found as for Claude, to `trustedFolders` in Copilot's `config.json`, once, and writes nothing when the folder is already listed. The file is JSON with comments that Copilot manages itself, so the write changes only that array and keeps every other key and comment. `bridge trust` records Copilot's trust as well as Claude's. A Copilot session never gets Claude's trust, and a Claude session never gets Copilot's; with the Herdr TUI picker in review, where the harness is not known yet, both are recorded.

Validated on 2026-12-17 with Copilot CLI 1.0.128 in an isolated `COPILOT_HOME`, with negative controls: an entry written from outside before the start prevents the question; trusting a folder covers its subfolders and every linked worktree of that repository, so one main-checkout entry covers all worktrees; a trusted subfolder does not cover its parent; a running session keeps an entry written from outside. This behaviour is undocumented, so the read-back and the warning make a change visible.

## Permission flags

Implementation agents (delegate, watcher, resume) and specify sessions start Copilot with `--allow-all-tools`, so they run without waiting for tool approvals. Review agents start it without the flag, so they stay read-only (constitution rule II). On herdr-core the Bridge builds the argument list. On Herdr TUI the picker runs a bare `exec` and cannot get arguments from the Bridge, so it adds `--allow-all-tools` for Copilot only when the pane environment sets `NAUTILUS_HARNESS_ALLOW_ALL=1`: the Bridge sets it for specify panes it starts, the example Herdr Plus layout sets it for implementation panes, and no review pane gets it. A plain-shell start passes the flag after `--`.

This lets a delegated Copilot session run any tool without asking; the change owner accepted that for implementation and specify sessions.

## Considered options

- **Add the main checkout to `trustedFolders` (chosen).** The question never appears, and one entry covers every worktree.
- **Leave the question to the change owner.** Rejected: the unattended agent blocks.
- **`--trust-folder`.** Rejected: prompt mode only.
- **One entry per worktree.** Rejected: the list grows and the main-checkout entry already covers them.
- **`--allow-all-tools` for every Copilot start (chosen only for implementation and specify).** Rejected for review: it conflicts with rule II.
- **No flags.** Rejected: the agent blocks on every tool approval.
- **`--allow-all`.** Rejected: it also opens all paths and URLs.
- **Count Copilot's token usage.** Not done: the format of its session store is unknown, so usage is unavailable for Copilot.
