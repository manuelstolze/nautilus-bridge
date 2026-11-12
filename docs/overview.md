<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="../brand/nautilus/lockup-dark.svg">
    <img src="../brand/nautilus/lockup.svg" alt="Nautilus" height="120">
  </picture>
</p>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="../brand/modules/charts/logo-dark.svg">
    <img src="../brand/modules/charts/logo.svg" alt="Nautilus charts" height="64">
  </picture>
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="../brand/modules/logbook/logo-dark.svg">
    <img src="../brand/modules/logbook/logo.svg" alt="Nautilus logbook" height="64">
  </picture>
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="../brand/modules/library/logo-dark.svg">
    <img src="../brand/modules/library/logo.svg" alt="Nautilus library" height="64">
  </picture>
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="../brand/logo-dark.svg">
    <img src="../brand/logo.svg" alt="Nautilus bridge" height="64">
  </picture>
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="../brand/modules/sonar/logo-dark.svg">
    <img src="../brand/modules/sonar/logo.svg" alt="Nautilus sonar" height="64">
  </picture>
</p>

Nautilus is a personal workspace for preparing, delegating, and remembering AI-assisted work. It helps the owner decide what to change in a repository, writes that down as approved documents, delegates the change to a coding agent, and keeps what was learned along the way.

It is built from scratch as a set of small, independent modules. Any coding agent can use it, for example Pi or Claude.

The name comes from Captain Nemo's submarine, which carried its own charts, logbook, and library. Each module is named after a part of the ship.

## Modules

| Module | Ship part | Responsible for | State |
| --- | --- | --- | --- |
| `nautilus-charts` | Charts | **System catalog.** Repositories, the systems they form, the external services they use, and their dependencies. Resolves local paths. | Version 1 on `main` |
| `nautilus-logbook` | Logbook | **Voyage record.** The specification, plan, and task list of every change, with their statuses and approvals. | Version 1 on `main` |
| `nautilus-library` | Library | **Knowledge catalog.** Short, approved entries: concepts, how-tos, spike results, reference facts, troubleshooting. | Version 1 on `main` |
| `nautilus-bridge` | Bridge | **Specification workflow.** Clarifies a change with the change owner, drafts the documents, delegates the approved change to an implementation agent, and shows recorded and unrecorded changes in a viewer. | Version 1 on `main`, including the workflow and engineering skills |
| `nautilus-sonar` | Sonar | **Research workspace.** Runs spikes and hands finished results to the Library. | README and CONTRIBUTING only, not committed |

Each module has its own README, `CONTRIBUTING.md`, `CONSTITUTION.md` with its mandatory rules, and, once designed, `docs/structure.md` with the full design.

## How the modules connect

```mermaid
flowchart LR
    Owner((Owner))
    Bridge[Bridge<br/>workflow]
    Logbook[Logbook<br/>specs, plans, tasks]
    Charts[Charts<br/>system catalog]
    Library[Library<br/>knowledge]
    Sonar[Sonar<br/>research]
    Agent[Implementation agent<br/>Herdr worktree]
    Temp[Unrecorded change<br/>temporary folder]

    Owner -->|requests and approves| Bridge
    Owner -->|refreshes merge requests| Bridge
    Bridge -.->|writes and reads documents| Logbook
    Bridge -.->|writes unrecorded documents| Temp
    Bridge -.->|finds and adds catalog entries| Charts
    Bridge -.->|looks up knowledge| Library
    Bridge -->|delegates approved changes| Agent
    Agent -.->|reads approved documents| Logbook
    Agent -.->|reads approved documents| Temp
    Agent -.->|pushes and opens a draft merge request| Host[Code host<br/>GitHub or GitLab]
    Bridge -.->|finds merge requests| Host
    Sonar -.->|stores spike results| Library
    Sonar -.->|looks up repositories| Charts
```

Solid lines are required. Dashed lines are optional: the module works without the other one, with less checking or context. A change is recorded in the Logbook, or, without it or on request, kept as an unrecorded change in the temporary folder `$TMPDIR/nautilus-bridge/<repository-id>/<slug>/` until the computer restarts.

### Dependencies

| Module | Needs | Uses when available |
| --- | --- | --- |
| Charts | nothing | – |
| Logbook | nothing | – |
| Library | nothing | – |
| Bridge | Herdr for delegation | Logbook for recorded changes, Charts for repository paths and registration, Library for knowledge |
| Sonar | not designed yet | Library, Charts |

