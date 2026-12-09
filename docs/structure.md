# Bridge structure

The Bridge is where work is ordered. It guides a change from the first idea to a delegated implementation: it drafts the specification and plan with the change owner, drafts the task list, and delegates the approved change to one agent in a separate worktree. Any coding agent can run the Bridge, for example Pi or Claude.

The Bridge owns the process. After the change owner approves the specification and plan, `bridge-specify` continues into `bridge-tasks` in the same session, through a fresh-context subagent when the harness offers one ([ADR 0028](adr/0028-specifying-keeps-its-main-context-small.md)). The task list needs its own approval, and `bridge-tasks` can start alone. The documents and their format belong to `nautilus-logbook`. An [unrecorded change](#unrecorded-changes) is the exception: its documents stay in a temporary folder.

## Stages

| Stage | Skill | Result |
| --- | --- | --- |
| Specify and plan | `bridge-specify` | Approved `spec.md` and `plan.md` in the Logbook; then starts `bridge-tasks`, in a subagent when the harness offers one. |
| Tasks | `bridge-tasks` | Approved `tasks.md` in the Logbook, each task with its `Files:`; then one queue confirmation line. |
| Delegate | `bridge-delegate` | One agent implementing the change in a worktree of the target repository, inside Herdr TUI or herdr-core. |

The implementation agent can open a draft **Merge request** once its checks pass, as the [delegation prompt](../guide/delegate.md#delegation-prompt) sets out; code review is not part of it ([ADR 0022](adr/0022-review-is-a-separate-step.md)). On the change owner's request, [`bridge review`](../guide/review.md) runs an advisory review of the branch with one review agent per review axis ([ADR 0027](adr/0027-the-bridge-opens-one-review-agent-per-axis.md)); the [watcher](../guide/watch.md#reviews) starts the same review for each new head commit of a merge request with the [review label](../guide/review.md#the-review-label). After the merge, [`bridge watch`](../guide/watch.md#watch) marks a recorded change done and cleans up its worktree. When no watcher runs, [`bridge watch --once`](../guide/watch.md#once) runs one poll of it.

## Layout

```
nautilus-bridge/
├── .agents/skills/
│   ├── bridge-charts/SKILL.md
│   ├── bridge-charts-onboard/SKILL.md
│   ├── bridge-delegate/SKILL.md
│   ├── bridge-specify/
│   │   ├── SKILL.md
│   │   ├── after-approval.md
│   │   ├── library-offer.md
│   │   └── rare-paths.md
│   ├── bridge-tasks/
│   │   ├── SKILL.md
│   │   └── rare-paths.md
│   └── engineering/             # shared engineering skills, see CONTRIBUTING.md
│       ├── domain-modeling/     # with ADR-FORMAT.md and GLOSSARY-FORMAT.md
│       ├── grill-me/
│       ├── grill-with-docs/
│       ├── grilling/
│       ├── newspaper-code-structure/
│       ├── testing-boundaries/  # fakes, injected ports, and boundary files
│       └── update-constitution/
├── .claude/skills/              # tracked relative symlinks to .agents/skills/ for Claude Code
├── .github/workflows/
│   ├── check.yml                # npm run check on merge requests
│   └── tag-version.yml          # checks main, then tags v<version>
├── bin/
│   └── bridge.js                # PATH command and Node version check
├── brand/                       # logos and icons, with module logos in brand/modules/
├── docs/
│   ├── adr/                     # architecture decision records, listed in docs/adr/README.md
│   ├── constitution-history.md  # earlier Sync Impact Reports
│   ├── delegate.md              # queue, unqueue, delegate, and the delegation prompt
│   ├── herdr-setup.md           # Herdr TUI, herdr-core, and harness picker setup
│   ├── operations.md            # environment variables, state files, update, and uninstall
│   ├── overview.md              # all Nautilus modules
│   ├── review.md                # review, the review axes, and the review report
│   ├── structure.md             # this document
│   ├── view.md                  # the viewer
│   └── watch.md                 # watch and watch --once
├── scripts/
│   ├── bridge.ts                # command entry
│   ├── check-links.mjs          # relative Markdown link and anchor check
│   ├── start-agent.sh           # harness picker
│   └── tag-version.mjs          # the tag-version workflow's tag step
├── src/
│   ├── shared/
│   │   ├── arguments.ts         # parses every command's arguments from its commands.ts entry
│   │   ├── charts.ts            # Charts repository lookup
│   │   ├── command-log.ts       # command log: failed module calls of one-shot commands
│   │   ├── commands.ts          # command schemas: the BRIDGE_COMMANDS table
│   │   ├── daily-log.ts         # daily JSONL logs: writing, file names, retention
│   │   ├── default-branch.ts    # default branch and its fast-forward
│   │   ├── describe.ts          # bridge describe output, as JSON or prose
│   │   ├── errors.ts            # typed errors and shared exit codes
│   │   ├── failure-class.ts     # watcher failure classes and login failures
│   │   ├── deck-files.ts        # the deck's file system operations
│   │   ├── deck.ts              # bridge deck init: the deck's files and links
│   │   ├── files.ts             # isMissingFile: whether an error means a missing file
│   │   ├── frontmatter.ts
│   │   ├── harness-models.ts    # this machine's harness model list
│   │   ├── json.ts
│   │   ├── log-record.ts        # the log record format (ADR 0037)
│   │   ├── logbook.ts           # the only Logbook interface
│   │   ├── machine.ts           # machine name for claims
│   │   ├── modules.ts           # module commands and their overrides
│   │   ├── paths.ts
│   │   ├── prerequisites.ts
│   │   ├── processes.ts         # boundary file: starts processes and runs commands without blocking
│   │   ├── remote.ts            # remote parsing and document links
│   │   ├── repository.ts        # target repository lookup and constitution detection
│   │   ├── review-report.ts     # review report folder, axis files, and verdict
│   │   ├── scope.ts
│   │   ├── settings.ts          # bridge settings: the per-machine settings file
│   │   ├── types.ts             # shared types and the runner and process starter ports
│   │   ├── versions.ts          # supported module version ranges
│   │   └── watcher-files.ts     # watcher lock, delegation pause, and state files
│   └── stations/
│       ├── chart-table/         # repository lookup for specifying
│       │   └── prepare.ts       # bridge prepare
│       ├── conn/                # the watcher
│       │   ├── backoff.ts       # retry waits per change, host, and poll
│       │   ├── cleanup.ts       # keep or remove a done change's worktree
│       │   ├── queued.ts        # queued delegation and stale claims
│       │   ├── refresh.ts       # record merge requests and mark changes done
│       │   ├── reviews.ts       # start and end watcher reviews
│       │   ├── watch-arguments.ts # bridge watch arguments and help
│       │   ├── watch-control.ts # --pause, --resume, --status, and --stop
│       │   ├── watch-failures.ts # failure classes and retries of the polls
│       │   ├── watch-lock.ts    # one watcher per machine
│       │   ├── watch-poll.ts    # one poll: refresh, cleanup, delegation, reviews
│       │   ├── watch-start.ts   # the checks before the watcher starts
│       │   ├── watch-support.ts # sleep, signals, and messages for the watcher
│       │   └── watch.ts         # bridge watch: start, loop, and stop
│       ├── helm/
│       │   ├── agent-pane.ts    # the Herdr TUI side of a delegation
│       │   ├── claude-trust.ts  # records Claude's repository trust before Claude starts
│       │   ├── backend.ts       # Herdr TUI or herdr-core, and a change's backend
│       │   ├── delegate-change.ts # reads and checks the change a delegation sends
│       │   ├── delegate-command.ts # bridge delegate: arguments and the command's run
│       │   ├── delegate-prompt.md
│       │   ├── delegate-prompt.ts # reads the delegation template and fills its sections
│       │   ├── delegate-queued.ts # delegates a change the watcher has claimed
│       │   ├── delegate-report.ts # the delegation report and its stop helpers
│       │   ├── git-worktree.ts  # Git worktrees for herdr-core
│       │   ├── harness-check.ts # the harness check before a claim or review
│       │   ├── harness-types.ts # harness types and Herdr agent names
│       │   ├── hc-agent-pane.ts # the herdr-core side of a delegation and review
│       │   ├── helm.ts          # delegate: from the checks through the claim to the prompt
│       │   ├── queue.ts         # bridge queue and unqueue
│       │   ├── repository.ts    # target repository lookup
│       │   ├── review-command.ts # bridge review: usage, arguments, and text output
│       │   ├── review-prompt.md # one shared part and one section per review axis
│       │   ├── review-prompt.ts # reads the review template and fills one axis's prompt
│       │   ├── review-watcher.ts # starts a review for the watcher
│       │   ├── review.ts        # starts the review agents of a change
│       │   ├── specify.ts       # bridge specify: opens a specify session
│       │   ├── trust-command.ts # bridge trust: records Claude's trust for a repository
│       │   └── worktree.ts      # find, inspect, and remove a worktree
│       ├── radio/
│       │   └── refresh.ts       # find a branch's merge request
│       └── viewer/
│           ├── delegation-pause.ts # runs bridge watch --pause or --resume
│           ├── diagram.ts
│           ├── markdown.ts
│           ├── sync-status.ts   # the status bar's sync pills
│           ├── ui/              # drawing with Ink (ADR 0024, ADR 0025)
│           │   ├── app.ts       # the terminal session: keys, refresh, restore
│           │   ├── palette.ts   # the gruvbox palette and its colour depth
│           │   ├── parts.ts     # surface, strip, pill, card, tab bar, status bar
│           │   ├── screens/
│           │   │   ├── frame.ts # tab bar, warning line, and status bar
│           │   │   ├── layout.ts # draws a screen's surfaces
│           │   │   ├── list.ts
│           │   │   ├── log.ts
│           │   │   ├── reader.ts
│           │   │   ├── split.ts
│           │   │   └── viewer.ts # picks the screen; the error boundary
│           │   ├── style.ts     # the parts' text, without Ink
│           │   └── text.ts      # widths, fitting, and column slices
│           ├── view-keys.ts     # how each key changes the state
│           ├── view-list.ts     # list rows, pills, cards, and the document switcher
│           ├── view-load.ts     # reads changes, documents, reviews, and volumes
│           ├── view-log.ts      # the watcher log screen
│           ├── view-screens.ts  # screen geometry, documents, surfaces, and status bar
│           ├── view-state.ts    # the viewer state and the selection rules
│           ├── view-text.ts     # text helpers the viewer's parts share
│           ├── view.ts          # bridge view arguments and startup; re-exports view-*.ts
│           ├── watcher-log-refresh.ts # loads the log screen's day of the watcher log
│           └── watcher.ts       # starts and stops the watcher child
├── templates/
│   ├── deck-agents.md           # the deck's AGENTS.md
│   ├── deck-claude-settings.json # the deck's .claude/settings.json
│   ├── herdr-plus-worktree.toml # example Herdr Plus worktree layout with the harness picker
│   └── specify-readiness.txt    # the specify session's readiness request
├── tests/                       # node:test files, one folder per src/ folder
│   ├── fixtures/                # pinned prompts, pane captures, and viewer samples
│   ├── scripts/
│   ├── shared/
│   └── stations/                # chart-table/, conn/, helm/, radio/, and viewer/
├── .git-blame-ignore-revs       # format-only commits that git blame skips
├── .gitignore
├── .oxlintrc.json               # Oxlint rules, run type-aware (ADR 0041), and the 500-line warning
├── .prettierignore              # files Prettier leaves alone: Markdown, YAML, the lock file
├── .prettierrc.json             # Prettier settings: print width 120
├── AGENTS.md                    # entry point for agents
├── CLAUDE.md                    # symlink to AGENTS.md
├── CONSTITUTION.md
├── CONTRIBUTING.md
├── GLOSSARY.md
├── README.md
├── package-lock.json
├── package.json
└── tsconfig.json
```

The tooling follows the [shared toolchain](overview.md#toolchain): TypeScript in ES modules that Node 26 or later runs directly, `tsc --noEmit` with `erasableSyntaxOnly`, and `node:test`. The `bridge` command checks Node before it loads the Bridge. `npm run check` runs lint (Oxlint, type-aware), the relative Markdown link and anchor check, the type check, and the tests, in that order. `src/shared/processes.ts` is the only boundary file in `src`: the viewer gets its process starter and its non-blocking command runner injected from it through `scripts/bridge.ts`, as the [testing boundaries convention](../.agents/skills/engineering/testing-boundaries/SKILL.md) requires.

## Stations

| Station | Code folder | Commands | Skills |
| --- | --- | --- | --- |
| Chart table | `src/stations/chart-table/` | `prepare` | `bridge-specify`, `bridge-tasks`, `bridge-charts` (repository updates and hand-offs), `bridge-charts-onboard` (new entries) |
| Helm | `src/stations/helm/` | `delegate`, `review`, `queue`, `unqueue`, `specify` | `bridge-delegate` |
| Conn | `src/stations/conn/` | `watch` (refresh, cleanup, queued delegation, and reviews), `watch --once` | None |
| Radio | `src/stations/radio/` | None; finds merge requests for the Conn | None |
| Viewer | `src/stations/viewer/` | `view` | None |

Agent readiness is not a Bridge station: the Lookout module checks and shows it ([ADR 0035](adr/0035-agent-readiness-moves-to-the-lookout.md)).

Code used by more than one station lives in `src/shared/`. `src/shared/watcher-files.ts` holds the state-directory, lock, delegation pause, and watcher state file rules used by the Conn and viewer stations. `src/shared/daily-log.ts` writes and expires each daily log, such as the watcher log, and `src/shared/log-record.ts` holds their record format. `src/shared/command-log.ts` records the failed module calls of the one-shot commands in the command log. `src/shared/failure-class.ts` sorts a failure into retry, stop, or skip for the Conn and tells a login failure of `gh`, `glab`, or `git` for the radio and helm ([ADR 0021](adr/0021-the-watcher-retries-temporary-errors.md)). `src/shared/review-report.ts` holds the review report's folder, format, and verdict, which the helm writes and the viewer reads. `src/shared/remote.ts` splits a remote into host and path and picks `gh` or `glab` for the radio, and builds the helm's [document links](../guide/delegate.md#document-links) for the merge request body ([ADR 0018](adr/0018-merge-requests-link-the-approved-documents.md)). A station can import shared code, Node modules, and packages declared in `package.json` `dependencies`, but it does not import another station or an undeclared package. The only exceptions are the Conn's imports of the helm and the radio. `scripts/bridge.ts` passes each command to its station. `bridge watch` lives in the Conn station with its refresh, cleanup, and queued delegation: the Conn asks the radio for merge requests, has the helm inspect and remove worktrees, and makes every decision itself ([ADR 0020](adr/0020-the-conn-owns-the-watcher.md)).

## Other modules

### Finding them

The Bridge finds other modules as [Finding modules](overview.md#finding-modules) in the overview describes.

| Module | With it | Without it |
| --- | --- | --- |
| `nautilus-logbook` | The Bridge records change documents, IDs, and approvals. | Each skill asks the change owner to confirm an [unrecorded change](#unrecorded-changes). Without confirmation, it stops. `delegate` without `--unrecorded` stops and points to `--unrecorded`. |
| `nautilus-charts` | The Bridge uses the repository ID, local path, and default branch in the Charts entry; the repository key comes from the Logbook key record. [`bridge-charts-onboard`](../.agents/skills/bridge-charts-onboard/SKILL.md) guides the change owner through a new entry and hands it off. [`bridge-charts`](../.agents/skills/bridge-charts/SKILL.md) updates repository entries and adds handed-off ones through `charts add --catalog <name>` and `charts set --catalog <name>`; neither skill touches a repository key. Systems and externals go to Charts' own `charts` skill. | Without Charts, neither skill can add or update a repository entry. `bridge-specify` asks the change owner for the repository ID and local path, and continues without registration. |
| `nautilus-library` | The Bridge checks that the Library is `^0.1`, looks up related knowledge on all shelves from `library shelf list`, and offers to draft knowledge found while specifying on a shelf the change owner chooses. | The Bridge skips the knowledge lookup and the offer, and says so once with the reason, also for a version outside `^0.1`. |
| `nautilus-lookout` | For a readiness request, `bridge-specify` reads the failed checks, fix hints, and facts from `lookout suggest`. The Lookout view opens a specify session with `bridge specify` ([ADR 0036](adr/0036-the-bridge-and-the-lookout-call-each-other-through-their-commands.md)). | `bridge-specify` shows "Lookout not available" and continues without readiness data. No Bridge command runs `lookout`. |

### Calling them

The Bridge reaches other modules only through their commands, with text in and out and no path into their stores ([ADR 0006](adr/0006-modules-reach-each-other-only-through-their-commands.md)). Before it uses Logbook or Charts, it checks that the command reports a supported version. For recorded changes, the Bridge uses Logbook commands to create and write documents, record approvals and implementation fields, read document text, and mark changes done. It uses no Logbook store paths. The [skills](../.agents/skills) describe the commands for each stage.

`src/shared/logbook.ts` defines the Bridge's only Logbook interface. The helm, Conn, and viewer use typed change values through this interface. `src/shared/modules.ts` resolves commands and adds JSON arguments. `src/shared/versions.ts` checks module versions. Tests use an in-memory version of the Logbook interface.

### Command errors

A failed command with `--json` returns an error object, for example `{"error":{"code":"change-not-found","message":"Change not found: NBR-0006","details":{"change":"NBR-0006"}}}`. Without `--json`, it writes the message to standard error. Exit codes are 1 for usage errors, 2 for not found, 3 for refusals, and 4 for external failures. `unauthenticated`, an external failure with exit code 4, means a tool's login is missing or was rejected, such as `gh` exiting with code 4 or a known login message from `glab` or `git`; the watcher stops on it ([Errors](../guide/watch.md#errors)). `bridge describe --json` lists the error codes and each command's usage, options, output, and error codes; this table gives every code it lists. A code passed through from the Logbook keeps the Logbook's meaning and exit code.

| Code | Exit code | Meaning |
| --- | --- | --- |
| `usage` | 1 | The command, an argument, or an option is invalid |
| `worktree-missing` | 1 | The change has no worktree on this machine |
| `review-missing` | 1 | The change has no complete review report |
| `not-a-repository` | 1 | The path is not in a Git repository |
| `not-found` | 2 | The requested item does not exist |
| `volume-not-found` | 2 | No volume with this name is registered; passed through from the Logbook |
| `entry-not-found` | 2 | No entry has this repository ID |
| `unknown-repository` | 2 | Charts lists no repository with this ID |
| `change-not-found` | 2 | No change has this change ID |
| `unrecorded-change-not-found` | 2 | The unrecorded change does not exist |
| `refused` | 3 | A rule refuses the command |
| `not-approved` | 3 | A required document is not approved |
| `prerequisites-open` | 3 | One or more prerequisites are not done |
| `branch-mismatch` | 3 | The recorded branch does not match |
| `worktree-exists` | 3 | A worktree already exists for the branch |
| `ticket-mismatch` | 3 | The ticket does not match the repository |
| `claim-held` | 3 | Another machine holds the change claim |
| `claim-raced` | 3 | The remote changed during the claim |
| `push-rejected` | 3 | The remote rejected the claim push |
| `invalid-document` | 3 | A document fails validation; passed through from the Logbook |
| `approval-order` | 3 | A document must be approved first; passed through from the Logbook |
| `deck-missing` | 3 | No deck is set up, or its folder is missing |
| `deck-conflict` | 3 | The deck has an entry that `bridge deck init` does not replace |
| `external` | 4 | An external command or resource failed |
| `logbook-unavailable` | 4 | The Logbook command is not available |
| `module-version-unsupported` | 4 | A required module version is not supported |
| `repository-unavailable` | 4 | The target repository is not available |
| `not-in-herdr` | 4 | The command is not running inside Herdr TUI or herdr-core |
| `unsupported-runtime` | 4 | The Node.js runtime is not supported |
| `remote-unreachable` | 4 | The change volume remote cannot be reached |
| `unauthenticated` | 4 | A tool's login is missing or was rejected |

The Bridge adds and updates repository entries in Charts only through `bridge-charts`, which uses `charts add --catalog <name>` and `charts set --catalog <name>` and never touches a repository key, which the Logbook records. A new entry the change owner asks for starts in [`bridge-charts-onboard`](../.agents/skills/bridge-charts-onboard/SKILL.md): it proposes field values from sibling entries and the repository, may clone the repository to a confirmed local path ([constitution rule II](../CONSTITUTION.md#ii-the-bridge-stays-within-its-responsibilities), ADR 0033), confirms all values in one round, and hands repositories to `bridge-charts` and systems and externals to Charts' own `charts` skill. [`bridge-specify`](../.agents/skills/bridge-specify/SKILL.md) acts on the `needs_owner` items of `bridge prepare` for a missing repository, a missing key record, or a missing local path, as its [`rare-paths.md`](../.agents/skills/bridge-specify/rare-paths.md) says.

## Unrecorded changes

An unrecorded change is a change that is not recorded in the Logbook. The skills take this path only when the change owner asks for an unrecorded change, or confirms one when the Logbook is missing. They never decide it from the form of a change ID. The change owner can ask for one even when the Logbook is available.

```mermaid
flowchart TD
    Ask([Change owner asks for a change]) --> Requested{Change owner asked for an<br/>unrecorded change?}
    Requested -->|yes| Unrecorded[Unrecorded change<br/>temporary folder]
    Requested -->|no| Found{Logbook found?}
    Found -->|yes| Recorded[Recorded change<br/>Logbook]
    Found -->|no| Confirm{Change owner confirms an<br/>unrecorded change?}
    Confirm -->|yes| Unrecorded
    Confirm -->|no| Stop([Stop])
```

- **ID**: `<repository-id>/<slug>`. The repository ID is found as for a recorded change. The slug is lowercase kebab-case and is not four digits only.
- **Folder**: `spec.md`, `plan.md`, and `tasks.md` in `<temporary folder>/nautilus-bridge/<repository-id>/<slug>/`. The temporary folder is `$TMPDIR`, or `/tmp` when `$TMPDIR` is unset.
- **Format**: without the Logbook, the skills name each document's sections. They are the same sections that `logbook new` creates.
- **Limits**: the documents last only until the computer restarts; macOS also removes files in `$TMPDIR` that are not used for about three days. An unrecorded change cannot be resumed after a restart and cannot be moved into the Logbook later.

## Approval

Only the change owner approves, as [session rule I](../RULES.md#i-only-the-change-owner-approves) sets out.

For a recorded change, the skills use `logbook approve` after the change owner approves. The Logbook commits the approval with the fixed message from session rule I. For example: `📝 docs(logbook): approve NBR-0012 spec and plan`. Small fixes and changes after approval follow the rules in the Logbook's `docs/structure.md`.

`bridge-tasks` runs `logbook check --json`, and `bridge-specify` gets the same check from `bridge prepare`; both show its warnings.

For an unrecorded change, approval sets `status: approved` and `approved: YYYY-MM-DD` in the document's frontmatter. Nothing is committed.

## Prepare

`bridge prepare <repository> [--unrecorded] [--repo-path <path>] [--json]` (chart table, `src/stations/chart-table/prepare.ts`) resolves the repository facts that `bridge-specify` needs before it clarifies a change. It only reads Charts, the Logbook, and the target repository, and writes nothing. With `--unrecorded`, it skips the repository-key and Logbook checks. Its JSON output has these fields:

| Field | Holds |
| --- | --- |
| `repository` | The resolved repository ID, name, key from its Logbook key record, local path, and ticket key, or `null` |
| `candidates` | Repository IDs and names to choose from |
| `volume` | The selected Logbook volume, or `null`; left out for an unrecorded change |
| `instructions` | Paths to the target repository's instruction files, with `null` for an absent file |
| `logbook_check` | Logbook warnings; left out for an unrecorded change or without the Logbook |
| `needs_owner` | Decisions for the change owner, each with a `code`, a `message`, and `details` |

The `needs_owner` codes:

| Code | Meaning |
| --- | --- |
| `choose-repository` | Several repositories match; the change owner chooses one by repository ID. |
| `not-in-charts` | Charts lists no matching repository. |
| `charts-unavailable` | Charts is missing, too old, or failed. |
| `local-path-unusable` | Neither the Charts local path nor `--repo-path` is a usable Git checkout. |
| `key-missing` | The Logbook has no key record for the repository of a recorded change. `prepare` reads the key only from `logbook key list --repo <id> --json`, never from Charts. |
| `choose-volume` | The repository's changes, or the registered volumes, are in several Logbook volumes; the change owner chooses one. |
| `no-volume` | No Logbook volume is registered. |
| `logbook-unavailable` | The Logbook is missing, so recorded-change checks cannot run. |

[`bridge-specify`](../.agents/skills/bridge-specify/SKILL.md) acts on each code as its [`rare-paths.md`](../.agents/skills/bridge-specify/rare-paths.md#needs-owner) says.

The Logbook enforces a key's form and uniqueness ([ADR 0003](adr/0003-change-ids-use-a-repository-key.md)), so `prepare` does not check either.

## Specify and plan

The `bridge-specify` skill:

It keeps the main session's context small, and the approved documents are the implementation agent's complete handoff ([ADR 0028](adr/0028-specifying-keeps-its-main-context-small.md)). Its `SKILL.md` holds the common steps; `rare-paths.md`, `library-offer.md`, and `after-approval.md` in its folder hold the rest and are read only when needed.

1. Runs `bridge prepare` for the target repository's ID, key, local path, ticket key, volume, instruction files, and Logbook warnings. It asks the change owner about all `needs_owner` items in one batch, acts on each code as `rare-paths.md` says, and runs `prepare` again after a `bridge-charts` or `bridge-charts-onboard` handoff. For a readiness request only, from `bridge specify --readiness` or the change owner's words, it then runs `lookout suggest` when the Lookout is available at `^0.1`, shows one Lookout alert, and uses the missing checks and facts while clarifying and drafting.
2. Reads only the instruction files that `prepare` reports, such as `AGENTS.md` and `CONSTITUTION.md`, and the files needed to understand the change. It checks the specification and plan against the target repository's constitution and stops on a conflict until the change owner resolves it.
3. Looks up related knowledge on all shelves when the Library is available. It runs `library --version --json` and uses the Library only when its version is within `^0.1`, then reads the shelves with `library shelf list --json`. It searches with `library find` by a topic, a filter such as `--repo` or `--type`, or both, never without them, and reads only the sections it needs with `library show <shelf>/<id> --section`. It keeps only entry IDs and the needed excerpts, and shows the change owner one info alert about what it searched and read, or that the Library or its shelves are missing, with the reason the Library is not available.
4. Clarifies the change with the change owner with the `grilling` and `domain-modeling` skills, loaded by path, until scope, requirements, acceptance criteria, and non-goals are clear. It writes no repository files while specifying: glossary term changes become acceptance criteria, ADRs become tasks, and decisions become `D<n>` entries in the plan's `Decisions` section. It asks once whether the change has a ticket; see [Ticket scope](../guide/delegate.md#ticket-scope).
5. Once scope is settled, starts a background subagent that explores the code when the harness offers subagents, and explores inline otherwise. The subagent returns an evidence digest of at most about 300 words with `file:line` references, grouped as Affected, Patterns to follow, Tests to extend, and Unknowns. Docs-only changes skip it. Every plan approach item cites a path from the digest.
6. For a recorded change, creates the draft with `logbook new` in the volume from `prepare`, reads its templates with `logbook show --document`, and drafts the specification and plan with `logbook write`. It passes an optional ticket to `new` when the change owner names one.
7. After writing the documents, shows the change ID, every open question that needs the change owner's answer (or `None`), and asks for approval. It does not print the document bodies. After a rewrite for feedback, it shows only a short list of what changed, then asks for approval again. On approval, it records the approval with `logbook approve <change-id> spec plan`.
8. After approval, offers lasting knowledge found while clarifying the change, as `library-offer.md` says. It asks one question: with two or more usable shelves, the choices are `yes on <shelf>` for each and `no`; with one, it asks yes or no. If the change owner says yes, it drafts every candidate that passes its filters on the chosen shelf with `library add … --shelf <shelf>`. It does not ask which candidates to keep. It shows an info alert with successful drafts, and never approves them; they wait in the Library's review queue. It skips the offer when the change owner says no, or when the Library or its shelves are missing.
9. After the Library offer is done or skipped, starts a fresh-context subagent that follows `bridge-tasks` for the same change, when the harness offers subagents. It returns whether the write succeeded, the task count, and the acceptance-criterion coverage result (all covered or the uncovered IDs), not the task-list body. After a resume with feedback, it also returns a short list of what changed. The main session shows the change ID, every open question that needs the change owner's answer (or `None`), and asks for approval without printing the body; edits resume the same subagent. Approval and queuing stay in the main session. Without subagents, the main session follows `bridge-tasks` inline. For an unrecorded change, the skill follows the steps in its `rare-paths.md`.

For an unrecorded change, it first decides the path as described in [Unrecorded changes](#unrecorded-changes). It writes `spec.md` and `plan.md` with `status: draft` frontmatter to the change's temporary folder. If the folder already exists, it shows the documents' statuses and asks the change owner; it never overwrites them. On approval, it sets the frontmatter and does not commit. Step 8 then runs as for a recorded change.

### Specify sessions

`bridge specify <repository-id> --readiness` (helm, `src/stations/helm/specify.ts`) opens a [specify session](../GLOSSARY.md) for a readiness request, so the change owner or the Lookout view need not start an agent by hand. It needs Charts to list the repository with a usable local path, and runs the harness check for `--harness-type`, Claude by default, before anything opens. On herdr-core it starts one hc terminal labelled `nautilus.role=specify` in the repository space (ADR 0032), with no change label; on Herdr TUI it opens one tab in the repository workspace and answers the harness picker. The session's working directory is [the deck](#the-deck), so the harness loads the Bridge's skills; without a deck, or when its folder is gone, the command stops with `deck-missing`. With `trustRepository` on, it records Claude's trust for the deck before Claude starts. It never creates a worktree. The session gets the one-line request from `templates/specify-readiness.txt`, and `bridge-specify` then runs `lookout suggest` as its "Look up readiness" step. Only readiness requests are supported, so `--readiness` is required.

## The deck

The [deck](../GLOSSARY.md) is the folder where Nautilus agent sessions start ([ADR 0043](adr/0043-agent-sessions-start-on-a-deck.md)). `bridge deck init [path] [--force] [--json]` (`src/shared/deck.ts`) sets it up at `path`, or at `~/nautilus`, saves its path as `deck` in the Bridge settings, and records Claude's trust for it.

| In the deck | Is |
| --- | --- |
| `AGENTS.md`, `.claude/settings.json` | Files from `templates/deck-*`. The settings allow `bridge`, `logbook`, `charts`, `library`, and `lookout`. |
| `CLAUDE.md` | A link to `AGENTS.md`. |
| `docs`, `CONSTITUTION.md`, `src` | Links to the same entries of the Bridge root. |
| `.agents/skills/`, `.claude/skills/` | Real folders with one link per top-level entry of the Bridge root's folder of the same name. |

The Bridge root is `NAUTILUS_BRIDGE_ROOT` when it names an existing absolute folder, otherwise the folder of the running command, found through symlinks; the output names it as `bridge_root`.

Running `init` again is safe. It adds missing links, repairs links that point elsewhere, and keeps `AGENTS.md`, `CLAUDE.md`, and `.claude/settings.json` that differ from the templates unless `--force` is set. In the skill folders it changes only links into a Bridge folder, and removes one whose entry no longer exists; your own entries and other modules' links stay, with a warning when one takes the name of a Bridge skill. A real file or folder where a link belongs, or a linked `.agents` or `.claude` folder, stops the run with `deck-conflict` before anything changes.

## Tasks

The `bridge-tasks` skill can start alone, inline, or `bridge-specify` can start it after the change owner approves the specification and plan, in a subagent that drafts and writes the task list. The subagent returns whether the write succeeded, the task count, and the acceptance-criterion coverage result (all covered or the uncovered IDs), not the task-list body; after a resume with feedback, it also returns a short list of what changed. Every task has the lines `Covers:`, `Plan:`, which may name `D<n>` decisions, `Files:`, with paths or globs from the plan's affected files or `None`, and `Check:`, in that order. For a recorded change, it runs `logbook check` before drafting. `logbook write` checks the task list and refuses a body that adds errors. After a successful write, the skill shows the change ID, every open question that needs the change owner's answer (or `None`), and asks for approval without printing the task-list body. After a rewrite for feedback, it shows only a short list of what changed, then asks for approval again. `logbook approve` checks and records that approval. The skill runs no extra checks and does not read the task list back after `write` or `approve`.

For an unrecorded change, `bridge-tasks` follows the named sections in its `rare-paths.md`. It stops when the temporary folder is missing or when `spec.md` and `plan.md` are not both `approved`. It writes `tasks.md` there and, on approval, sets its frontmatter without a commit.

After the task list is approved, `bridge-tasks` proposes queuing in one line: `Queue <change-id> on <branch> with <harness-type>, model <model>, review <yes|no>? (yes / change / no)`. `yes` queues the change; `change` lets the change owner edit the branch, harness type, model, or review request and asks again; `no` or no answer queues nothing. The change owner can ask for `bridge-delegate` directly as a fallback. Unrecorded changes are never offered the queue.

## Delegation prompt

The delegation and resume prompts tell the implementation agent to read the specification and plan once in full, and the task list. Before each task, it reads only the requirements, acceptance criteria, plan sections, decisions, and files named by that task's `Covers:`, `Plan:`, and `Files:` lines. When those lines are missing, it implements the task as before. See [the prompt details](../guide/delegate.md#delegation-prompt).

## Commands

The command references live in their own documents:

- [guide/delegate.md](../guide/delegate.md): `queue`, `unqueue`, `delegate`, and the delegation prompt.
- [guide/review.md](../guide/review.md): `review`, the review axes, the review report, and the verdict.
- [guide/watch.md](../guide/watch.md): `watch` and `watch --once`.
- [guide/view.md](../guide/view.md): `view`, including the `w` key on the watcher log screen.
- [Specify sessions](#specify-sessions): `specify`.
- [The deck](#the-deck): `deck init`.
- [guide/herdr-setup.md](../guide/herdr-setup.md#claude-and-repository-trust): `bridge settings` and `bridge trust`, which record Claude's repository trust ([ADR 0042](adr/0042-the-bridge-records-claude-repository-trust-in-claudes-file.md)).
- `bridge describe --json`: each command's `usage`, argument and option schemas, `output` fields, and error codes; `bridge describe` prints the same as prose.

## Not in version 1

- A review that starts without the change owner's request, or that replaces the change owner's check of a merge request ([ADR 0022](adr/0022-review-is-a-separate-step.md), [ADR 0027](adr/0027-the-bridge-opens-one-review-agent-per-axis.md)).
- Posting review findings as merge request comments.
- Moving an unrecorded change into the Logbook, or resuming one after a restart.
- Progress tracking, Beads, or run records.
- A shared `nautilus` command.
- Merging, approving, or marking a merge request ready. The change owner does this on the host.
- GitHub Enterprise and hosts other than GitHub and GitLab.
- Setting a change to `abandoned` when its merge request is closed.
- Refreshing merge requests from the viewer.
- Moving a change from Herdr TUI to herdr-core, or back.
- Tracking the merge request of an unrecorded change. Its agent still opens one and reports its link.

## Open points

- Starting a review without the change owner's request. Today the change owner starts it with [`bridge review`](../guide/review.md), or asks the watcher for it with the [review label](../guide/review.md#the-review-label) ([ADR 0027](adr/0027-the-bridge-opens-one-review-agent-per-axis.md)).
- The Logbook could report uncommitted document edits through `logbook show --json`; `delegate` no longer checks for them.
