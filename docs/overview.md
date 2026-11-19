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
| `nautilus-logbook` | Logbook | **Voyage record.** The specification, plan, and task list of every change, with their statuses and approvals, kept in volumes such as `work` and `private`. | Version 1 on `main` |
| `nautilus-library` | Library | **Knowledge catalog.** Short entries on independent shelves: concepts, how-tos, spike results, reference facts, troubleshooting, contacts, meetings, and snippets. | Version 1 on `main` |
| `nautilus-bridge` | Bridge | **Specification workflow.** Clarifies a change with the change owner, drafts the documents, delegates the approved change to an implementation agent, and shows recorded and unrecorded changes in a viewer. See [the Bridge structure](structure.md). | Version 1 on `main`, including the workflow and engineering skills |
| `nautilus-sonar` | Sonar | **Research workspace.** Runs spikes and hands finished results to the Library. | README and CONTRIBUTING only, not committed |

Each module has its own Git repository, README, `CONTRIBUTING.md`, `CONSTITUTION.md` with its mandatory rules, and, once designed, `docs/structure.md` with the full design. The modules stay in separate repositories so that Nautilus meets the same multi-repository work it supports. See [ADR 0007](adr/0007-modules-stay-in-separate-repositories.md).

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
    Owner -->|runs bridge watch| Bridge
    Bridge -.->|writes and reads documents| Logbook
    Bridge -.->|writes unrecorded documents| Temp
    Bridge -.->|finds and adds catalog entries| Charts
    Bridge -.->|looks up knowledge| Library
    Bridge -->|delegates approved changes| Agent
    Agent -.->|reads approved documents| Logbook
    Agent -.->|reads approved documents| Temp
    Agent -.->|pushes and opens a draft merge request| Host[Code host<br/>GitHub or GitLab]
    Bridge -.->|finds merge requests,<br/>marks merged changes done| Host
    Sonar -.->|stores spike results| Library
    Sonar -.->|looks up repositories| Charts
```

Solid lines are required. Dashed lines are optional: the module works without the other one, with less checking or context. A change is recorded in the Logbook, or, without it or on request, kept as an [unrecorded change](structure.md#unrecorded-changes) in a temporary folder.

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

Independence is a design rule: a module must keep working when another one is missing, unless that would cost a lot. Without the Logbook, the Bridge works only with [unrecorded changes](structure.md#unrecorded-changes). See [ADR 0001](adr/0001-unrecorded-changes-in-tmpdir.md).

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

The Bridge reaches recorded Logbook data only through its commands. It uses `new`, `write`, and `approve` to specify and plan changes, `show --document` to read document text, `record` to store implementation details, and `done` to finish a merged change. See [the Bridge structure](structure.md#other-modules) for the stage details. The `bridge-charts` skill adds repository entries only; use Charts' own `charts` skill for systems and external services.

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
    TasksOk -->|yes| Queue[Queue proposal<br/>one confirmation line]
    Queue -->|change| Queue
    Queue -->|yes| Queued[bridge queue<br/>waiting for watcher]
    Queue -->|no / no answer| Waiting([Approved, not queued])
    Waiting -->|owner later asks by hand| Run[bridge delegate<br/>Herdr worktree and agent]
    Queued -->|watcher delegates when ready| Implement[Agent implements tasks<br/>and commits on its branch]
    Run --> Implement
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
    Recorded -->|yes| Done([bridge watch marks it done<br/>and cleans up its worktree])
    Recorded -->|no| Nothing([Nothing to mark done])
```

