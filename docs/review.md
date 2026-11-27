# Review

`bridge review` starts an advisory [review](../GLOSSARY.md) of a delegated change: one review agent per review axis, each in a fresh session in its own Herdr tab or hc terminal in the change's worktree ([ADR 0027](adr/0027-the-bridge-opens-one-review-agent-per-axis.md)). The review is separate from the implementation agent ([ADR 0022](adr/0022-review-is-a-separate-step.md)). It never approves, marks ready, or merges a merge request; the change owner still checks every merge request ([constitution](../CONSTITUTION.md), rule IV).

```text
bridge review <change-id> [options]
bridge review <repository-id>/<slug> --unrecorded --branch <branch> [options]
```

| Option | Meaning |
| --- | --- |
| `--harness-type <pi\|claude>` | Harness for the review agents. Default: the change's recorded harness type, else the harness picker stays open in each tab. herdr-core has no picker, so there a review without either opens no terminal and stops. |
| `--repo-path <path>` | The target repository's path when Charts has no usable one. |
| `--branch <branch>` | The change's branch when none is recorded, and always for an unrecorded change. A branch that differs from the recorded one stops with `branch-mismatch`. |
| `--base <ref>` | The base to compare with. Default: the Charts default branch, else `origin/HEAD`, else `main`. |
| `--unrecorded` | Read an [unrecorded change](structure.md#unrecorded-changes) from the temporary folder. |
| `--json` | Print the result, or the [shared error shape](structure.md#command-errors), as JSON. |

The command runs inside Herdr TUI or herdr-core, as [Herdr setup](herdr-setup.md) describes, and stops with `not-in-herdr` elsewhere. A change is reviewed on the backend that started it: a change with hc terminals stops inside Herdr TUI with `refused` and a message that names herdr-core. Inside herdr-core, only hc is asked, so the review never runs `herdr` ([ADR 0032](adr/0032-on-herdr-core-the-bridge-opens-a-herdr-app-repository-space-and-never-calls-herdr.md)). Inside herdr-core, it then makes sure the target repository has a [repository space](herdr-setup.md#herdr-core) in herdr-app, so the change's space nests under it; a failure is a warning, and the review continues. It reads a recorded change with `logbook show`, without checking approval or prerequisites, and claims nothing. It writes nothing to the Logbook and touches no merge request.

When the harness is known, from `--harness-type` or the recorded harness type, as herdr-core always needs, the command runs the [harness check](herdr-setup.md#the-harness-check) before it finds the worktree: `command -v` must find the harness on the Bridge's `PATH`, `claude auth status` must report `loggedIn: true`, and `pi --list-models` must list at least one model, which for Pi means logging in with `/login` or configuring a model. A failed check, also for a harness that is not on `PATH`, starts no review agent and stops with `error.code: external`, exit code 4, and the harness message, ending in `Nothing was reviewed.` On herdr-core, each review terminal starts the harness by the absolute path the check found, so the hc holder's `PATH` does not matter. When the Herdr TUI picker chooses the harness later, the command runs no harness check. A review agent that reports `blocked` before its prompt fails with the last 5 non-blank lines of its screen and a hint for its harness, as [Blocked agents](herdr-setup.md#blocked-agents) describes.

## The review label

A merge request with the label `nautilus-review` gets a review of each new head commit from the [watcher](watch.md#reviews) on the machine that holds the change, as this command would start it. The implementation agent adds the label when the change is delegated with [`--review`](delegate.md#review-label); the change owner can also add it, or remove it to stop reviews of later commits, on the host. The watcher reviews only recorded changes with an `origin` remote and an open merge request; it records itself as the starter in `review.json` and logs when each review starts and how it ends. A review the change owner starts with this command is never ended by the watcher, and its report folder keeps the watcher from reviewing the same commit. `bridge delegate --resume --with-review` gives a resumed agent the latest review report; see [Resume with the review](delegate.md#resume-with-the-review).

## What review does

1. **Finds the worktree.** It looks up the branch with `herdr worktree list`, or with `git worktree list` inside herdr-core, in the target repository. Without a worktree on this machine, it stops with `worktree-missing` (exit code 1) and opens nothing.
2. **Reads the commit range.** The review covers the worktree's head commit, compared with its merge base with the base. The base is `origin/<base>` when the worktree has it, else `<base>`; the command does not fetch. Uncommitted changes are not reviewed; when the worktree has any, the review report and both prompts say so.
3. **Prepares the review report.** It creates the report folder for the head commit, or empties it when that commit was reviewed before, and writes `review.json`. A link or a folder of another user in the report path stops the command before any tab opens.
4. **Opens one tab per review axis.** A new Herdr tab runs a plain shell, so the command starts the [harness picker](herdr-setup.md#the-harness-picker) in it and answers it with the harness type, or leaves it for the change owner. Inside herdr-core, it starts the harness directly in a new hc terminal in the worktree instead, labelled `nautilus.change=<change-id>`, `nautilus.role=review`, `nautilus.axis=<axis>`, and `herdr.space=nautilus-<change-id>`. herdr-app names the change's space after the worktree folder, such as `feat-herdr-app-spaces`. The Bridge does not call herdr-app, so herdr-app stays optional. Closing the space in herdr-app ends the change's terminals, including a working agent. Each review agent then gets its axis prompt. A failed tab keeps the others, and the result names every tab's outcome.

## Review axes

The axes come from the `# Axis:` sections of [`src/stations/helm/review-prompt.md`](../src/stations/helm/review-prompt.md). A new axis is one more section, and its agent writes one more axis file.

| Axis | Reviews | Against |
| --- | --- | --- |
| `spec` | The diff and its commit messages | The approved specification, plan, and task list. A departure from the plan within the plan deviation limits is a note; any other mismatch is a finding. |
| `standards` | The diff | The target repository's `CONSTITUTION.md`, `CONTRIBUTING.md`, and other documented coding standards, and no generic baseline. |

Every prompt tells its review agent to change no file in the worktree, commit nothing, push nothing, and write only its own axis file. No harness enforces this.

## The review report

```text
${TMPDIR:-/tmp}/nautilus-bridge/reviews/<repository-id>/<change>/<commit>/
├── review.json     # repository, change, commit, merge_base, base, axes, started_at, uncommitted_changes,
│                   # started_by, panes, and, for a watcher review, ended
├── spec.md         # written by the Spec review agent
└── standards.md    # written by the Standards review agent
```

`<change>` is the change ID, or the slug of an unrecorded change. The report lives outside the worktree, so it survives the worktree's removal, but not a restart. `src/shared/review-report.ts` holds the folder, format, and verdict rules.

`started_by` is `watcher` or `command`. `panes` maps each axis to the pane ID or hc address of its review agent, written after the tabs open: a Herdr pane ID inside Herdr TUI, an hc terminal address such as `t7` inside herdr-core. `ended` holds the verdict and time once the watcher ends a review it started; a watcher review without it is running. A `review.json` written before these fields existed reads as started by the command and not running.

Each axis file starts with frontmatter `axis`, `commit`, and `verdict` (`clean` or `findings`), then `## Findings` and `## Notes`, each a list with one item per entry or `- None.`:

```markdown
---
axis: spec
commit: <commit>
verdict: findings
---

## Findings

- `src/stations/helm/review.ts:42` misses the merge base for an unrecorded change (spec R3)

## Notes

- T04 was split into two commits.
```

A finding names the file and line, what is wrong, and the document its rule or requirement comes from. A note does not affect the verdict.

## Verdict

| Verdict | When |
| --- | --- |
| `clean` | Every axis file says `clean`. |
| `findings` | At least one axis file says `findings`. |
| `incomplete` | An axis file is missing, or unreadable: it breaks the format, names another axis or commit, or says `clean` while it lists findings. |

The latest review of a change is the report folder whose `review.json` has the newest start time. The [viewer](view.md#review) shows its verdict and opens its axis files.
