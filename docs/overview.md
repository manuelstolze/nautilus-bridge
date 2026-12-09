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
    <source media="(prefers-color-scheme: dark)" srcset="../brand/modules/lookout/logo-dark.svg">
    <img src="../brand/modules/lookout/logo.svg" alt="Nautilus lookout" height="64">
  </picture>
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="../brand/logo-dark.svg">
    <img src="../brand/logo.svg" alt="Nautilus bridge" height="64">
  </picture>
</p>

Nautilus is a personal workspace for preparing, delegating, and remembering AI-assisted work. It helps the change owner decide what to change in a repository, writes that down as approved documents, delegates the change to a coding agent, and keeps what was learned along the way.

It is built from scratch as a set of small, independent modules. Any coding agent can use it, for example Pi or Claude.

The name comes from Captain Nemo's submarine, which carried its own charts, logbook, and library. Each module is named after a part of the ship.

## Modules

| Module | Ship part | Responsible for | State |
| --- | --- | --- | --- |
| `nautilus-charts` | Charts | **System catalog.** Repositories, the systems they form, the external services they use, and their dependencies. Resolves local paths. | Latest tagged release `v0.1.2` |
| `nautilus-logbook` | Logbook | **Voyage record.** The specification, plan, and task list of every change, with their statuses and approvals, kept in volumes such as `work` and `private`. | Latest tagged release `v0.1.2` |
| `nautilus-library` | Library | **Knowledge catalog.** Short entries on independent shelves: concepts, how-tos, spike results, reference facts, troubleshooting, contacts, meetings, and snippets. | Latest tagged release `v0.1.2` |
| `nautilus-bridge` | Bridge | **Specification workflow.** Clarifies a change with the change owner, drafts the documents, delegates the approved change to an implementation agent, and shows changes in a viewer. See [the Bridge structure](structure.md). | Version `0.2.5`; tag after merge |
| `nautilus-lookout` | Lookout | **Agent readiness.** Checks repositories listed by Charts and saves the latest readiness report. | Latest tagged release `v0.1.2` |

All modules restarted at 0.1.0 before the public release, which 1.0.0 will mark.

Each released module has its own Git repository, README, `CONTRIBUTING.md`, `CONSTITUTION.md` with its mandatory rules, and, once designed, `docs/structure.md` with the full design. The modules stay in separate repositories so that Nautilus meets the same multi-repository work it supports. See [ADR 0007](adr/0007-modules-stay-in-separate-repositories.md). With 1.0.0, Nautilus's public release, the modules move into one monorepo and call each other's public package API in process; see [ADR 0045](adr/0045-the-monorepo-move-waits-for-1-0-0.md), which partly supersedes [ADR 0023](adr/0023-the-module-boundary-serves-encapsulation-partial-installs-and-tokens.md).

## Planned module

Sonar is planned for research spikes and sending results to the Library. It has no published release. The released module map and dependency list below do not include it.

## How the modules connect

```mermaid
flowchart LR
    Owner((Change owner))
    Bridge[Bridge<br/>workflow]
    Logbook[Logbook<br/>specs, plans, tasks]
    Charts[Charts<br/>system catalog]
    Library[Library<br/>knowledge]
    Lookout[Lookout<br/>agent readiness]
    Repositories[(Target repositories)]
    Readers[Other modules and tools]
    Agent[Implementation agent<br/>Herdr TUI or herdr-core worktree]
    Temp[Unrecorded change<br/>temporary folder]

    Owner -->|requests and approves| Bridge
    Owner -->|runs bridge watch| Bridge
    Owner -->|runs lookout check / view| Lookout
    Bridge -.->|writes and reads documents| Logbook
    Bridge -.->|writes unrecorded documents| Temp
    Bridge -.->|finds and adds catalog entries| Charts
    Bridge -.->|looks up knowledge| Library
    Bridge -.->|reads readiness suggestions| Lookout
    Lookout -.->|opens specify sessions| Bridge
    Lookout -->|lists repositories| Charts
    Lookout -.->|reads, never writes| Repositories
    Readers -.->|lookout show --json| Lookout
    Bridge -->|delegates approved changes| Agent
    Agent -.->|reads approved documents| Logbook
    Agent -.->|reads approved documents| Temp
    Agent -.->|pushes and opens a draft merge request<br/>assigned to the change owner| Host[Code host<br/>GitHub or GitLab]
    Bridge -.->|finds merge requests,<br/>marks merged changes done| Host
```