[Approval](structure.md#approval) describes how each approval is recorded.

1. **Specify and plan.** The change owner asks the Bridge for a change to one target repository. The Bridge finds the repository in Charts, reads its instructions, looks up related knowledge in the Library, and clarifies the change. It drafts the specification and plan in the Logbook, under a change ID such as `NBR-0006` that combines the repository key with a number the Logbook assigns. The owner approves both. If the Library is available and the owner says yes to drafts, the skill drafts every candidate that passes its filters on the default shelf. It does not ask which candidates to keep or which shelf to use. It then continues to tasks in the same session; see [Specify and plan](structure.md#specify-and-plan).
2. **Tasks.** `bridge-specify` starts `bridge-tasks` after specification and plan approval. The task list needs its own approval. The owner can also start `bridge-tasks` alone; see [Tasks](structure.md#tasks).
3. **Queue.** After task approval, `bridge-tasks` proposes queuing in one confirmation line with the change ID, branch, and harness type. Only `yes` queues the change. `change` lets the owner edit the branch or harness and asks again. `no` or no answer queues nothing. The owner can ask for `bridge-delegate` later as a fallback; see [Queue](structure.md#queue).
4. **Delegate.** The watcher delegates a queued change when it is ready. As a fallback, the owner can directly ask for `bridge-delegate`, which creates a Herdr worktree of the target repository and starts the implementation agent there. The agent implements the tasks in order and commits on its branch, without editing the change documents. See [Delegate](structure.md#delegate).

The change is finished outside the Bridge. A Claude implementation agent reviews its own branch before it reports, and a Pi implementation agent warns that review is still manual; then the agent can push its branch and open a draft merge request. The change owner reviews and merges it on the host. For a recorded change, `bridge watch` then marks it `done` and removes its worktree on the machine that holds it; see [Watch](structure.md#watch). When no watcher runs, `bridge watch --once` does the marking at once; see [Once](structure.md#once).

At the end of specifying, the Bridge offers to hand knowledge found along the way to the Library as drafts, which wait in the Library's review queue.

## Principles

- **The owner approves.** Only the change owner approves documents, and each approval is committed with a fixed message, as [rule I of the Bridge constitution](../CONSTITUTION.md#i-only-the-change-owner-approves) sets out.
- **Git is the record.** Documents and entries are plain files in Git. History replaces fingerprints, copies, and run records.
- **Save tokens.** One small file per entry, a one-line summary for every Library entry, compact one-line script output, `--json` for scripts, and `show --section` to read only what is needed.
- **Fixed vocabularies.** IDs are lowercase kebab-case and equal to the file name. Tags and statuses come from fixed lists that the checks enforce.
- **Small fixes, explicit changes.** Typos, wording that keeps the meaning, formatting, and broken links can be fixed without a new approval. Any other change to an approved document or entry sets it back to `draft`.
- **Agent-neutral.** Skills live in `.agents/skills/` and work with any coding agent.
- **One stack.** All tooling is TypeScript on Node 26 or later, with `tsx`, `tsc --noEmit`, and `node:test`, and as few runtime dependencies as possible. See [Toolchain](#toolchain) for the shared versions.

## Toolchain

| Tool | Version |
| --- | --- |
| Node | `>=26` |
| `typescript` | `^7.0.2` |
| `@types/node` | `^26.6.6` |
| `tsx` | `^4.23.15` |

Every Nautilus module with a `package.json` declares these versions. Change the toolchain in the Bridge first, then make one change in every other module, as [ADR 0007](adr/0007-modules-stay-in-separate-repositories.md) requires.

## Getting started

1. Install Node 26 or later. See [Toolchain](#toolchain) for the shared versions.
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

6. Make the skills available to your agent. Pi reads `.agents/skills/`. For Claude, link each module's skills into `.claude/skills/`, as the Bridge's [Setup](../README.md#setup) shows.
7. To delegate, install [Herdr](https://herdr.dev) and run your agent session inside it. See [Herdr setup](herdr-setup.md). The other stages work without Herdr.

Optional aliases for direct use:

```bash
alias charts='npm --prefix "$NAUTILUS_HOME/nautilus-charts" run -s charts --'
alias logbook='npm --prefix "$NAUTILUS_HOME/nautilus-logbook" run -s logbook --'
alias library='npm --prefix "$NAUTILUS_HOME/nautilus-library" run -s library --'
```

## Target workflow

This is where the workflow is going. It is decided but not designed in detail. The prerequisite gate, the watcher's merge request tracking (`NBR-0024`), and queued delegation with the claim (`NBR-0025`) are built. Everything runs on the change owner's machines, one watcher on each, and the Bridge stays the workflow module that drives each change. The watcher is the normal way to delegate; delegating by hand with `bridge delegate` stays only as a fallback.

1. **Specify and plan.** As today. The specification also names the change's prerequisites: other changes, in any target repository, that must be done before this one may be delegated. A prerequisite is recorded only on the change it blocks.
2. **Tasks.** After the owner approves the specification and plan, `bridge-specify` continues with `bridge-tasks` in the same session. The task list needs its own approval. The owner can also start `bridge-tasks` alone.
3. **Queue.** After task approval, `bridge-tasks` proposes queuing by default in one confirmation line. Only `yes` runs `bridge queue`; `change` lets the owner edit the branch or harness and asks again; `no` or no answer queues nothing. The owner can ask for `bridge-delegate` directly as a fallback. Unrecorded changes are never queued.
4. **Delegate.** The watcher, `bridge watch` in a Herdr pane, delegates a queued change once every prerequisite is `done` and, when it records a merge request, that merge request is merged. The watcher reads only the Logbook to choose changes. Before each delegation, the helm fetches `origin/<base>` when that remote branch exists. After cleanup, the watcher fetches the merge request's target branch and removes its remote-tracking ref when the host no longer has it. Keeping the local base branch up to date stays the change owner's job. The Bridge shows a change as blocked while any prerequisite is not `done`. The owner revises or abandons a change whose prerequisite is abandoned. The watcher takes the branch and the harness type that the change owner recorded when queuing the change, and the base from Charts or `origin/HEAD`, and asks nothing. Before it starts an agent, it claims the change: it records the machine's name with the branch through the Logbook and pushes the change's volume. It starts the agent only after the push succeeds; when another machine's claim wins or the remote cannot be reached, it starts nothing and logs why ([ADR 0009](adr/0009-a-pushed-logbook-commit-claims-a-change.md)). Only the change owner releases a claim, and the watcher logs claims that stay without a merge request for long.
5. **Implement.** The implementation agent works in a local Herdr worktree. It adapts the change to fit the target repository's constitution within the plan deviation limits and reports that as a plan deviation; when the change cannot fit, it stops and asks. Herdr notifies the change owner when an agent waits. When the gate passes, it pushes and opens a draft merge request (`NBR-0013`) with the label `nautilus`, which it creates in the repository when it is missing. Its code review is decided separately.
6. **Merge.** The change owner reviews the merge request, marks it ready, and merges it on the host.
7. **Done.** On each poll, the watcher refreshes the merge request status of claimed changes, found by their recorded branch. A merged merge request with an approved plan and task list sets the change to `done`, which unblocks the changes that name it as a prerequisite. The change owner runs no command for it; `bridge watch --once` runs one poll when no watcher runs ([ADR 0010](adr/0010-the-watcher-tracks-merge-requests-and-marks-changes-done.md), `NBR-0042`). `NBR-0024` built this part: until claims exist, every watcher refreshes every approved change with a branch, and the machine that holds a done change's worktree cleans it up. The machine that claimed the change then removes its worktree, its Herdr workspace, and its local branch; when the worktree has uncommitted or unpushed work, it keeps all three and logs why. A closed merge request is only recorded and logged; the worktree stays and the change owner decides.
8. **Log.** The watcher writes one line per event, such as a claim, a delegation, a status change, or a cleanup, to its pane and to a log file on its machine.

The change owner keeps writing and approving every document and merging every change. Rule I stays.

Not in the target:

- Remote or cloud runners, and issues on the host. Moving implementation off the change owner's machines would need its own decision on how the agent gets the documents and where it asks the change owner.
- Claims that expire, or another machine taking over a claimed change.
- Code review of the merge request, which is decided separately.
- Handling review comments or failed CI on a merge request. The change owner handles them.
- A relation between changes other than prerequisite.

Follow-up changes:

- A Logbook change that adds the prerequisite and queue fields to `spec.md`, with their checks (`NLO-0011`).
- A Bridge change that blocks delegation on unfinished prerequisites and shows blocked changes (`NBR-0023`). It shipped with a minor amendment of rule II: "…and every prerequisite is done". The watcher reuses the same check.
- A Logbook change that adds the claim fields to `spec.md`, with their checks, and a way for the change owner to release a claim.
- A first Bridge change, `NBR-0024`, that adds `bridge watch` for merge requests: the automatic refresh that `NBR-0013` leaves out, `done` on merge, worktree cleanup, the `nautilus` label in the delegation prompt, and the log. It cleans up only worktrees on its own machine, so it needs no claim. It ships with an amendment of rule IV, because `done` no longer waits for the change owner to run a command.
- A second Bridge change, `NBR-0025`, that adds queued delegation and the claim to the watcher, and moves `bridge delegate` to the same claim. It adds `bridge queue` and `bridge unqueue`, stores the harness type in the Logbook, and limits the changes each machine holds with `bridge watch --max-agents`. It needs the Logbook claim change and ships with the amendment of rules II and V, a major version.

Still open: who approves documents if the change owner ever stops doing it, and who starts a change.

## Current limitations

- **Code review for Claude only.** A Pi implementation agent has no code review yet, so the change owner reviews its branch; see [Not in version 1](structure.md#not-in-version-1) and [Open points](structure.md#open-points).
- **No progress tracking.** There are no run records and no Beads, so the owner follows the agent in its Herdr pane; see [Not in version 1](structure.md#not-in-version-1).
- **Approval is a rule, not a lock.** Agents can technically edit frontmatter. The fixed approval commit message makes approvals auditable, not enforced.
- **Delegation needs Herdr.** Without Herdr, the Bridge cannot open a worktree or start an agent.
- **No shared command.** Each module has its own npm script and there is no `nautilus` command yet; see [Not in version 1](structure.md#not-in-version-1).
- **The change owner still starts each change.** The watcher delegates only changes the change owner has queued, and the change owner still approves every document and merges every change, as rules I and II of the [Bridge constitution](../CONSTITUTION.md) require. See [Target workflow](#target-workflow).
- **Machines share no checkouts.** The watcher delegates from each machine's local checkout as it is, and claims never expire; see [Watch](structure.md#watch).
- **The watcher stops on errors.** A host outage, a lost login, or any failing command stops `bridge watch`, and nothing is refreshed until the change owner starts it again; see [Watch](structure.md#watch).
- **Sonar is not designed.** Spike results are not yet moved to the Library automatically.
