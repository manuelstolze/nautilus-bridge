---
status: partly superseded by ADR 0043
---

# The Bridge records Claude's repository trust in Claude's file

Claude asks whether to trust a repository the first time it starts in it. It asks once per repository: the question names the main checkout, and one yes covers every worktree of that repository. When the Bridge started Claude in a new worktree of a repository that Claude did not trust yet, Herdr TUI or hc reported `blocked`, and the delegation stopped before the prompt. The change owner had to attach, answer, and resume by hand; MGC-0001 stopped this way on 2026-12-05. Claude has no documented command or option that trusts a folder ahead of time; `-p` skips the question for one run only.

So the Bridge records the answer itself, before Claude starts: it sets `projects["<main checkout>"].hasTrustDialogAccepted` to `true` in `~/.claude.json`, Claude's own file. This is the Bridge's first write into a harness's file. Claude is a harness, not a Nautilus module, so the rule that the Bridge reads and writes no other module's files does not apply; preparing the harness is part of delegating.

- **Opt-in, per machine.** The Bridge writes only when the change owner turned on `trustRepository` in `${XDG_CONFIG_HOME:-~/.config}/nautilus-bridge/settings.json`, a versioned file changed with `bridge settings`, as Charts and the Library keep their per-machine configuration. A missing file or key means off; an invalid file means off with a warning. `bridge trust <local path>` writes for one repository whatever the setting, and `bridge-charts-onboard` offers it when it adds a repository.
- **When.** With the setting on, before Claude starts for `bridge delegate`, also with `--resume`, a watcher delegation, and `bridge review`, before the claim, on Herdr TUI and herdr-core. It writes when the harness is Claude, or not known yet, as with the Herdr TUI picker in review. The flag has no effect on Pi, so Pi is skipped.
- **Where.** The main checkout: the parent of `git rev-parse --path-format=absolute --git-common-dir`. Charts' local path or `--repo-path` may point at a linked worktree, which `--show-toplevel` would give.
- **How.** Running Claude sessions write the same file. When the flag is already `true`, nothing is written. Otherwise the Bridge reads the file again, changes only that one key and keeps every other key and value, writes `<file>.<pid>.tmp` next to it, renames it over the original, and reads it back. A missing file is created with only that entry.
- **On failure.** A failed write or read-back is a warning that names the repository, and Claude starts anyway. If Claude then reports `blocked` before the prompt, the run stops as it did before, with the screen tail and the hint.

The file is undocumented, and its format may change; the read-back and the warning make such a change visible, and the hard stop stays the fallback. A Claude session may overwrite the file right after the write and drop the key; the read-back narrows this, and the next run writes again.

## Considered options

- **Write the trust flag into `~/.claude.json` before Claude starts (chosen).** The question never appears, so no screen reading or key sending is needed.
- **Answer the question on screen.** Rejected: it depends on the dialog's wording and layout.
- **Fail the harness check and ask the change owner to trust the repository by hand.** Rejected: still a manual step for every new repository.
- **Wait for the change owner while Claude is blocked.** Rejected: still manual, and the watcher runs unattended.
- **An option on each command, or a Charts field per repository, instead of a per-machine setting.** Rejected: the watcher needs a persistent switch, and a Charts field changes Charts' schema.
- **Stop the run when the write fails.** Rejected: a failed write leaves today's behavior, which the hard stop already covers.