Only workflow modules (Bridge, Sonar) call other modules. Record modules (Charts, Logbook, Library) keep only their own data and know no other module. See [ADR 0002](adr/0002-only-workflow-modules-call-other-modules.md).

The Logbook is only storage: it gives other modules its data through `list`, `show`, `next`, and `check`, and has no viewer. The one change viewer, `npm run bridge -- view`, lives in the Bridge and shows recorded and unrecorded changes. See [ADR 0004](adr/0004-the-change-viewer-lives-in-the-bridge.md). `NLO-0005` removes `logbook view`.

Independence is a design rule: a module must keep working when another one is missing, unless that would cost a lot. Without the Logbook, the Bridge works only with unrecorded changes, which cannot be resumed after a restart or moved into the Logbook later. See [ADR 0001](adr/0001-unrecorded-changes-in-tmpdir.md).

### Finding modules

Modules live side by side in the folder that `NAUTILUS_HOME` names:

```
$NAUTILUS_HOME/
├── nautilus-charts/
├── nautilus-logbook/
├── nautilus-library/
├── nautilus-bridge/
└── nautilus-sonar/
```

A workflow module looks for another module at `$NAUTILUS_HOME/nautilus-<name>`. An environment variable `NAUTILUS_<NAME>`, for example `NAUTILUS_CHARTS`, overrides one module's path, which is useful when testing against a worktree. A missing folder means the module is not available. Record modules call no other module, so they need neither setting.

### Calling modules

Workflow modules call other modules only through their npm scripts. `-s` keeps npm quiet, and `--json` gives machine-readable output:

```bash
npm --prefix "$NAUTILUS_HOME/nautilus-charts" run -s charts -- show pi-config --json
npm --prefix "$NAUTILUS_HOME/nautilus-logbook" run -s logbook -- list --status draft
npm --prefix "$NAUTILUS_HOME/nautilus-library" run -s library -- find beads --type how-to
```

A module's commands are the only way to reach its data. Input and output are text: arguments, standard input, and `--json`. No path into a module's store crosses between modules, so each module stays the only one that defines its format, and a module could later run in its own container. npm is today's transport; the contract does not depend on it. Paths to the change owner's repositories, such as those Charts resolves, are data and may cross. See [ADR 0006](adr/0006-modules-reach-each-other-only-through-their-commands.md) and each module's constitution.

The Bridge still reads and writes Logbook files directly in a few places. These are temporary exceptions, listed in rule III of the [Bridge constitution](../CONSTITUTION.md), until the Bridge switches to the Logbook's commands.

## The life of a change

A change passes through the Bridge's three stages. Each stage ends with the change owner's approval, or for delegation, with a running implementation agent.

```mermaid
flowchart TD
    Ask([Owner asks for a change]) --> Specify[Specify and plan<br/>bridge-specify]
    Specify --> SpecOk{Owner approves<br/>spec and plan?}
    SpecOk -->|no, revise| Specify
    SpecOk -->|yes| Tasks[Draft tasks<br/>bridge-tasks]
    Tasks --> TasksOk{Owner approves<br/>tasks?}
    TasksOk -->|no, revise| Tasks
    TasksOk -->|yes| Delegate{Owner asks<br/>to delegate?}
    Delegate -->|not yet| Waiting([Change stays approved])
    Delegate -->|yes| Run[bridge delegate<br/>Herdr worktree and agent]
    Run --> Implement[Agent implements tasks<br/>and commits on its branch]
    Implement -.->|spec or plan does not fit| Owner([Agent stops and asks the owner])
    Implement --> Which{Implementation<br/>agent?}
    Which -->|Claude| CodeReview[Agent reviews the branch<br/>and fixes small findings]
    CodeReview -->|no open findings| Open[Agent pushes and opens<br/>a draft merge request]
    CodeReview -.->|open findings| Decide[Owner decides on<br/>open findings]
    Decide -.-> Open
    Which -->|Pi| Open
    Open --> Report[Agent reports changed files, checks,<br/>review results, and the link]
    Report --> Review[Owner reviews the merge request<br/>and merges it on the host]
    Review --> Recorded{Recorded<br/>change?}
    Recorded -->|yes| Done([bridge merge-request<br/>marks it done])
    Recorded -->|no| Nothing([Nothing to mark done])
```

A recorded change commits each approval in the Logbook's `changes/` repository. An unrecorded change only sets the documents' frontmatter.

