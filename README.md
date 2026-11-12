<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="brand/nautilus/lockup-dark.svg">
    <img src="brand/nautilus/lockup.svg" alt="Nautilus" height="120">
  </picture>
</p>

<hr/>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="brand/lockup-dark.svg">
    <img src="brand/lockup.svg" alt="Nautilus bridge" height="80">
  </picture>
</p>

The Bridge is where work is ordered. It drafts the specification and plan for a change to one target repository together with the change owner, then the task list. The change owner approves each stage. On explicit request, the Bridge delegates the approved change to one implementation agent in a separate Herdr worktree.

The Bridge also keeps [the overview of all Nautilus modules](docs/overview.md).

## Service map

```mermaid
flowchart LR
    Bridge[nautilus-bridge]
    Logbook[(nautilus-logbook)]
    Charts[(nautilus-charts)]
    Library[(nautilus-library)]
    Herdr[Herdr]

    Bridge -.->|documents and approvals| Logbook
    Bridge -.->|repositories and paths| Charts
    Bridge -.->|knowledge| Library
    Bridge -->|delegation| Herdr
```

Solid lines are required. Dashed lines are optional: the Bridge works without `nautilus-logbook`, `nautilus-charts`, and `nautilus-library`.

## Stages

| Stage | Skill | Result |
| --- | --- | --- |
| Specify and plan | `bridge-specify` | Approved `spec.md` and `plan.md` in the Logbook. |
| Tasks | `bridge-tasks` | Approved `tasks.md` in the Logbook. |
| Delegate | `bridge-delegate` | One implementation agent working on the change in a Herdr worktree of the target repository. |

Without the Logbook, or when the change owner asks for it, a change is an unrecorded change. Its documents are kept only in the temporary folder, `$TMPDIR/nautilus-bridge/<repository-id>/<slug>/`, until the computer restarts. Approval sets their frontmatter and is not committed.

A recorded change ID combines a repository key with a four-digit number that the Logbook assigns. Charts stores each repository's key. If Charts is missing, or does not list the repository or its key, the Bridge asks the owner to supply or confirm the missing values. A ticket is optional. The Bridge does not contact a ticket tracker.

A Claude implementation agent reviews its own branch before it reports: `/code-review` for correctness, and a sub-agent that checks the branch against the specification and plan. It fixes clear, small findings and asks the change owner about the rest. A Pi implementation agent has no code review yet and ends with a warning that code review is not automated. After the merge, the change owner marks a recorded change done.

## Use

Ask the Bridge agent, for example Pi or Claude, from this repository:

- "Specify a change to `<repository>`: …" starts `bridge-specify`. The agent asks questions until the change is clear, then drafts the specification and plan for approval.
- "Draft the tasks for `<change-id>`" starts `bridge-tasks`.
- "Delegate `<change-id>`" starts `bridge-delegate`. Run it inside Herdr. The Bridge delegates only when the change owner asks for it directly.
- Add "as an unrecorded change" to any of these, for example "Specify an unrecorded change to `<repository>`: …". Unrecorded changes are named `<repository-id>/<slug>`.

Run `npm run bridge -- view` in a terminal to see the changes. The read-only viewer lists the Logbook's changes and, in a separate `Unrecorded` section, the unrecorded changes. It needs the Logbook and its `changes/` folder.

## Requirements

| Needs | Without it |
| --- | --- |
| Node 20 or later | The Bridge does not run. |
| [Herdr](https://herdr.dev) | Delegation is not possible. The other stages work. |
| [`nautilus-logbook`](https://github.com/manuelstolze/nautilus-logbook) | The Bridge offers an unrecorded change, kept in the temporary folder until a restart. |
| [`nautilus-charts`](https://github.com/manuelstolze/nautilus-charts) | The Bridge asks for the target repository's local path. |
| [`nautilus-library`](https://github.com/manuelstolze/nautilus-library) | The Bridge skips the knowledge lookup. |

Modules are found in `NAUTILUS_HOME`. `NAUTILUS_<NAME>`, for example `NAUTILUS_LOGBOOK`, overrides one module's path.

## Setup

```bash
cd "$NAUTILUS_HOME/nautilus-bridge"
npm ci
npm run check
```

Skills live in `.agents/skills/`. For Claude Code, link them into the ignored `.claude/skills/`:

```bash
mkdir -p .claude/skills
for skill in .agents/skills/bridge-* .agents/skills/engineering/*; do
  ln -sfn "../../$skill" ".claude/skills/$(basename "$skill")"
done
```

To delegate, install Herdr and start your agent session inside it, as described in [docs/herdr-setup.md](docs/herdr-setup.md). The same guide explains how to choose the implementation agent per delegation.

## Responsible for

- Clarifying a change with the change owner and drafting its specification, plan, and task list.
- Recording the change owner's approvals in the Logbook, or in the frontmatter of an unrecorded change.
- Delegating an approved change to an implementation agent, and resuming it.
- Showing recorded and unrecorded changes in a read-only viewer.

## Not responsible for

- Storing the specifications, plans, and task lists. They live in `nautilus-logbook`, which also defines their format. Unrecorded changes are kept only in the temporary folder, until a restart, and cannot be moved into the Logbook later.
- The system catalog. The Bridge uses `nautilus-charts` when it is available.
- Storing knowledge. The Bridge reads it from `nautilus-library` when it is available.
- Code review for a Pi implementation agent. This is not automated yet.
- Marking a change done after the merge. The change owner does this.

## More

- [docs/structure.md](docs/structure.md): stages, approval, and the `delegate` and `view` commands in detail.
- [GLOSSARY.md](GLOSSARY.md): the terms the Bridge uses.
- [CONTRIBUTING.md](CONTRIBUTING.md): how to change the Bridge.
