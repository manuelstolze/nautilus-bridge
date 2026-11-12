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

A recorded change ID combines a repository key with a four-digit number that the Logbook assigns. Charts stores each repository's key and local path. If Charts does not list a repository, `bridge-specify` asks the owner to confirm the ID and key, then offers to register it. After agreement, it hands the confirmed ID, key when needed, and optional owner-provided local path to `bridge-charts`.

If an existing Charts entry has no key, `bridge-specify` asks the owner to add it with the Charts module's own `charts` skill and stops until Charts lists it. If the entry has no usable local path, it asks the owner to add one with that skill and provide an absolute local path for this change. The Bridge does not change existing Charts entries, read Charts files, or call `bridge-charts` for them. When the owner later asks to delegate, they provide the path again with `--repo-path`; the Logbook does not store it. Without Charts, `bridge-specify` asks for the repository ID, local path, and key, checks the key against the Logbook, and continues without registration. A ticket is optional. The Bridge does not contact a ticket tracker.

A Claude implementation agent reviews its own branch before it reports: `/code-review` for correctness, and a sub-agent that checks the branch against the specification and plan. It fixes clear, small findings and asks the change owner about the rest. A Pi implementation agent has no code review yet and ends with a warning that code review is not automated. When the checks pass and no code review finding is open, the agent pushes its branch and opens a draft merge request. After the merge, the change owner runs `bridge merge-request` to mark a recorded change done.

## Use

Ask the Bridge agent, for example Pi or Claude, from this repository:

- "Specify a change to `<repository>`: …" starts `bridge-specify`. The agent asks questions until the change is clear, then drafts the specification and plan for approval.
- "Draft the tasks for `<change-id>`" starts `bridge-tasks`.
- "Delegate `<change-id>`" starts `bridge-delegate`. Run it inside Herdr. The Bridge delegates only when the change owner asks for it directly.
- "Add a system, repository, or external service to Charts" starts `bridge-charts`. A direct request does not need another general confirmation. When `bridge-specify` finds a missing repository, it offers to register it. Only after the owner agrees does it hand the confirmed ID, key when needed, and optional owner-provided local path to `bridge-charts`.
- Add "as an unrecorded change" to a specify, tasks, or delegate request, for example "Specify an unrecorded change to `<repository>`: …". Unrecorded changes are named `<repository-id>/<slug>`.

Run `npm run bridge -- view` in a terminal to see the changes. The read-only viewer lists the Logbook's changes and, in a separate `Unrecorded` section, the unrecorded changes, with the merge request status of each recorded change. It needs the Logbook and its `changes/` folder.

After a merge request is merged, run `npm run bridge -- merge-request <change-id>`. It finds the merge request by the branch that `delegate` recorded, records its link and status in `spec.md`, and marks the change done. Without a change ID, it refreshes every approved change that records a branch.

## Requirements

| Needs | Without it |
| --- | --- |
| Node 20 or later | The Bridge does not run. |
| [Herdr](https://herdr.dev) | Delegation is not possible. The other stages work. |
| [`gh`](https://cli.github.com) or [`glab`](https://gitlab.com/gitlab-org/cli), logged in | The implementation agent cannot open a merge request, and `bridge merge-request` cannot find one, on GitHub or GitLab. |
| [`nautilus-logbook`](https://github.com/manuelstolze/nautilus-logbook) | The Bridge offers an unrecorded change, kept in the temporary folder until a restart. |
| [`nautilus-charts`](https://github.com/manuelstolze/nautilus-charts) | A direct `bridge-charts` request stops without a change. `bridge-specify` asks for the repository ID, local path, and key, checks the key with the Logbook, then continues without registration. |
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

## Rules

[CONSTITUTION.md](CONSTITUTION.md) holds the Bridge's mandatory rules, including what the Bridge is and is not responsible for.

## More

- [docs/structure.md](docs/structure.md): stages, approval, and the `delegate`, `merge-request`, and `view` commands in detail.
- [CONSTITUTION.md](CONSTITUTION.md): the mandatory rules.
- [GLOSSARY.md](GLOSSARY.md): the terms the Bridge uses.
- [CONTRIBUTING.md](CONTRIBUTING.md): how to change the Bridge.