1. **Specify and plan.** The change owner asks the Bridge for a change to one target repository. The Bridge gets the repository ID and key from Charts. If Charts does not list the repository, the Bridge asks the owner to confirm the ID and key, then offers to register it. After the owner agrees, `bridge-specify` passes the confirmed ID, key when needed, and optional owner-provided local path to `bridge-charts`, which adds the entry through `charts add`. If the owner declines, the Bridge leaves Charts unchanged, continues with the confirmed ID and key, and says once that Charts does not list the repository or key. For an existing entry without a key, `bridge-specify` asks the owner to add one with the Charts module's own `charts` skill and stops until Charts lists it. For an entry without a usable local path, it asks the owner to add one with that skill and provide an absolute path for this change. When the owner later asks to delegate, they provide the path again with `--repo-path`; the Logbook does not store it. The Bridge does not change existing Charts entries, read Charts files, or call `bridge-charts` for them. Without Charts, the owner confirms the ID, local path, and key. The Bridge checks the key in the Logbook and continues without registration. The Logbook assigns a four-digit number for the repository; the change ID combines that number with the key, such as `NBR-0006`. The Bridge reads the repository's instructions, looks up related knowledge in the Library, and clarifies the change. It asks once for an optional ticket and adds it to `spec.md` only when the owner names one. It does not contact a ticket tracker. It drafts both documents in `nautilus-logbook/changes/<repository-id>/<change-id>-<slug>/`. `changes/` is a separate Git repository that the Logbook ignores. The owner approves both, and the approval is committed in the `changes/` repository.
2. **Tasks.** The Bridge drafts `tasks.md`. The change owner approves it, and the approval is committed.
3. **Delegate.** On the change owner's explicit request, `bridge delegate` checks that all three documents are approved and committed, creates a Herdr worktree of the target repository, and delegates the change to the implementation agent that Herdr starts there. For a recorded change, it first records the target repository's `origin` remote and the branch in `spec.md`. The implementation agent implements the tasks in order, commits on its branch, and never edits Logbook documents. Once its checks pass and no code review finding is open, it pushes the branch and opens a draft merge request.

The change is finished outside the Bridge. A Claude implementation agent runs a code review of its branch after the last task: `/code-review` for correctness and a sub-agent that checks the branch against `spec.md` and `plan.md`. It fixes clear, small findings itself and asks the change owner about the rest. Its report adds the review results. A Pi implementation agent has no code review yet: it reports what it changed and which checks passed, then warns that review is still manual, and the change owner reviews the branch. Both agents end by pushing the branch and opening a draft merge request, with `gh` on GitHub and `glab` on GitLab, and report its link. The change owner reviews and merges it on the host. After the merge, the change owner runs `bridge merge-request`, which finds the merge request by the recorded branch, records its status in the Logbook, and marks a recorded change `done`.

Knowledge found along the way is written to the Library as drafts, and the owner approves it before the session ends.

## Principles

- **The owner approves.** Agents draft and edit, but never set `approved` on their own. Every approval is committed with a fixed message, so it can be found in `git log`.
- **Git is the record.** Documents and entries are plain files in Git. History replaces fingerprints, copies, and run records.
- **Save tokens.** One small file per entry, a one-line summary for every Library entry, compact one-line script output, `--json` for scripts, and `show --section` to read only what is needed.
- **Fixed vocabularies.** IDs are lowercase kebab-case and equal to the file name. Tags and statuses come from fixed lists that the checks enforce.
- **Small fixes, explicit changes.** Typos, wording that keeps the meaning, formatting, and broken links can be fixed without a new approval. Any other change to an approved document or entry sets it back to `draft`.
- **Agent-neutral.** Skills live in `.agents/skills/` and work with any coding agent.
- **One stack.** All tooling is TypeScript on Node 20 or later, with `tsx`, `tsc --noEmit`, and `node:test`, and as few runtime dependencies as possible.

## Getting started

1. Install Node 20 or later.
2. Set the folder that holds the modules in your shell profile:

   ```bash
   export NAUTILUS_HOME="$HOME/path/to/nautilus"
   ```

3. Install each module's dependencies:

   ```bash
   for m in charts logbook library bridge; do npm --prefix "$NAUTILUS_HOME/nautilus-$m" install; done
   ```

