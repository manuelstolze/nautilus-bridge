# Bridge structure

The Bridge is where work is ordered. It guides a change from the first idea to a delegated implementation: it drafts the specification and plan with the change owner, drafts the task list, and delegates the approved change to one agent in a separate worktree. Any coding agent can run the Bridge, for example Pi or Claude.

The Bridge owns the process. After the owner approves the specification and plan, `bridge-specify` continues into `bridge-tasks` in the same session. The task list needs its own approval, and `bridge-tasks` can start alone. The documents and their format belong to `nautilus-logbook`. An [unrecorded change](#unrecorded-changes) is the exception: its documents stay in a temporary folder.

## Stages

| Stage | Skill | Result |
| --- | --- | --- |
| Specify and plan | `bridge-specify` | Approved `spec.md` and `plan.md` in the Logbook; then starts `bridge-tasks`. |
| Tasks | `bridge-tasks` | Approved `tasks.md` in the Logbook; then one queue confirmation line. |
| Delegate | `bridge-delegate` | One agent implementing the change in a Herdr worktree of the target repository. |

The implementation agent ends with a **Code review**, when it is Claude, and can open a draft **Merge request**, as the [delegation prompt](#delegation-prompt) sets out. After the merge, [`bridge watch`](#watch) marks a recorded change done and cleans up its worktree. When no watcher runs, [`bridge watch --once`](#once) runs one poll of it.

## Layout

```
nautilus-bridge/
├── .agents/skills/
│   ├── bridge-specify/
│   │   ├── SKILL.md
│   │   └── rare-paths.md
│   ├── bridge-tasks/
│   │   ├── SKILL.md
│   │   └── rare-paths.md
│   ├── bridge-delegate/SKILL.md
│   ├── bridge-charts/SKILL.md
│   └── engineering/             # grilling, domain modeling, and related skills
├── docs/herdr-setup.md          # Herdr and harness picker setup
├── src/
│   ├── shared/
│   │   ├── frontmatter.ts
│   │   ├── json.ts
│   │   ├── logbook.ts
│   │   ├── machine.ts           # machine name for claims
│   │   ├── modules.ts
│   │   ├── paths.ts
│   │   ├── prerequisites.ts
│   │   ├── types.ts
│   │   └── watcher-files.ts # watcher lock and daily log files
│   └── stations/
│       ├── helm/
│       │   ├── agent-pane.ts    # the Herdr side of a delegation
│       │   ├── delegate-prompt.md
│       │   ├── harness-types.ts # harness types and Herdr agent names
│       │   ├── helm.ts
│       │   ├── queue.ts         # bridge queue and unqueue
│       │   └── repository.ts    # target repository lookup
│       ├── radio/
│       │   ├── cleanup.ts
│       │   ├── queued.ts        # queued delegation and stale claims
│       │   ├── refresh.ts
│       │   └── watch.ts
│       └── viewer/
│           ├── diagram.ts
│           ├── markdown.ts
│           ├── panels.ts
│           ├── view.ts
│           └── watcher.ts       # starts and stops the watcher child
├── scripts/
│   ├── bridge.ts                # command entry
│   └── start-agent.sh           # harness picker
├── templates/herdr-plus-worktree.toml
├── tests/
│   ├── fixtures/
│   │   ├── delegate-prompts.json # pinned delegation and resume prompts
│   │   ├── pane-read-picker.txt
│   │   ├── viewer-invalid.mmd
│   │   ├── viewer-markdown.md
│   │   ├── viewer-plan.mmd
│   │   └── viewer-plain.mmd
│   ├── shared/import-rules.test.ts
│   ├── shared/watcher-files.test.ts
│   └── stations/
│       ├── helm/
│       │   ├── agent-pane.test.ts
│       │   ├── bridge.test.ts
│       │   ├── in-memory-herdr.ts # Herdr model for agent pane tests
│       │   ├── in-memory-herdr.test.ts
│       │   └── start-agent.test.ts
│       ├── radio/
│       │   ├── cli.test.ts
│       │   ├── refresh.test.ts
│       │   └── watch.test.ts
│       └── viewer/
│           ├── diagram.test.ts
│           ├── markdown.test.ts
│           ├── panels.test.ts
│           ├── view.test.ts
│           └── watcher.test.ts
├── GLOSSARY.md
└── package.json
```

The tooling follows the setup of the other modules: TypeScript, Node 26 or later, ES modules, `tsx`, `tsc --noEmit`, and `node:test`. See the [Toolchain section](overview.md#toolchain) for the shared versions. `npm run check` runs the type check and the tests.

## Stations

| Station | Code folder | Commands | Skills |
| --- | --- | --- | --- |
| Chart table | No code folder | None | `bridge-specify`, `bridge-tasks`, `bridge-charts` (repositories only) |
| Helm | `src/stations/helm/` | `delegate` | `bridge-delegate` |
| Watch | No code folder yet | Not built | None yet |
| Radio | `src/stations/radio/` | `watch`, `watch --once` | None |
| Viewer | `src/stations/viewer/` | `view` | None |

Code used by more than one station lives in `src/shared/`. `src/shared/watcher-files.ts` holds the state-directory, lock, and daily-log file rules used by the radio and viewer stations. A station can import shared code, Node modules, and packages declared in `package.json` `dependencies`, but it does not import another station or an undeclared package. `scripts/bridge.ts` passes each command to its station. `bridge watch` lives in the radio station, because so far it only tracks merge requests. Queued delegation will go in the watch station when it is built.

## Other modules

### Finding them

The Bridge finds other modules as [Finding modules](overview.md#finding-modules) in the overview describes.

| Module | With it | Without it |
| --- | --- | --- |
| `nautilus-logbook` | The Bridge records change documents, IDs, and approvals. | Each skill asks the owner to confirm an [unrecorded change](#unrecorded-changes). Without confirmation, it stops. `delegate` without `--unrecorded` stops and points to `--unrecorded`. |
| `nautilus-charts` | The Bridge uses the repository ID, key, local path, and default branch in the Charts entry. [`bridge-charts`](../.agents/skills/bridge-charts/SKILL.md) adds repository entries only; use Charts' own `charts` skill for systems and external services. | Without Charts, `bridge-charts` cannot add a repository. `bridge-specify` asks the owner for the repository ID, local path, and key, and continues without registration. |
| `nautilus-library` | The Bridge looks up related knowledge on all shelves and offers to draft knowledge found while specifying. | The Bridge skips the knowledge lookup and the offer, and says so once. |

### Calling them

The Bridge reaches other modules only through their commands, with text in and out and no path into their stores ([ADR 0006](adr/0006-modules-reach-each-other-only-through-their-commands.md)). For recorded changes, the Bridge uses Logbook commands to create and write documents, record approvals and implementation fields, read document text, and mark changes done. It uses no Logbook store paths. The [skills](../.agents/skills/) describe the commands for each stage.

`src/shared/logbook.ts` defines the Bridge's only Logbook interface. The helm, radio, and viewer use typed change values through this interface. Its npm transport builds the command arguments. Tests use an in-memory version of the same interface.

The Bridge adds repository entries to Charts only through `bridge-charts` and `charts add`. Use Charts' own `charts` skill for systems and external services. [`bridge-specify`](../.agents/skills/bridge-specify/SKILL.md) holds the steps for a missing repository, key, or local path.

## Unrecorded changes

An unrecorded change is a change that is not recorded in the Logbook. The skills take this path only when the owner asks for an unrecorded change, or confirms one when the Logbook is missing. They never decide it from the form of a change ID. The owner can ask for one even when the Logbook is available.

```mermaid
flowchart TD
    Ask([Owner asks for a change]) --> Requested{Owner asked for an<br/>unrecorded change?}
    Requested -->|yes| Unrecorded[Unrecorded change<br/>temporary folder]
    Requested -->|no| Found{Logbook found?}
    Found -->|yes| Recorded[Recorded change<br/>Logbook]
    Found -->|no| Confirm{Owner confirms an<br/>unrecorded change?}
    Confirm -->|yes| Unrecorded
    Confirm -->|no| Stop([Stop])
```

- **ID**: `<repository-id>/<slug>`. The repository ID is found as for a recorded change. The slug is lowercase kebab-case and is not four digits only.
- **Folder**: `spec.md`, `plan.md`, and `tasks.md` in `<temporary folder>/nautilus-bridge/<repository-id>/<slug>/`. The temporary folder is `$TMPDIR`, or `/tmp` when `$TMPDIR` is unset.
- **Format**: without the Logbook's templates, the skills name each document's sections. They match the Logbook's templates.
- **Limits**: the documents last only until the computer restarts; macOS also removes files in `$TMPDIR` that are not used for about three days. An unrecorded change cannot be resumed after a restart and cannot be moved into the Logbook later.

## Approval

Only the change owner approves, as [rule I of the constitution](../CONSTITUTION.md#i-only-the-change-owner-approves) sets out.

For a recorded change, the skills use `logbook approve` after the owner approves. The Logbook commits the approval with the fixed message from rule I. For example: `📝 docs(logbook): approve NBR-0012 spec and plan`. Small fixes and changes after approval follow the rules in the Logbook's `docs/structure.md`.

The skills run `logbook check --json` and show its warnings.

For an unrecorded change, approval sets `status: approved` and `approved: YYYY-MM-DD` in the document's frontmatter. Nothing is committed.

## Specify and plan

The `bridge-specify` skill:

1. Finds the target repository's ID, key, and local path in Charts, or asks the owner for them, and for a recorded change checks the key against the Logbook; [the skill](../.agents/skills/bridge-specify/SKILL.md) holds the conditions.
2. Reads the target repository's instructions, such as `AGENTS.md`, `CONTRIBUTING.md`, and `CONSTITUTION.md`, and the files needed to understand the change. It reads only what the change needs. It checks the specification and plan against the target repository's constitution and stops on a conflict until the change owner resolves it.
3. Looks up related knowledge on all shelves when the Library is available. It searches with `library find` by a topic, a filter such as `--repo` or `--type`, or both, never without them, and reads only the sections it needs with `library show <shelf>/<id> --section`. It shows the owner one info alert about what it searched and read, or that the Library or its shelves are missing.
4. Clarifies the change with the owner using the `grilling` skill until scope, requirements, acceptance criteria, and non-goals are clear. It asks once whether the change has an optional ticket.
5. For a recorded change, creates the draft with `logbook new` in the volume of the repository's changes. For a repository without changes, it takes the only volume or asks the owner to choose among several, and stops with the setup hint when there is none. It reads its templates with `logbook show --document`, and drafts the specification and plan with `logbook write`. It passes an optional ticket to `new` when the owner names one.
6. Presents both documents and asks for approval. On approval, it records the approval with `logbook approve <change-id> spec plan`.
7. After approval, offers lasting knowledge found while clarifying the change. If the owner says yes, it drafts every candidate that passes its filters on the Library's default shelf. It does not ask which candidates to keep or which shelf to use. It shows an info alert with successful drafts, and never approves them; they wait in the Library's review queue. It skips the offer when the owner says no, or when the Library or its shelves are missing.
8. After the Library offer is done or skipped, continues with `bridge-tasks` for the same change. The owner approves the task list separately. For an unrecorded change, the skill follows the steps in its `rare-paths.md`.

For an unrecorded change, it first decides the path as described in [Unrecorded changes](#unrecorded-changes). It writes `spec.md` and `plan.md` with `status: draft` frontmatter to the change's temporary folder. If the folder already exists, it shows the documents' statuses and asks the owner; it never overwrites them. On approval, it sets the frontmatter and does not commit. Step 7 then runs as for a recorded change.

## Tasks

The `bridge-tasks` skill can start alone, or `bridge-specify` can start it after the owner approves the specification and plan. For a recorded change, it runs `logbook check` before drafting. `logbook write` checks the task list and refuses a body that adds errors. The skill shows the body it wrote and asks the owner to approve it. `logbook approve` checks and records that approval. The skill runs no extra checks and does not read the task list back after `write` or `approve`.

For an unrecorded change, `bridge-tasks` follows the named sections in its `rare-paths.md`. It stops when the temporary folder is missing or when `spec.md` and `plan.md` are not both `approved`. It writes `tasks.md` there and, on approval, sets its frontmatter without a commit.

After the task list is approved, `bridge-tasks` proposes queuing in one confirmation line with the change ID, branch, and harness type. `yes` queues the change; `change` lets the owner edit the branch or harness and asks again; `no` or no answer queues nothing. The owner can ask for `bridge-delegate` directly as a fallback. Unrecorded changes are never offered the queue.

## Queue

```bash
npm run -s bridge -- queue <change-id> --branch <branch> --harness-type <pi|claude> [--repo-path <path>] [--json]
npm run -s bridge -- unqueue <change-id> [--json]
```

`bridge-tasks` proposes queuing by default after task approval, in one confirmation line with the change ID, branch, and harness type. Only the owner's `yes` runs `bridge queue`. `change` lets the owner edit the branch or harness and shows the line again. `no` or no answer queues nothing. The owner may ask for `bridge-delegate` directly as a fallback. Unrecorded changes are never queued.

`bridge queue` makes a recorded change a queued change, which a [watcher](#watch) delegates once it is ready. Queuing is the change owner's request to delegate ([rule II](../CONSTITUTION.md#ii-delegate-only-on-direct-request)). The command refuses with exit code 1, and writes nothing, when the change is not in the Logbook; when `spec.md`, `plan.md`, or `tasks.md` is not approved; when the change is `done` or `abandoned`; when it is claimed; when the branch is not a valid Git branch name (`git check-ref-format --branch`); or when the change already records a different branch. An unknown harness type is a usage error with exit code 2.

Otherwise it finds the target repository as `delegate` does, through Charts, else `--repo-path`, and reads its `origin` remote without credentials. It records the branch, the harness type, and the remote, when there is a recordable one and none is recorded yet, with `logbook record`, then runs `logbook queue`. It writes only the values that differ: queuing a queued change again with the same values changes nothing, and with another harness type records only that.

`bridge unqueue` runs `logbook unqueue`. The Logbook refuses a claimed change; the command then prints the Logbook's message and exits with code 1. Only the change owner releases a claim, with the Logbook's `logbook-status` skill.

## Delegate

The `bridge-delegate` skill agrees the branch, base, and harness type with the owner, then runs:

```bash
npm run -s bridge -- delegate <change-id> --branch <branch> --base <ref> [--harness-type <pi|claude>] [--repo-path <path>] [--resume] [--timeout <seconds>] [--json]
npm run -s bridge -- delegate <repository-id>/<slug> --unrecorded --branch <branch> --base <ref> [--harness-type <pi|claude>] [--repo-path <path>] [--resume] [--timeout <seconds>] [--json]
```

A watcher delegates a queued change the same way, with the recorded branch and harness type; see [Watch](#watch). `bridge delegate` stays the fallback, and delegating a queued change by hand is allowed: its claim makes the watcher skip the change.

A recorded change ID has the form `<KEY>-<NNNN>`, such as `NBR-0006`. `--unrecorded` reads an unrecorded change from its temporary folder instead of the Logbook. Without it, `delegate` accepts only a change ID.

### Branch and base

- **Branch**: follows the target repository's branch rules when it has them. Otherwise `<type>/<change-id>-<slug>`, for example `feat/NBR-0012-commit-symbolic-links`, or `<type>/<slug>` for an unrecorded change. The agent proposes the type and the owner confirms it.
- **Base**: the repository's `default-branch` from Charts. Without Charts, the repository's `origin/HEAD`, else `main`. The skill shows it to the owner before running the command. This base as given stays the merge request target.
- **Harness type**: `--harness-type pi` or `--harness-type claude`, with Pi as the default. The skill asks the owner and shows it with the branch and base. On a resume, it is left out unless the owner names one. Any other value, or `--agent`, is a usage error before anything is created.

### What `delegate` does

```mermaid
flowchart TD
    Start([bridge delegate]) --> Herdr{Inside Herdr?}
    Herdr -->|no| Stop([Stop and report])
    Herdr -->|yes| Flag{--unrecorded?}
    Flag -->|no| Logbook{Logbook found?}
    Logbook -->|no| Stop
    Logbook -->|yes| Show[Read change with logbook show]
    Flag -->|yes| Folder[Read temporary documents]
    Show --> Approved{All three documents<br/>approved?}
    Approved -->|no| Stop
    Folder -->|missing or unsafe| Stop
    Folder -->|approved| Path[Resolve target repository<br/>Charts or --repo-path]
    Approved -->|yes| Prerequisites{Every prerequisite<br/>done?}
    Prerequisites -->|no| Stop
    Prerequisites -->|yes| Machine{Valid machine<br/>name?}
    Machine -->|no| Stop
    Machine -->|yes| Path
    Path --> Resolve[Fetch remote base when available]
    Resolve --> Origin{Recorded change?}
    Origin -->|no| Worktree{Worktree for<br/>the branch?}
    Origin -->|yes| Recorded{remote and branch<br/>match?}
    Recorded -->|different| Stop
    Recorded -->|match or missing| Claim[logbook claim --machine]
    Claim -->|another machine or error| Stop
    Claim -->|success or warning| Worktree
    Worktree -->|none| Create[Create worktree, prepare agent,<br/>send delegation prompt]
    Worktree -->|agent working or blocked| Stop
    Worktree -->|agent idle, done, or missing| Resume{--resume?}
    Resume -->|no| Stop
    Resume -->|yes| Same{--harness-type names a<br/>different agent?}
    Same -->|yes| Stop
    Same -->|no| Continue[Keep or prepare the agent,<br/>send resume prompt]
    Create --> Print([Print workspace, worktree,<br/>branch, agent, and status])
    Continue --> Print
```

1. Checks that it runs inside Herdr (`HERDR_ENV=1`).
2. For a recorded change, reads statuses and prerequisites with `logbook show <change-id> --json`. It stops unless the specification, plan, and task list are all `approved`. It then applies the shared prerequisite rule. If any prerequisite is not `done`, it stops before reading the specification, claiming, rendering a prompt, or calling Herdr. The message names every blocking prerequisite and its reason in the recorded order. For example: `NBR-0023 is blocked by its prerequisites: NLO-0011 (approved), NCH-0009 (abandoned), NBR-0099 (not in the Logbook). Nothing was delegated.` With `--json`, the report adds `blocked_by`, a list of IDs and reasons. A missing or empty prerequisite list does not block. Without the Logbook, it stops and points to `--unrecorded`. It then computes the machine name: `NAUTILUS_MACHINE` when it is set, else the lowercased host name. The name must match the Logbook's rule: lowercase letters, digits, dots, and hyphens, starting with a letter or digit, with at most 63 characters. Otherwise it stops with exit code 1 and a message that names the value and `NAUTILUS_MACHINE`, before any Logbook write.
3. With `--unrecorded`, it reads approval from the temporary documents' frontmatter instead. It does not check prerequisites. It stops if the folder is missing, a document is not approved, or the folder or a document is unsafe. Because `/tmp` can be shared, it rejects links and entries owned by another user.
4. Resolves the target repository's local path through Charts, or from `--repo-path` when Charts is unavailable or has no usable path. It reads the target repository's `origin` remote with `git remote get-url origin`. Charts does not store an owner-given path, so the owner gives it again with each delegation. The prompt depends on whether the remote exists; see [Delegation prompt](#delegation-prompt).
5. When `origin` exists, it checks for the exact remote branch with `git ls-remote --exit-code --heads origin refs/heads/<base>`. When the branch exists, it fetches only that branch into `origin/<base>`, then uses that ref for the constitution check and for a new worktree. When the branch does not exist, or there is no `origin`, it uses the base as given without a warning. A different lookup or fetch failure, including a timeout, stops before the claim and any Herdr call. The error names the repository, base, and Git error. The base as given stays the report's base and the merge request target.
6. For a recorded change, it claims the change for this machine with `logbook claim <change-id> --machine <name>` before any Herdr call ([ADR 0009](adr/0009-a-pushed-logbook-commit-claims-a-change.md)). With a recordable `origin` remote, the claim also records `--remote` and `--branch`; it removes credentials from the remote first. If a recorded remote or branch differs, it stops before the claim and names both values. When this machine already holds the claim without a remote, for example from the watcher for a change queued without one, it claims again without new fields and records the remote after it. A resume on the claiming machine claims again, which changes nothing. When another machine holds the claim, it stops with exit code 1 and the Logbook's message, which names that machine, for example `cannot claim NBR-0006: it is claimed by laptop-2. Nothing was delegated.` Nothing is created. Any other claim failure also stops before Herdr and shows the Logbook error. A sync warning is shown, and delegation continues. A later stop keeps the claim. A repository without `origin`, or an origin the Logbook cannot record, claims with the machine name only; delegation continues with a warning when the origin cannot be recorded. An unrecorded change runs no claim.
7. Prepares the agent pane, which looks for an existing Herdr worktree for the branch:
   - **None**: creates a worktree-backed workspace from the base, prepares the requested agent in its first pane, waits until the agent is ready, and sends the delegation prompt.
   - **Exists, agent working or blocked**: stops and reports the workspace and agent status. It never starts a second agent.
   - **Exists, agent idle, done, or missing**: stops unless `--resume` is given. The skill asks the owner before adding it. With `--resume`, it keeps the agent already in the worktree and sends the resume prompt. It stops if `--harness-type` names a different agent, or if Herdr does not name the worktree's agent as one it knows and `--harness-type` is not given. A worktree without an agent is reopened and prepared like a new one.
8. Renders the prompt for the agent pane's mode and harness type, and sends it through the agent pane.
9. Prints the workspace, worktree, branch, agent, and agent status.

Inside the helm, the agent pane (`src/stations/helm/agent-pane.ts`) holds the Herdr side of a delegation behind two steps. `prepare` finds or creates the worktree and its pane, applies the resume rules, and gets the agent ready. `send` sends the prompt and reads the final status. Each returns a failure with its message and report details instead of stopping, and `delegate` turns it into the report. It is the only helm file that runs `herdr`. Its tests run against an in-memory Herdr, and the `delegate` tests use a fake agent pane.

To prepare the agent in a new pane, the agent pane polls the pane and answers what it shows, as [The harness picker](herdr-setup.md#the-harness-picker) in the Herdr setup lists.

The started agent's name always meets Herdr's rule (a lowercase letter first, then lowercase letters, digits, `-`, or `_`, 1 to 32 characters). A recorded change's agent is named after its change ID in lowercase. An unrecorded change's agent joins the repository ID and the slug with `_`, gets the prefix `u_` when that starts with a digit, and when it is longer than 32 characters keeps its first 25 characters followed by `_` and the first 6 hexadecimal characters of the SHA-256 hash of the change ID. In rare cases a cut name equals the name of another change; Herdr then refuses the second start, and `delegate` reports its error. Here, `blocked` means that a prerequisite is not done. It is not the Herdr agent status `blocked`.

### Prompt sending

A blocked agent, such as Claude asking whether to trust the new folder, stops the command before the prompt is sent. [docs/herdr-setup.md](herdr-setup.md) explains the Herdr setups and how to add an agent.

If no agent becomes ready within the timeout, `delegate` stops and reports the workspace so the owner can check it.

Before each send attempt, the agent pane checks that the expected agent is in the pane's foreground. Herdr can refuse a prompt before queuing it if it exceeds the terminal's 1,024-byte line-input limit. In that case, the agent pane waits and retries within the existing timeout while the same agent stays idle and in the foreground. It stops on other send failures. It never resends a prompt Herdr accepted.

The worktree and the agent's state in Herdr are the run record. The Bridge stores no run data.

### Delegation prompt

[`src/stations/helm/delegate-prompt.md`](../src/stations/helm/delegate-prompt.md) holds the wording of the delegation prompt and the resume prompt. They share one `# Prompt` section; the `# Opening: delegate` and `# Opening: resume` sections hold the opening lines that differ, and `delegate` fills in the opening for the mode and "the tasks" or "the remaining tasks". `delegate` also fills in the worktree, branch, base, and the recorded change ID. For recorded changes, the prompts tell the agent to read the specification, plan, and task list with `logbook show <change-id> --document <kind> --json`. Unrecorded prompts still name their temporary file paths.

The recorded prompt tells the agent to stop and ask the owner if any document status is not `approved`. It tells the agent never to change the documents. The prompt approves implementing the change, editing files in the worktree, running the listed checks, and committing locally. It tells the agent to implement the tasks in order, install dependencies, run the checks, and commit without merging. When the target repository has a `CONSTITUTION.md`, in its checkout or at the base, `delegate` fills in the `# Constitution` section: follow it; when the change conflicts with it, adapt the change within the plan deviation limits and report the adaptation as a plan deviation; when it cannot fit, stop and wait for the change owner, push nothing, and open no merge request ([rule V](../CONSTITUTION.md#v-the-target-repositorys-constitution-comes-first)). Without one, the prompt says nothing about a constitution. It sets the **Plan deviation** limits and when to stop and ask the owner, and asks for a final report with a "Deviations from the plan" section.

For a recorded change, the prompt follows the target repository's commit rules when it has them. Otherwise, it uses `<emoji> <type>(<change-id>): <subject>`, followed by an empty line, a body of one to three lines that says what changed, and why when the header does not make it clear (each body line is 72 characters or fewer), another empty line, and the `Task:` trailers. Code review fixes and plan deviations use the same layout, and a fix commit's body says which finding it fixes. Every commit names at least one task and ends with one `Task: <task-id>` trailer for each task it touches. A code review fix names the task whose code it fixes, and a plan deviation names the task it belongs to. Unrecorded changes remain unchanged: their prompt says to follow the target repository's commit rules.

The end of the prompt depends on the implementation agent. The template keeps it in a `# Review: <agent>` section for each agent, and `delegate` fills in the section for the agent that gets the prompt. A resume uses the worktree's agent.

- **Claude**: a code review after the last task, with `/code-review` and a sub-agent that checks the branch against the approved specification and plan. For a recorded change, the review reads them with the same `logbook show --document` commands. The prompt states this in plain text, without a reference to the Bridge, so an agent without the Bridge can follow it.
- **Pi**: no code review yet. The prompt warns that code review is not automated. It names the specification file for an unrecorded change and gives the `logbook show` command for a recorded change.

Both sections end with the next step for the change owner, which `delegate` fills in:

- A recorded change with a recorded branch: “After the merge, a running watcher marks the change done; without one, run `npm run bridge -- watch --once`.” See [Watch](#watch) and [Once](#once).
- A recorded change without a recorded branch, because the repository has no `origin` or one the Logbook cannot record: after the merge, mark the change done with the Logbook's `logbook-status` skill.
- An unrecorded change: it is not in the Logbook, so there is nothing to mark done.

The prompt ends with the merge request step. The template keeps it in two sections, `# Merge request` and `# Merge request: no remote`, and `delegate` fills in the one that matches the target repository. With an `origin` remote, the agent pushes its branch and opens a draft merge request into the base when every check passes and no code review finding is open, and adds its link to the report. A new merge request gets the label `nautilus`, so agent merge requests can be told apart on the host. The agent first makes sure the label exists: `gh label create nautilus --description "Opened by a Nautilus agent" --force` on `github.com`, and on every other host `glab label create --name nautilus` when `glab label list` does not show it. A failure to create the label or open the merge request stops the agent. A resumed agent that finds an existing merge request only pushes. `delegate` fills in its title, `<change-id>: <specification title>`, or the specification title alone for an unrecorded change. Without an `origin` remote, the agent pushes nothing and says so in the report; delegation still runs.

The resume prompt starts: “Continue `tasks.md`, and check `git log` for the tasks already started. The `Task:` trailers name them when the commits have them; check that the last task named is finished before you move on.” For Claude, it runs the code review when all tasks are committed and the review has not run.

## Watch

```bash
npm run -s bridge -- watch [--interval <seconds>] [--max-agents <n>]
npm run -s bridge -- watch --once
```

`bridge watch` is the watcher's merge request part ([ADR 0010](adr/0010-the-watcher-tracks-merge-requests-and-marks-changes-done.md)). The change owner runs it in a Herdr pane on each machine. It runs in the foreground until it is interrupted or stops on an error; with `--once`, it runs one poll without delegation and stops, see [Once](#once). It polls once at start and then every interval: 300 seconds by default, at least 60. `--max-agents` sets how many changes this machine may hold at once: 3 by default, at least 1. Another option, an interval that is not a whole number or is below 60, or a `--max-agents` value that is not a whole number of at least 1, is a usage error with exit code 2. After the merge request part, it delegates ready [queued changes](#queue) with a claim; see [Delegation](#delegation).

### Start checks

Before the first poll, it checks, in this order: the machine name is valid, as [What `delegate` does](#what-delegate-does) describes; the Logbook is available; `gh auth status` or `glab auth status` succeeds; `herdr workspace list` answers; the state directory `${XDG_STATE_HOME:-~/.local/state}/nautilus-bridge/` can be created and today's `watch-YYYY-MM-DD.log` opened for appending; and the lock can be taken. On the first failure, it prints the reason, writes nothing to the Logbook, removes nothing, and exits with code 1. When `gh` and `glab` both fail, the message names both tools and the first line of each failure. When only one fails, the watcher starts and logs one warning, right after the start line and any lock takeover line, that names the missing tool, the first line of its failure, and the hosts whose changes it skips until it restarts: `github.com` for `gh`, and every other host for `glab`.

### Lock

One watcher runs per machine. The lock is `watch.lock` in the state directory and holds the watcher's process ID. When it names a live process, a second watcher exits with code 1 and names that process ID. When that process no longer runs, the new watcher takes the lock over and logs it. The watcher removes its lock on every exit it controls.

### Poll

Each poll reads `logbook list --json`. For every change whose `spec.md` is `approved` and records a branch, it runs the refresh in `src/stations/radio/refresh.ts`: it records a new or changed link and status, and marks the change `done` when the merge request is merged and the plan and task list are approved. Every machine's watcher refreshes every such change, not only changes with a worktree on its own machine. A closed merge request is recorded and logged; the change keeps its status, and nothing is cleaned up. It asks no further question before it marks a merged change `done`.

For each change, the refresh:

1. Lists merge requests from the recorded branch on the host of the recorded remote: `gh pr list --repo <host>/<owner>/<repo> --head <branch> --state all --json url,state,isDraft,createdAt,isCrossRepository` for `github.com`, and `glab mr list --repo https://<host>/<path> --source-branch <branch> --all --output json` for every other host. It ignores merge requests from a fork's branch of the same name. A failing, missing, or silent `gh` or `glab`, after 60 seconds, or output without a needed field, is an [error](#errors).
2. Takes the newest merge request by creation time. Without one, it changes nothing.
3. Maps its state to `draft`, `open`, `merged`, or `closed`. GitLab's `locked` counts as `closed`.
4. When the link or status changes, records them with `logbook record <change-id> --merge-request <url> --merge-request-status <status>`. When a merged merge request has an approved specification, plan, and task list, it then runs `logbook done <change-id>`. It runs `done` even when the recorded link and status are unchanged. Before `done`, it reads the change again with `logbook show` and counts a change that is already `done`, for example marked by another machine, as unchanged, because `logbook done` refuses it. If `done` fails after `record` succeeds, the watcher stops on the error, and the next run tries `done` again.

A change delegated before the Bridge recorded its branch has no branch. Delegate it again so the Bridge can record the branch with `logbook record`.

### Cleanup

Then, for every change that is `done`, records a branch, and records the merge request status `merged`, including changes done before the watcher started or marked done on another machine, it looks for the change's worktree on its own machine:

1. **Repository.** It runs `charts show <repository> --json` and uses `local_path` when `local_path_status` is `ok`. When Charts does not list the repository (`unknown entry ID`), it logs `skipped: Charts does not list <repository>` once and leaves the change's worktree, workspace, and branch; any other Charts failure stops the watcher. When Charts lists the repository without an `ok` path, or Charts is unavailable, it uses an open Herdr workspace whose linked worktree is on the recorded branch. When neither finds the worktree, the change is not on this machine; nothing happens and nothing is logged.
2. **Worktree.** It takes the entry of `herdr worktree list --cwd <repository>` on the recorded branch. When the branch is checked out in the source checkout, it logs that once and leaves it. The source checkout is never removed.
3. **Keep checks.** It keeps the worktree, the workspace, and the branch, and logs the reason once, when `git status --porcelain --untracked-files=all` shows uncommitted changes or untracked files, or when `git rev-list --count <head>..HEAD` counts local commits that the merge request's head commit does not contain. It asks the host for the head commit (`headRefOid` from `gh`, `sha` from `glab`) and target branch (`baseRefName` from `gh`, `target_branch` from `glab`). It fetches the head commit with `git fetch origin <sha>` when the worktree lacks it. When that fetch fails, it keeps the worktree. It also keeps it when the host shows no merge request for the branch, or when the newest one is no longer merged.
4. **Remove.** Otherwise it opens the worktree's Herdr workspace when none is open, runs `herdr worktree remove --workspace <id>` without `--force`, deletes the local branch with `git branch -D`, and logs `cleaned up <path>`. It then fetches the merge request's target branch from `origin` with `git fetch origin refs/heads/<base>:refs/remotes/origin/<base>`. It checks whether the host still has the merged branch with `git ls-remote --exit-code --heads origin <branch>`. When that command exits with code 2, it deletes only `refs/remotes/origin/<branch>` with `git update-ref -d`. When it exits with code 0, it keeps the ref and logs nothing. A fetch failure or an `ls-remote` exit code other than 0 or 2, including a timeout, stops the watcher, removes its lock, and exits with code 1. Successful fetch and check calls add no log lines. `-D` is safe here, because the keep check proved that the merge request's head contains every commit, and a squash merge would make `-d` refuse.

### Delegation

After refresh and cleanup, the watcher delegates ready queued changes ([ADR 0009](adr/0009-a-pushed-logbook-commit-claims-a-change.md)). It reads only the Logbook. Before each delegation, the helm fetches `origin/<base>` when that remote branch exists. After cleanup, the watcher fetches the merge request's target branch and removes its remote-tracking ref when the host no longer has it. Keeping the local base branch up to date stays the change owner's job.

1. **Held changes.** A change this machine holds is claimed by this machine, is not `done` or `abandoned`, and has no `merged` or `closed` merge request. The watcher delegates only while it holds fewer than `--max-agents`.
2. **Ready changes.** From `logbook list --json`, a change is ready when it is queued; its `spec.md`, `plan.md`, and `tasks.md` are approved; it is not `done` or `abandoned`; it is not claimed; it records a branch and a harness type; and no prerequisite blocks it, by the shared rule of `delegate`. A queued change without a harness type is not ready until it is queued again.
3. **Order.** Ready changes go oldest first, by the `approved` date of `tasks.md`, then by change ID. `logbook list --json` has no approval dates, so the watcher reads each ready change's task list with `logbook show <change-id> --document tasks --json`. A task list without a date goes last.
4. **Repository and base.** When Charts does not list the repository (`unknown entry ID: <repository>`), it does not claim the change and logs `skipped: Charts does not list <repository>` once. It uses the Charts `local_path` when its status is `ok`. When Charts is unavailable or lists the repository without an `ok` path, it does not claim the change and logs `skipped: the repository <repository> has no local path on this machine` once. The base is the Charts default branch, else the repository's `origin/HEAD`, else `main`. The helm fetches the base from `origin` as part of each delegation when that remote branch exists.
5. **Harness.** It checks that the harness type's command, `pi` or `claude`, is found on the watcher's `PATH` with `command -v`. It checks again on every poll, so a harness installed while the watcher runs is used from the next poll. When the command is missing, it does not claim the change, logs `skipped: <harness type> is not installed on this machine` once, and tries the next change; the skipped change does not count toward `--max-agents`. The check uses the watcher's `PATH`, which can differ from the `PATH` of the agent's Herdr pane.
6. **Claim.** It runs `logbook claim <change-id> --machine <name>`, with `--remote` and `--branch` as recorded. When another machine holds the change, the push is rejected, or the remote cannot be reached, it starts nothing, logs `not claimed: <the Logbook's reason>` once per change and reason, and tries the next change. This is the one Logbook failure that does not stop the watcher.
7. **Delegate.** It delegates as `bridge delegate` would, with the recorded branch, the base, and the recorded harness type, which claims again without a change, and logs `delegated <branch> with harness type <harness-type>`. When the delegation fails after the claim, for example because the base fetch fails, Herdr cannot create the worktree, or the agent does not start, it logs the error, keeps the claim, removes its lock, and exits with code 1. The change owner resumes with `bridge delegate <change-id> --resume`, or releases the claim with the Logbook.

A delegation waits for its agent, up to 120 seconds, so a poll that delegates several changes takes longer; the next interval starts after the poll ends.

**Stale claims.** For each change this machine holds without a merge request link, the watcher keeps the time it first saw the claim in `claims-seen.json` in the state directory, so the time survives a restart. When the claim is 24 hours old, it logs `claimed for 24 h without a merge request` once. It drops the entries of changes it no longer holds or that have a link, and never checks another machine's claims.

### Once

`bridge watch --once` runs the refresh of one poll and stops. It repairs a stale status at once, for example for a merge request merged while no watcher ran, or while the watcher had stopped on an error. It never claims or delegates a change and does not check stale claims. `--once` with `--interval` or `--max-agents` is a usage error with exit code 2.

It runs the [start checks](#start-checks), but does not need Herdr: when `herdr workspace list` does not answer, it still runs. It refreshes without the [lock](#lock), so that the viewer and a new watcher do not take it for a running watcher, and it leaves `watch.log` to the watcher. It cleans up this machine's done changes, as [Cleanup](#cleanup) describes, only when Herdr answers; otherwise it logs `cleanup skipped: herdr does not answer: <reason>`. When there are done changes to clean up, it tries to take the lock right before the cleanup and removes it right after. When a live watcher holds the lock, it leaves the lock file as it is and logs `cleanup skipped: the running watcher with process ID <process ID> does the cleanup`; any other lock failure stops it as an [error](#errors).

It writes the same event lines as a poll, in its output and in the daily log, starting with `started once, machine <name>, process ID <process ID>` and ending with `stopped`. It exits with code 0 when the poll succeeds, also when it only notes a data problem that the watcher skips, and with code 1 when a start check, a refresh, or a cleanup fails; see [Errors](#errors). An interrupt before the poll ends logs `stopped before the poll ended` and exits with code 1, because some changes were not refreshed. A refresh next to a running watcher is safe: the refresh writes only what changed, and the Logbook pulls before and pushes after each write ([ADR 0009](adr/0009-a-pushed-logbook-commit-claims-a-change.md)).

### Errors

The watcher stops on any failure of `gh`, `glab`, a Logbook command, Charts, `herdr`, or `git` while it runs, including a timeout, a lost login, and a failed write to a daily log: it logs the error, removes its lock, and exits with code 1. A repository that Charts does not list is not such a failure: cleanup skips its changes, and delegation skips the change without a claim. Both steps log `skipped: Charts does not list <repository>` once. Every other Charts failure stops the watcher. A harness that is not installed is not a failure either: delegation skips the change without a claim and logs `skipped: <harness type> is not installed on this machine` once. It logs a Logbook sync warning and goes on. A refused claim is logged, not an error; a failed delegation after a claim stops the watcher and keeps the claim. It skips, without a line, every change whose host needs a tool that failed the start check: it neither refreshes nor cleans up that change and keeps its worktree, workspace, and branch. Logging in to that tool takes effect after a restart. It logs a change whose recorded remote has an unknown form once, and skips that change until its remote changes. SIGINT or SIGTERM ends the current step or abandons the rest of the poll, logs `stopped`, removes its lock, and exits with code 0.

### Log

Each event is one line, `<UTC time, ISO 8601, seconds> <change ID or "watch"> <text>`, for example `2026-11-17T10:05:00Z NBR-0023 merged https://github.com/o/r/pull/7, marked done`. The watcher prints each line in its pane and appends it to `watch-YYYY-MM-DD.log` in the state directory. The file date comes from the UTC date of the line's timestamp. The events are the start with the interval, machine name, and agent limit; a lock takeover; a new or changed merge request link or status; done; closed; cleaned up; kept with the reason; skipped; not claimed; delegated; a claim without a merge request for 24 hours; warning; error; and stopped. An unchanged change logs nothing, and a kept or skipped reason is logged again only after it changes.

At start, and before the first event on a new UTC day, the watcher deletes daily log files older than the last 14 UTC days, today included. It deletes no other file. A failed deletion adds a warning and does not stop the watcher. When it first starts after this update, it renames `watch.log` to the daily filename for its last timestamped line, or for its modification date when no line has a timestamp. If that filename already exists or the rename fails, it keeps `watch.log` and logs a warning. A renamed file is removed by the same retention rule.

## View

```bash
npm run bridge -- view [--no-watch] [--interval <seconds>] [--max-agents <n>]
```

`bridge view` opens a read-only viewer of the changes. It needs an interactive terminal and exits with code 2 otherwise. The options `--interval` and `--max-agents` use the same value rules as [`bridge watch`](#watch). `--no-watch` cannot be used with either option. Unknown options and invalid values are usage errors with exit code 2. `-h` and `--help` show the view options.

### Startup checks

The viewer needs the Logbook and at least one volume. Before it draws the screen:

- Without the Logbook, found as in [Finding them](#finding-them), it prints `The Logbook was not found at <logbook>.` and exits with code 1.
- It runs `logbook check --json` once. When a warning says no volume is registered, it prints ``The Logbook has no volume. Create one with `logbook init <name>`.`` and exits with code 1.

Other warnings and errors in the Logbook's content do not stop it. If `check` cannot run, the viewer starts and the refresh shows any `list` errors. After these startup checks pass, the viewer starts `bridge watch` as a silent, detached child unless `--no-watch` is set or a live `watch.lock` already exists. The detached child does not receive the viewer terminal's SIGHUP. The viewer itself writes nothing to the Logbook, Charts, or a target repository. It does not stop a watcher that it did not start. If the watcher it starts cannot start or stops with an error, the viewer stays open and shows the reason on the log screen. The viewer does not restart a failed watcher.

### Panels and layouts

The viewer draws its screen in bordered panels. A panel has a rounded border, a title in its top border, content clipped to its inside, and a focused state. The panel layer in `src/stations/viewer/panels.ts` knows nothing about changes, so later changes can add panels and bind actions to them. The viewer itself stays read-only.

- **Split layout**, at 100 columns or more, laid out like lazygit:
  - the **changes panel**, top left;
  - the **details panel**, bottom left, which shows the selected change;
  - the **document panel**, on the right, which shows the selected change's document.

  The left column is a third of the width, rounded down, and at least 44 columns. The details panel fits its content. When the terminal is too short, the details panel shrinks first, and the changes panel keeps at least three rows. The last screen line is the help line.
- **Single layout**, below 100 columns: the list, reader, and watcher log are full-width screens. `Enter` opens the reader. `l` opens today's watcher log. `Esc` or `q` returns from the reader to the list. The log screen returns to the screen that opened it with `Esc` or `l`. From 40 to 59 columns, a list row shows only the change ID and its markers. Below 40 columns, the list shows `Pane too narrow` until the terminal is resized.

The layout follows the width on every resize and keeps the selection.

### The changes panel

The changes panel shows the recorded changes from `logbook list --json`, grouped by repository and sorted by change ID. A repository header reads `<repository> · <volume>` when the Logbook gives the volume, with one header for each volume that holds the repository's changes. Below them, a section `Unrecorded` lists the [unrecorded changes](#unrecorded-changes) in `<temporary folder>/nautilus-bridge/`, sorted by repository ID and slug. An unrecorded row shows `<repository-id>/<slug>`, and its statuses come from the frontmatter of `spec.md`, `plan.md`, and `tasks.md`, or `missing` for an absent document. Like `delegate`, the viewer hides a whole unrecorded change when its folders or documents are unsafe: links, or entries of another user. Repository and `Unrecorded` headers are bold and dimmed, and the selected row is in reverse video.

A row shows one marker each for `spec`, `plan`, and `tasks`, in that order: `○` draft, `●` approved, `✓` done, `✗` abandoned, `·` missing, and `?` for any other status. With colour, draft is yellow, approved green, done blue, and abandoned and missing are dimmed.

The row rules follow the screen width. From 60 columns, a row shows the change ID, slug, ticket, and markers. A recorded row ends with `mr=<status>`, the merge request status from `logbook list --json`, or `mr=-` without one; unrecorded rows have no such badge. A recorded open change with blocking prerequisites shows `blocked` before `mr=<status>`. After `blocked`, a queued, unclaimed open change shows `queued`, and a claimed open change shows `@<machine>`. Done and abandoned changes and unrecorded changes have none of these badges. A row that does not fit the changes panel of the split layout leaves out its slug and ticket and keeps its markers and badges. In the single layout, a row that does not fit puts its markers and badges on lines of their own. From 40 to 59 columns, a row shows only the change ID and its markers.

The panel shows open changes by default: changes whose `spec.md` is not `done` or `abandoned`. Press `a` to show all changes. Press `/` to filter by change ID, slug, repository, ticket, or volume; for an unrecorded change, the filter matches its repository ID and slug. The filter ignores letter case. Press `Enter` to keep the filter or `Esc` to clear it. While the filter is edited, keys type into it. The title shows the mode and the number of visible changes, for example `Changes (open, 12)`, followed by ` /<filter>` while a filter is set.

### The details panel

The details panel shows the selected change, one fact per line, and leaves out facts that are not set:

- the change ID, or `<repository-id>/<slug>` for an unrecorded change, and the slug;
- the repository, the volume for a recorded change, and the ticket;
- the status of `spec`, `plan`, and `tasks` in words;
- for a recorded change, the merge request status, the merge request link, the branch, and the remote, from `merge_request_status`, `merge_request`, `branch`, and `remote` in `logbook list --json`;
- one `Blocked by <id> (<reason>)` line for each blocking prerequisite of an open recorded change, in order. The lines disappear after a refresh when no prerequisites block.
- below them, for an open recorded change, `Queued: branch <branch>, harness type <harness-type>` when it is queued and unclaimed, or `Claimed by <machine>, branch <branch>` when it is claimed.

Lines wrap to the panel width. With no selected change, the panel shows `No change selected`. In the single layout, the reader shows these lines above the document, inside its panel.

### The document panel

The document panel shows `spec.md`, `plan.md`, or `tasks.md` of the selected change. It renders Markdown headings, emphasis, inline code, code blocks, lists, task boxes, tables, blockquotes, rules, and links. Frontmatter stays raw and dimmed. A Mermaid fence is drawn as Unicode box art. A legend names nodes assigned to `classDef` classes; `new`, `changed`, and `removed` are colored when color is available. If a diagram type is unsupported, the source does not parse, or the renderer fails, the panel shows a short reason and the source as code. Other code blocks stay code. For a recorded change, it reads text with `logbook show <change-id> --document <kind> --json`; a failed read appears as an error in the panel. For an unrecorded change, it reads the document from the temporary folder; a missing file shows `<document>.md does not exist yet`. Prose and tables wrap to the panel width; code and diagrams do not. In the split layout, all code and diagrams share one pan offset. The title names the three documents and marks the current one, for example `[spec] plan tasks`. In the single layout, the reader's title starts with the change, for example `demo/NBR-0001-first · [spec] plan tasks`.

In the split layout, the document follows the selection: moving the selection reads the newly selected change's document of the same kind, scrolled to the top. Reads are not cancelled, but only the latest selection's document is shown; a read that finishes after the selection has moved on is dropped. In the single layout, `Enter` opens `spec.md` first.

### Watcher log screen

Press `l` outside filter editing in the list or reader to open this machine's log for the current UTC day. The screen reads `watch-YYYY-MM-DD.log` from the state directory, whether the viewer started the watcher or `--no-watch` is set. It uses the reader's panel, colors, help line, wrapping, and scroll keys. It shows `No watcher log for <date> yet.` when the file is absent. If the viewer's watcher stops on an error, the screen shows the reason above the log lines. While the view is at the end, refresh keeps it at the end when new lines arrive. When it is scrolled up, refresh keeps that position and clamps it if the file gets shorter. The screen switches to the new day's file after UTC midnight. Press `Esc` or `l` to return to the screen that opened the log.

### Focus and keys

In the split layout, the changes panel has focus when the viewer starts. The focused panel's border is green and bold, and the help line shows the keys for the focused panel.

| Keys | Where | Action |
| --- | --- | --- |
| `↑`/`↓`, `k`/`j` | Changes panel, list | Move the selection, also across the `Unrecorded` section |
| `a`, `/` | Changes panel, list | Toggle open and all changes; edit the filter |
| `Tab`, `Enter` | Split layout, changes panel | Focus the document panel |
| `l` | List or reader, outside filter editing | Open today's watcher log |
| `Enter` | Single layout, list | Open the reader |
| `Shift-Tab`, `h`, `Esc`, `q` | Split layout, document panel | Focus the changes panel |
| `Esc`, `q` | Single layout, reader | Return to the list |
| `Esc`, `l` | Watcher log | Return to the screen that opened the log |
| `↑`/`↓`, `k`/`j`, `PgUp`/`PgDn`, `g`, `G` | Watcher log | Scroll the log |
| `q` | Watcher log | Quit the viewer |
| `q` | Changes panel, list | Quit |
| `1`, `2`, `3` | Both panels in the split layout; the reader | Show `spec.md`, `plan.md`, or `tasks.md` |
| `[`, `]` | Both panels in the split layout; the reader | Cycle through spec, plan, and tasks |
| `↑`/`↓`, `k`/`j`, `PgUp`/`PgDn`, `g`, `G` | Document panel, reader | Scroll |
| `←`, `→` | Document panel, reader | Pan code blocks and diagrams by about half the panel width |
| `r` | Document panel, reader | Switch between the rendered view and the raw Markdown view |

### Refresh and colour

The viewer refreshes every 2 seconds without blocking the keys. It keeps the selection by change ID, re-reads the shown document, and keeps the document's scroll position and pan offset when its text does not change. The help line always shows the watcher state: `watcher on` means a live watcher runs on this machine; `watcher off` means none runs; `watcher stopped on error` means the viewer's watcher failed or stopped unexpectedly; and `stopping watcher…` means the viewer waits for its watcher to exit. On `q`, Ctrl-C, SIGTERM, or SIGHUP, the viewer sends SIGTERM only to a watcher it started, shows `stopping watcher…`, and waits for that child to exit before it restores the terminal. It ignores more quit keys and signals while it waits. The pan offset resets when the viewer switches to another document or change. When `logbook list` fails or returns invalid JSON, the viewer keeps the last recorded changes, shows the error, and tries again on the next refresh. Unrecorded changes are still shown.

`NO_COLOR` disables colours and text styles. The rendered view still shows its indents, bullets, task boxes, tables, diagrams, blockquote bars, and class legend. Borders and markers stay, and the focused panel shows `*` before its title. The raw/rendered view choice stays set across documents and changes until `r` is pressed again. The viewer itself writes no files; the watcher writes its daily log. If a hard kill leaves the terminal in raw mode, run `reset` to restore it.

The Bridge viewer is the only change viewer; see [ADR 0004](adr/0004-the-change-viewer-lives-in-the-bridge.md).

## Not in version 1

- Code review for a Pi implementation agent.
- Moving an unrecorded change into the Logbook, or resuming one after a restart.
- Progress tracking, Beads, or run records.
- A shared `nautilus` command.
- Merging, approving, or marking a merge request ready. The change owner does this on the host.
- GitHub Enterprise and hosts other than GitHub and GitLab.
- Setting a change to `abandoned` when its merge request is closed.
- Refreshing merge requests from the viewer.
- Running the watcher outside Herdr.
- Tracking the merge request of an unrecorded change. Its agent still opens one and reports its link.

## Open points

- How a Pi implementation agent reviews its own branch.
- The Logbook could report uncommitted document edits through `logbook show --json`; `delegate` no longer checks for them.