Solid lines are required. Dashed lines are optional: a module works without the other one, with less checking or context. Lookout checks agent readiness and saves the report. It reads target repositories without changing them. Other modules and tools read the report with `lookout show --json`. The Bridge and the Lookout call each other: the Lookout view opens a specify session with `bridge specify`, and `bridge-specify` reads `lookout suggest`; see [ADR 0036](adr/0036-the-bridge-and-the-lookout-call-each-other-through-their-commands.md). Sonar is not shown because it has no published release. A change is recorded in the Logbook, or, without it or on request, kept as an [unrecorded change](structure.md#unrecorded-changes) in a temporary folder.

### Dependencies

| Module | Needs | Uses when available |
| --- | --- | --- |
| Charts | nothing | – |
| Logbook | nothing | – |
| Library | nothing | – |
| Bridge | Herdr TUI or herdr-core for delegation | Logbook for recorded changes, Charts for repository paths and registration, Library for knowledge, Lookout for readiness suggestions |
| Lookout | Charts and Git for repository checks | Bridge for specify sessions |

Only workflow modules (the Bridge, the Lookout, and Sonar, which is not yet released) call other modules. Record modules (Charts, Logbook, and Library) keep only their own data and know no other module. See [ADR 0002](adr/0002-only-workflow-modules-call-other-modules.md).

The Logbook is only storage: it gives other modules its data through `list`, `show`, `next`, and `check`, and has no viewer. The `bridge view` command lives in the Bridge and shows recorded and unrecorded changes. See [ADR 0004](adr/0004-the-change-viewer-lives-in-the-bridge.md).

Independence is a design rule: a module must keep working when another one is missing, unless that would cost a lot. Without the Logbook, the Bridge works only with [unrecorded changes](structure.md#unrecorded-changes). See [ADR 0001](adr/0001-unrecorded-changes-in-tmpdir.md).

### Finding modules

Workflow modules find module commands on `PATH`: `charts`, `logbook`, `library`, `bridge`, and `lookout`. The Bridge can use `NAUTILUS_LOGBOOK`, `NAUTILUS_CHARTS`, `NAUTILUS_LOOKOUT`, and `NAUTILUS_LIBRARY` to name checkouts instead. The Bridge runs those checkouts' `bin/logbook.js`, `bin/charts.js`, `bin/lookout.js`, or `bin/library.js` with Node. Lookout can use `NAUTILUS_CHARTS` to name a Charts checkout. A missing command or override file means the module is not available.

### Calling modules

Workflow modules call other modules through their commands. Use `--json` when a command supports it:

```bash
charts show pi-config --json
logbook list --status draft --json
library find beads --type how-to --json
lookout show --json
lookout suggest nautilus-charts --json
```

Every module command follows the same contract, which other modules and agents rely on ([ADR 0017](adr/0017-module-commands-are-versioned-commands-on-path.md)):

- **A versioned command on `PATH`.** The command is named after its module, such as `logbook`, and the module's version follows `major.minor.patch`: a removed or changed command, option, output field, or error code is a major increase, an added one a minor increase.
- **`<module> describe --json`** lists every command with its usage, arguments, options, output fields, and error codes; without `--json`, it prints the same as prose.
- **`<module> --version --json`** prints the module and its version, for example `{"module":"logbook","version":"1.2.0"}`.
- **`--json`** makes a command print JSON instead of text, on every command that supports it.
- **The error object.** A failed command with `--json` prints `{"error":{"code":"<code>","message":"<text>","details":{}}}`. Callers choose a branch by `error.code`, never by the message.
- **Exit codes.** 0 for success, 1 for usage errors, 2 for not found, 3 for refusals, and 4 for external failures.

The Bridge's one-shot commands keep each failed module call in the command log, a daily log in the state directory ([ADR 0038](adr/0038-one-shot-commands-record-failed-module-calls.md)).

A module's commands are the only way to reach its data. Input and output are text: arguments, standard input, and `--json`. No path into a module's store crosses between modules. The boundary has three reasons: each module alone defines and writes its format; a person can install some modules without the others, and the Bridge keeps working without the Logbook, Charts, the Library, and the Lookout; and the commands save tokens with `--json`, `--section`, compact output, and `describe --json`. See [ADR 0023](adr/0023-the-module-boundary-serves-encapsulation-partial-installs-and-tokens.md). npm installs module dependencies; it does not run module commands. Paths to the change owner's repositories, such as those Charts resolves, are data and may cross. See [ADR 0006](adr/0006-modules-reach-each-other-only-through-their-commands.md) and each module's constitution.

Before `watch`, `view`, `prepare`, `delegate`, `review`, `queue`, `unqueue`, and `specify` call a module, the Bridge reads its version with `--version --json`. Each consumer publishes its accepted Nautilus module version ranges in the `requires` object of `describe --json`. The Bridge builds its `requires` object from `MODULE_VERSION_RANGES`, which lists Logbook, Charts, Lookout, and Library. An old or unreadable Logbook version stops the command and says to run `brew upgrade nautilus-logbook`, or `git pull && npm ci` in the checkout that `NAUTILUS_LOGBOOK` names. An old or unreadable Charts version makes Charts unavailable for that command. `bridge-specify` reads the Lookout's version the same way before `lookout suggest`, only for a readiness request; an old or missing Lookout makes it unavailable for that request, and nothing else stops. No Bridge command runs `lookout`. The check guards against a stale module on one of the change owner's machines, and it goes away with the monorepo; see [ADR 0023](adr/0023-the-module-boundary-serves-encapsulation-partial-installs-and-tokens.md).

The Bridge reaches recorded Logbook data only through its commands. It uses `new`, `write`, and `approve` to specify and plan changes, `show --document` to read document text, `record` to store implementation details, and `done` to finish a merged change. See [the Bridge structure](structure.md#other-modules) for the stage details. The `bridge-charts-onboard` skill guides a new Charts entry and hands it off; `bridge-charts` updates repository entries and adds handed-off ones. Systems and externals go to Charts' own `charts` skill.

### Compatibility

Each consumer checks the version of each provider it calls before relying on it. One row per consumer and provider:

| Consumer | Provider | Supported range | Code constant |
| --- | --- | --- | --- |
| Bridge | Logbook | `^0.1` | `MODULE_VERSION_RANGES.logbook` in `nautilus-bridge/src/shared/versions.ts` |
| Bridge | Charts | `^0.1` | `MODULE_VERSION_RANGES.charts` in `nautilus-bridge/src/shared/versions.ts` |
| Bridge | Lookout | `^0.1` | `MODULE_VERSION_RANGES.lookout` in `nautilus-bridge/src/shared/versions.ts` |
| Bridge | Library | `^0.1` | `MODULE_VERSION_RANGES.library` in `nautilus-bridge/src/shared/versions.ts`; `bridge-specify` checks it |
| Bridge | Herdr TUI (`herdr`) | `^0.9.5` | `HERDR_VERSION_RANGE` in `nautilus-bridge/src/stations/helm/worktree.ts` |
| Bridge | herdr-core (`hc`) | `^0.1.22` | `HC_VERSION_RANGE` in `nautilus-bridge/src/stations/helm/hc-agent-pane.ts` |
| Lookout | Charts | `^0.1` | `MODULE_VERSION_RANGES.charts` in the Lookout |
| Lookout | Bridge | `^0.1 || ^0.2` | `MODULE_VERSION_RANGES.bridge` in the Lookout |

A `^` range accepts later minor and patch releases of the same major version; for a `0.x` version, it accepts only later patch releases of the same minor version, and `||` accepts either side. Change a range in its code constant and in this table in the same change.

## The life of a change

A change passes through the Bridge's three stages. Each stage ends with the change owner's approval, or for delegation, with a running implementation agent.

```mermaid
flowchart TD
    Ask([Change owner asks for a change]) --> Specify[Specify and plan<br/>bridge prepare, bridge-specify]
    Specify --> SpecOk{Change owner approves<br/>spec and plan?}
    SpecOk -->|no, revise| Specify
    SpecOk -->|yes| Tasks[Draft tasks<br/>bridge-tasks in a subagent or inline]
    Tasks --> TasksOk{Change owner approves<br/>tasks?}
    TasksOk -->|no, revise| Tasks
    TasksOk -->|yes| Queue[Queue proposal<br/>one confirmation line]
    Queue -->|change| Queue
    Queue -->|yes| Queued[bridge queue<br/>waiting for watcher]
    Queue -->|no / no answer| Waiting([Approved, not queued])
    Waiting -->|change owner later asks by hand| Run[bridge delegate<br/>worktree and agent in Herdr]
    Queued -->|watcher delegates when ready| Implement[Agent implements tasks<br/>and commits on its branch]
    Run --> Implement
    Implement -.->|spec or plan does not fit| Owner([Agent stops and asks the change owner])
    Implement -->|checks pass| Open[Agent pushes and opens a draft<br/>merge request assigned to the change owner]
    Open --> Report[Agent reports changed files, checks,<br/>the review warning, and the link]
    Open -.->|nautilus-review label| Reviewed[Watcher starts an advisory review<br/>of each new head commit]
    Reviewed -.-> Review
    Report --> Review[Change owner reviews the merge request<br/>and merges it on the host]
    Review --> Recorded{Recorded<br/>change?}
    Recorded -->|yes| Done([bridge watch marks it done<br/>and cleans up its worktree])
    Recorded -->|no| Nothing([Nothing to mark done])
```

[Approval](structure.md#approval) describes how each approval is recorded.

1. **Specify and plan.** The change owner asks the Bridge for a change to one target repository. The Bridge resolves the repository with `bridge prepare`, reads its instructions, looks up related knowledge in the Library, and clarifies the change with grilling and domain modeling while a subagent explores the code when the harness offers one. It drafts the specification and plan in the Logbook, under a change ID such as `NBR-0006` that combines the repository key with a number the Logbook assigns. The change owner approves both. If the Library is available in a supported version and the change owner says yes to drafts on a shelf, the skill drafts every candidate that passes its filters on that shelf. The shelf choice is part of the one offer question; it does not ask which candidates to keep. It then continues to tasks in the same session; see [Specify and plan](structure.md#specify-and-plan).
2. **Tasks.** `bridge-specify` starts `bridge-tasks` after specification and plan approval, in a fresh-context subagent when the harness offers one. Each task names its files. The task list needs its own approval in the main session. The change owner can also start `bridge-tasks` alone; see [Tasks](structure.md#tasks).
3. **Queue.** After task approval, `bridge-tasks` proposes queuing the change in one confirmation line. The change owner can ask for `bridge-delegate` later as a fallback; see [Queue](../guide/delegate.md#queue).
4. **Delegate.** The watcher delegates a queued change when it is ready. As a fallback, the change owner can directly ask for `bridge-delegate`, which creates a worktree of the target repository inside Herdr TUI or herdr-core and starts the implementation agent there. The agent reads the specification and plan once, then per task only what the task's `Covers:`, `Plan:`, and `Files:` lines name, implements the tasks in order, and commits on its branch, without editing the change documents. See [Delegate](../guide/delegate.md#delegate).

The change is finished outside the Bridge. Once its checks pass, the implementation agent pushes its branch and opens a draft merge request, and its report warns that code review runs only on request and names the `bridge review` command ([ADR 0022](adr/0022-review-is-a-separate-step.md)). The change owner can run an advisory [review](../guide/review.md) of the branch with `bridge review` ([ADR 0027](adr/0027-the-bridge-opens-one-review-agent-per-axis.md)). When the merge request has the label `nautilus-review`, which the agent adds for a change delegated with `--review`, the watcher on the machine that holds the change starts that review for each new head commit; see [Reviews](../guide/watch.md#reviews). A resumed agent can get the latest review report with `bridge delegate --resume --with-review`. The change owner then reviews and merges the merge request on the host. For a recorded change, `bridge watch` then marks it `done` and removes its worktree on the machine that holds it; see [Watch](../guide/watch.md#watch). When no watcher runs, `bridge watch --once` does the marking at once; see [Once](../guide/watch.md#once).

At the end of specifying, the Bridge offers to hand knowledge found along the way to the Library as drafts, which wait in the Library's review queue.

## Principles

- **The change owner approves.** Only the change owner approves documents, and each approval is committed with a fixed message, as [session rule I](../RULES.md#i-only-the-change-owner-approves) sets out.
- **Git is the record.** Documents and entries are plain files in Git. History replaces fingerprints, copies, and run records.
- **Save tokens.** One small file per entry, a one-line summary for every Library entry, compact one-line script output, `--json` for scripts, and `show --section` to read only what is needed.
- **Fixed vocabularies.** IDs are lowercase kebab-case and equal to the file name. Tags and statuses come from fixed lists that the checks enforce.
- **Small fixes, explicit changes.** Typos, wording that keeps the meaning, formatting, and broken links can be fixed without a new approval. Any other change to an approved document or entry sets it back to `draft`.
- **Agent-neutral.** Skills live in `.agents/skills/` and work with any coding agent.
- **One stack.** All tooling is TypeScript that Node 26 or later runs directly, checked with `tsc --noEmit` and `erasableSyntaxOnly`, and tested with `node:test`, with as few runtime dependencies as possible. See [Toolchain](#toolchain) for the shared versions.

## Toolchain

| Tool | Version |
| --- | --- |
| Node | `>=26` |
| `typescript` | `^7.0.2` |
| `@types/node` | `^26.6.6` |

Every Nautilus module with a `package.json` declares these versions. A toolchain change may start in any module, and the same change follows in every other module, as [ADR 0007](adr/0007-modules-stay-in-separate-repositories.md) requires.

## Getting started

This walkthrough sets up the whole stack on one machine, from installing to a smoke test. Each module's README holds only its own setup.

1. Install [Homebrew](https://brew.sh). It installs the Node that the module commands run on.
2. Add the Nautilus tap and run `brew trust` for it, as [the tap repository](https://github.com/manuelstolze/homebrew-nautilus) describes.
3. Install the five released modules. Sonar is not released yet.

   ```bash
   brew install manuelstolze/nautilus/nautilus-bridge nautilus-charts nautilus-logbook nautilus-library nautilus-lookout
   ```

4. If you linked checkouts' commands before, remove the old links, such as `~/.local/bin/bridge`, before or after step 3, so that they do not hide the installed commands.
5. Open a new shell. To work on a module itself, use a checkout; see [Development setup](../README.md#development-setup) for the Bridge's.
6. Install at least one harness and log it in: Pi (`pi`) or Claude Code (`claude`). The [harness check](../guide/herdr-setup.md#the-harness-check) needs `claude auth status` to report `loggedIn: true`, or `pi --list-models` to list a model. For Pi models other than its default, list their IDs in `${XDG_CONFIG_HOME:-~/.config}/nautilus-bridge/harness-models.json`, for example `{"pi":["openai/gpt-5"]}`; `bridge describe --json` then shows them under `harness_models`. For Claude, run `bridge settings --trust-repository on`, or `bridge trust <local path>` once per repository, so that Claude does not stop new worktrees at its trust question; see [Claude and repository trust](../guide/herdr-setup.md#claude-and-repository-trust).
7. Log in to the code host of your target repositories: `gh auth login` for GitHub, `glab auth login` for GitLab. The implementation agent opens merge requests with them, and the watcher finds them.
8. Set your Git identity before you create records. Every Logbook, Charts, and Library record write commits, so Git needs your name and email:

   ```bash
   git config --global user.name "<name>"
   git config --global user.email "<email>"
   ```

9. Set up the record modules in this order. Each `<path>` is your choice and lies outside any module checkout, for example `~/nautilus-data/logbook/team` (example only).

   1. A Logbook volume, for example `private`. There is no default volume.

      Create a new volume, or clone one you already keep in Git:

      ```bash
      logbook init <volume> <path> --remote <url>
      logbook clone <volume> <path> --remote <url>
      ```

   2. A Charts catalog. Create a new one, or clone one you already keep in Git:

      ```bash
      charts catalog create <catalog> --path <path> --remote <url>
      charts catalog clone <catalog> --path <path> --remote <url>
      ```

      Add your first repository with its required name and description, its Git remote, and its default branch:

      ```bash
      charts add repository <repository-id> --catalog <catalog> --data '{"name":"<name>","description":"<purpose>","remote":"<url>","default-branch":"main"}' --local-path <path>
      ```

      The Lookout needs the default branch to check the repository. The `bridge-charts-onboard` skill guides any other fields for a new entry.
   3. A Library shelf. Create a new one, or clone one you already keep in Git. Every new entry names its shelf; `library shelf list` shows the shelves:

      ```bash
      library shelf create <shelf> --path <path> --remote <url>
      library shelf clone <shelf> --path <path> --remote <url>
      ```

10. Set up your deck, the folder where Nautilus agent sessions start, and start every agent session on the deck:

   ```bash
   bridge deck init
   cd ~/nautilus
   ```

   The deck links the Bridge's skills into `.agents/skills/`, which Pi reads, and `.claude/skills/`, which Claude reads; see [The deck](structure.md#the-deck). To use another module's skill on the deck, link it into both folders as that module's README describes.
11. To delegate, install [Herdr](https://herdr.dev), Herdr TUI or herdr-core, and run your agent session on the deck inside it. See [Herdr setup](../guide/herdr-setup.md). The other stages work without Herdr.
12. On a second machine, use `logbook clone <volume> <path> --remote <url>`, `charts catalog clone <catalog> --path <path> --remote <url>`, and `library shelf clone <shelf> --path <path> --remote <url>` with the same remotes instead of creating new ones. Set `NAUTILUS_MACHINE` in your shell profile when the lowercased host name is not the machine name you want in claims; see [operations](../guide/operations.md#environment-variables).
13. Check each module, then run the smoke test with a repository from your catalog:

    ```bash
    for m in charts logbook library bridge lookout; do $m --version; done
    bridge prepare <repository-id> --json
    lookout check
    ```

    `bridge prepare` reports the repository's ID, key, local path, and volume with no `needs_owner` item once the Logbook has a key record for it; otherwise it reports `key-missing` until `bridge-specify` records one. `lookout check` saves a readiness report for every repository in Charts. If it reports a repository as `not checked`, the cause is no default branch in Charts. Set `default-branch` on the repository entry with `bridge-charts` or `charts set <repository-id> --catalog <catalog> --data '{"default-branch":"main"}'`, then run `lookout check` again.

## Workflow

Everything runs on the change owner's machines, one watcher on each, and the Bridge drives each change through the stages of [the life of a change](#the-life-of-a-change). The watcher is the normal way to delegate; delegating by hand with `bridge delegate` stays as a fallback. The details live with each command: [Queue and delegate](../guide/delegate.md), [The watcher](../guide/watch.md), and [The viewer](../guide/view.md).

- **Prerequisites.** The specification names the change's prerequisites: other changes, in any target repository, that must be done before this one may be delegated. A prerequisite is recorded only on the change it blocks. The Bridge shows a change as blocked while any prerequisite is not `done`, and the change owner revises or abandons a change whose prerequisite is abandoned.
- **Queue and claim.** The watcher delegates a queued change once it is ready, after claiming it for its machine through the Logbook ([ADR 0009](adr/0009-a-pushed-logbook-commit-claims-a-change.md)); see [Delegation](../guide/watch.md#delegation).
- **Implement.** The implementation agent works in a local worktree, in a Herdr pane or an hc terminal. It adapts the change to the target repository's constitution within the plan deviation limits, or stops and asks, and opens a draft merge request with the label `nautilus`, assigned to the change owner. For a recorded change, the body ends with a `## Nautilus` section that links the approved documents at the volume commit of the claim ([ADR 0018](adr/0018-merge-requests-link-the-approved-documents.md)); see [Document links](../guide/delegate.md#document-links). See [Delegation prompt](../guide/delegate.md#delegation-prompt) and [Ticket scope](../guide/delegate.md#ticket-scope).
- **Review.** A merge request with the label `nautilus-review` gets an advisory review of each new head commit from the watcher that holds the change, and the watcher log says when each review starts and how it ends; see [Reviews](../guide/watch.md#reviews) and [The review label](../guide/review.md#the-review-label).
- **Merge and done.** The change owner merges the merge request on the host, and the watcher then marks the change `done` and cleans up its worktree ([ADR 0010](adr/0010-the-watcher-tracks-merge-requests-and-marks-changes-done.md)); see [Watch](../guide/watch.md#watch).

The watcher lives in its own station, the Conn, which orders the helm and listens to the radio ([ADR 0020](adr/0020-the-conn-owns-the-watcher.md)).

The change owner keeps writing and approving every document and merging every change. Session rule I stays. Every other part of this workflow that has been decided is built.

Not in the target:

- Remote or cloud runners, and issues on the host. Moving implementation off the change owner's machines would need its own decision on how the agent gets the documents and where it asks the change owner.
- Claims that expire, or another machine taking over a claimed change.
- Handling review comments or failed CI on a merge request. The change owner handles them.
- A relation between changes other than prerequisite.

Still open: who approves documents if the change owner ever stops doing it, who starts a change, and whether a review starts without the change owner's request, which today is `bridge review` or the `nautilus-review` label. The review separate from the implementation agent is [`bridge review`](../guide/review.md) ([ADR 0027](adr/0027-the-bridge-opens-one-review-agent-per-axis.md)).

## Current limitations

- **The review is advisory and needs the change owner's request.** No implementation agent reviews its branch ([ADR 0022](adr/0022-review-is-a-separate-step.md)). The change owner can start a [review](../guide/review.md) with `bridge review`, or let the watcher start one for each new head commit with the `nautilus-review` label, but still checks every merge request against its specification, and review reports are lost at restart ([ADR 0027](adr/0027-the-bridge-opens-one-review-agent-per-axis.md)); see [Not in version 1](structure.md#not-in-version-1) and [Open points](structure.md#open-points).
- **No progress tracking.** There are no run records and no Beads, so the change owner follows the agent in its Herdr pane or hc terminal; see [Not in version 1](structure.md#not-in-version-1).
- **Approval is a rule, not a lock.** Agents can technically edit frontmatter. The fixed approval commit message makes approvals auditable, not enforced.
- **Delegation needs Herdr.** Without Herdr TUI or herdr-core, the Bridge cannot open a worktree or start an agent. A change stays on the backend that started it.
- **No shared `nautilus` command.** Each module owns its command; see [Not in version 1](structure.md#not-in-version-1).
- **The change owner still starts each change.** The watcher delegates only changes the change owner has queued, and the change owner still approves every document and merges every change, as session rules I and II in [RULES.md](../RULES.md) require. See [Workflow](#workflow).
- **Machines share no checkouts.** The watcher delegates from each machine's local checkout as it is, and claims never expire; see [Watch](../guide/watch.md#watch).
- **The watcher stops on errors that need the change owner.** It retries temporary failures, such as a host outage or a failed Logbook push, with backoff from the poll interval up to 15 minutes, and isolates them per change and per host ([ADR 0021](adr/0021-the-watcher-retries-temporary-errors.md)). A lost login, a usage error, or an unsupported module version still stops `bridge watch`, and nothing is refreshed until the change owner starts it again. A delegation that fails after its claim waits for the change owner. See [Errors](../guide/watch.md#errors).