4. In Charts, create `local/paths.toml` with the local paths of your repositories. Git ignores it.
5. Check each module:

   ```bash
   for m in charts logbook library bridge; do npm --prefix "$NAUTILUS_HOME/nautilus-$m" run -s check; done
   ```

6. Make the skills available to your agent. Pi reads `.agents/skills/`. For Claude, link each module's skills into `.claude/skills/`.
7. To delegate, install [Herdr](https://herdr.dev) and run your agent session inside it. See [Herdr setup](herdr-setup.md). The other stages work without Herdr.

Optional aliases for direct use:

```bash
alias charts='npm --prefix "$NAUTILUS_HOME/nautilus-charts" run -s charts --'
alias logbook='npm --prefix "$NAUTILUS_HOME/nautilus-logbook" run -s logbook --'
alias library='npm --prefix "$NAUTILUS_HOME/nautilus-library" run -s library --'
```

## Target workflow

This is where the workflow is going. It is decided but not designed in detail, and none of it is built yet. Everything runs on the change owner's machine, and the Bridge stays the workflow module that drives each change.

1. **Specify and plan.** As today. The specification also names the change's prerequisites: other changes, in any target repository, that must be done before this one may be delegated. A prerequisite is recorded only on the change it blocks.
2. **Tasks.** As today.
3. **Queue.** Any time after the task list is approved, the change owner may flag the change for the watcher, which makes it a queued change. The owner can remove the flag until the change is delegated. A change without the flag is delegated on the owner's request, as today. Unrecorded changes are never queued.
4. **Delegate.** The watcher, `bridge watch` in a Herdr pane, delegates a queued change once every prerequisite is `done` and, when it records a merge request, that merge request is merged. The watcher reads only the Logbook; keeping local checkouts up to date is the change owner's job. A change whose prerequisite is abandoned is shown as blocked in the viewer, and the owner revises or abandons it. The watcher takes the branch type from the specification, the base from Charts or `origin/HEAD`, and the agent from a configured default, and asks nothing.
5. **Implement.** The implementation agent works in a local Herdr worktree. It adapts the change to fit the target repository's constitution within the plan deviation limits and reports that as a plan deviation; when the change cannot fit, it stops and asks. Herdr notifies the change owner when an agent waits. When the gate passes, it pushes and opens a draft merge request (`NBR-0013`).
6. **Merge.** The change owner reviews the merge request, marks it ready, and merges it on the host.
7. **Done.** On each poll, the watcher refreshes the merge request status of delegated changes. A merged merge request with an approved plan and task list sets the change to `done`, which unblocks the changes that name it as a prerequisite.

The change owner keeps writing and approving every document and merging every change. Rule I stays.

Not in the target:

- Remote or cloud runners, and issues on the host. Moving implementation off the change owner's machine would need its own decision on how the agent gets the documents and where it asks the change owner.
- Handling review comments or failed CI on a merge request. The change owner handles them.
- A relation between changes other than prerequisite.

Follow-up changes:

- A Logbook change that adds the prerequisite and queue fields to `spec.md`, with their checks.
- A Bridge change that adds the watcher, including the automatic merge request refresh that `NBR-0013` leaves out.
- A constitution change that relaxes rules II, IV, and V. It is a major version that the owner must approve, and it ships with the watcher. `NBR-0013` already needs rule IV amended, because `bridge merge-request` sets `done`.

Still open: who approves documents if the change owner ever stops doing it, and who starts a change.

## Current limitations

- **Code review for Claude only.** A Claude implementation agent reviews its own branch before it reports. A Pi implementation agent only warns that review is still manual, so the change owner reviews its branch. A change becomes `done` only when the change owner runs `bridge merge-request` after the merge.
- **No progress tracking.** There are no run records and no Beads. The owner follows the agent in its Herdr pane, and the agent's commits show what is done.
- **Approval is a rule, not a lock.** Agents can technically edit frontmatter. The fixed approval commit message makes approvals auditable, not enforced.
- **Delegation needs Herdr.** Without Herdr, the Bridge cannot open a worktree or start an agent.
- **No shared command.** Each module has its own npm script; there is no `nautilus` command yet.
- **Not autonomous yet.** The Bridge delegates only when the change owner asks, stops on every conflict with a target repository's constitution, and never marks a change done, as rules II, IV, and V of the [Bridge constitution](../CONSTITUTION.md) require. See [Target workflow](#target-workflow).
- **Sonar is not designed.** Spike results are not yet moved to the Library automatically.
