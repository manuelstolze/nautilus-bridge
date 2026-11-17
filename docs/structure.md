# Bridge structure

The Bridge is where work is ordered. It guides a change from the first idea to a delegated implementation: it drafts the specification and plan with the change owner, drafts the task list, and delegates the approved change to one agent in a separate worktree. Any coding agent can run the Bridge, for example Pi or Claude.

The Bridge owns the process. The documents and their format belong to `nautilus-logbook`. An [unrecorded change](#unrecorded-changes) is the exception: its documents stay in a temporary folder.

## Stages

| Stage | Skill | Result |
| --- | --- | --- |
| Specify and plan | `bridge-specify` | Approved `spec.md` and `plan.md` in the Logbook. |
| Tasks | `bridge-tasks` | Approved `tasks.md` in the Logbook. |
| Delegate | `bridge-delegate` | One agent implementing the change in a Herdr worktree of the target repository. |

The implementation agent ends with a **Code review**, when it is Claude, and can open a draft **Merge request**, as the [delegation prompt](#delegation-prompt) sets out. After the merge, the change owner marks a recorded change done, usually with [`bridge merge-request`](#merge-request).

## Layout

```
nautilus-bridge/
├── .agents/skills/
│   ├── bridge-specify/SKILL.md
│   ├── bridge-tasks/SKILL.md
│   ├── bridge-delegate/SKILL.md
│   ├── bridge-charts/SKILL.md
│   └── engineering/             # grilling, domain modeling, and related skills
├── docs/herdr-setup.md          # Herdr and agent picker setup
├── src/
│   ├── shared/
│   │   ├── frontmatter.ts
│   │   ├── json.ts
│   │   ├── modules.ts
│   │   ├── paths.ts
│   │   └── types.ts
│   └── stations/
│       ├── helm/
│       │   ├── delegate-prompt.md
│       │   └── helm.ts
│       ├── radio/
│       │   └── merge-request.ts
│       └── viewer/
│           └── view.ts
├── scripts/
│   ├── bridge.ts                # command entry
│   └── start-agent.sh           # agent picker
├── templates/herdr-plus-worktree.toml
├── tests/
│   ├── fixtures/pane-read-picker.txt
│   ├── shared/import-rules.test.ts
│   └── stations/
│       ├── helm/
│       │   ├── bridge.test.ts
│       │   └── start-agent.test.ts
│       ├── radio/merge-request.test.ts
│       └── viewer/view.test.ts
├── GLOSSARY.md
└── package.json
```

The tooling follows the setup of the other modules: TypeScript, Node 26 or later, ES modules, `tsx`, `tsc --noEmit`, and `node:test`. See the [Toolchain section](overview.md#toolchain) for the shared versions. `npm run check` runs the type check and the tests.

## Stations

| Station | Code folder | Commands | Skills |
| --- | --- | --- | --- |
| Chart table | No code folder | None | `bridge-specify`, `bridge-tasks`, `bridge-charts` |
| Helm | `src/stations/helm/` | `delegate` | `bridge-delegate` |
| Watch | No code folder yet | Not built | None yet |
| Radio | `src/stations/radio/` | `merge-request` | None |
| Viewer | `src/stations/viewer/` | `view` | None |

Code used by more than one station lives in `src/shared/`. A station can import shared code and Node modules, but it does not import another station. `scripts/bridge.ts` passes each command to its station. The watcher will go in the watch station when it is built.

## Other modules

### Finding them

The Bridge finds other modules as [Finding modules](overview.md#finding-modules) in the overview describes.

| Module | With it | Without it |
| --- | --- | --- |
| `nautilus-logbook` | The Bridge records change documents, IDs, and approvals. | Each skill asks the owner to confirm an [unrecorded change](#unrecorded-changes). Without confirmation, it stops. `delegate` without `--unrecorded` stops and points to `--unrecorded`. |
| `nautilus-charts` | The Bridge uses the repository ID, key, local path, and default branch in the Charts entry. [`bridge-specify`](../.agents/skills/bridge-specify/SKILL.md) holds the steps for a missing entry, key, or local path. | A direct `bridge-charts` request stops without a change. `bridge-specify` asks the owner for the repository ID, local path, and key, and continues without registration. |
| `nautilus-library` | The Bridge looks up related knowledge on all shelves and offers to draft knowledge found while specifying. | The Bridge skips the knowledge lookup and the offer, and says so once. |

### Calling them

The Bridge reaches other modules only through their commands, with text in and out and no path into their store, except for the temporary Logbook file access that [rule III of the constitution](../CONSTITUTION.md#iii-other-modules-stay-optional) lists until the Bridge switches to the Logbook's commands ([ADR 0006](adr/0006-modules-reach-each-other-only-through-their-commands.md)). Within that access:

- The [viewer](#view) reads Logbook documents only inside the Logbook folder.
- When `delegate` or `merge-request` writes a recorded change's `spec.md`, it runs `logbook check --json` before and after the write, stops only on an error the write added, and commits only that `spec.md`.

The Bridge adds Charts entries only through `bridge-charts` and `charts add`; [`bridge-specify`](../.agents/skills/bridge-specify/SKILL.md) holds the steps for a missing repository, key, or local path.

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

`changes/` in the Logbook is a separate Git repository that the Logbook ignores. Every approval of a recorded change is committed there with `git -C "$LOGBOOK/changes"` and the fixed message from rule I, so approvals are easy to find in `git log`. For example `📝 docs(logbook): approve NBR-0012 spec and plan`. Small fixes and changes after approval follow the rules in the Logbook's `docs/structure.md`.

Before the skills create a change folder or commit an approval, they run `logbook check --json`. When it warns that `changes/` is missing or is not a Git repository, they stop and give the fix `git init <LOGBOOK>/changes` with the absolute path.

For an unrecorded change, approval sets `status: approved` and `approved: YYYY-MM-DD` in the document's frontmatter. Nothing is committed.

## Specify and plan

The `bridge-specify` skill:

1. Finds the target repository's ID, key, and local path in Charts, or asks the owner for them, and for a recorded change checks the key against the Logbook; [the skill](../.agents/skills/bridge-specify/SKILL.md) holds the conditions.
2. Reads the target repository's instructions, such as `AGENTS.md`, `CONTRIBUTING.md`, and `CONSTITUTION.md`, and the files needed to understand the change. It reads only what the change needs. It checks the specification and plan against the target repository's constitution and stops on a conflict until the change owner resolves it.
3. Looks up related knowledge on all shelves when the Library is available. It searches with `library find` by a topic, a filter such as `--repo` or `--type`, or both, never without them, and reads only the sections it needs with `library show <shelf>/<id> --section`. It shows the owner one info alert about what it searched and read, or that the Library or its shelves are missing.
4. Clarifies the change with the owner using the `grilling` skill until scope, requirements, acceptance criteria, and non-goals are clear. It asks once whether the change has an optional ticket.
5. Gets the next change ID and its folder with `logbook --json next <key> --repo <repository-id> --slug <slug>`, creates the returned `changes/<repository-id>/<change-id>-<slug>/` from the Logbook templates, and drafts `spec.md` and `plan.md` together.
6. Presents both and asks for approval. On approval, it sets both to `approved` with the current date, runs `logbook check`, and commits with the approval message.
7. Only after approval, offers a short list of knowledge found while clarifying that is worth keeping beyond the change. The owner picks entries and confirms the shelf for each. It drafts each with `library add --shelf`, shows an info alert with the drafts, and never approves them; they wait in the Library's review queue. It skips the offer without the Library or without shelves.

For an unrecorded change, it first decides the path as described in [Unrecorded changes](#unrecorded-changes). In step 5, it skips `logbook next` and `logbook check` and writes `spec.md` and `plan.md` with `status: draft` frontmatter to the change's temporary folder. If the folder already exists, it shows the documents' statuses and asks the owner; it never overwrites them. On approval, it sets the frontmatter and does not commit. Step 7 then runs as for a recorded change.

## Tasks

The `bridge-tasks` skill runs after the specification and plan are approved. It drafts `tasks.md` as ordered tasks, each with an observable check, that together cover every acceptance criterion. It presents the list, and on approval sets it to `approved`, runs `logbook check`, and commits with the approval message.

For an unrecorded change, it stops when the temporary folder is missing or when `spec.md` and `plan.md` are not both `approved` in their frontmatter. It writes `tasks.md` in that folder and, on approval, sets its frontmatter without a commit.

## Delegate

The `bridge-delegate` skill agrees the branch, base, and implementation agent with the owner, then runs:

```bash
npm run -s bridge -- delegate <change-id> --branch <branch> --base <ref> [--agent <pi|claude>] [--repo-path <path>] [--resume] [--timeout <seconds>] [--json]
npm run -s bridge -- delegate <repository-id>/<slug> --unrecorded --branch <branch> --base <ref> [--agent <pi|claude>] [--repo-path <path>] [--resume] [--timeout <seconds>] [--json]
```

A recorded change ID has the form `<KEY>-<NNNN>`, such as `NBR-0006`. `--unrecorded` reads an unrecorded change from its temporary folder instead of the Logbook. Without it, `delegate` accepts only a change ID.

### Branch and base

- **Branch**: follows the target repository's branch rules when it has them. Otherwise `<type>/<change-id>-<slug>`, for example `feat/NBR-0012-commit-symbolic-links`, or `<type>/<slug>` for an unrecorded change. The agent proposes the type and the owner confirms it.
- **Base**: the repository's `default-branch` from Charts. Without Charts, the repository's `origin/HEAD`, else `main`. The skill shows it to the owner before running the command.
- **Agent**: `--agent pi` or `--agent claude`, with Pi as the default. The skill asks the owner and shows the agent with the branch and base. Any other value stops the command before anything is created.

### What `delegate` does

```mermaid
flowchart TD
    Start([bridge delegate]) --> Herdr{Inside Herdr?}
    Herdr -->|no| Stop([Stop and report])
    Herdr -->|yes| Flag{--unrecorded?}
    Flag -->|no| Logbook{Logbook found?}
    Logbook -->|no| Stop
    Logbook -->|yes| Committed{All three documents<br/>approved and committed?}
    Flag -->|yes| Folder{Folder exists, all three approved,<br/>no links, owned by the user?}
    Committed -->|no| Stop
    Folder -->|no| Stop
    Committed -->|yes| Path[Resolve repository path<br/>Charts or --repo-path]
    Folder -->|yes| Path
    Path --> Origin{Recorded change<br/>with an origin remote?}
    Origin -->|no| Worktree{Worktree for<br/>the branch?}
    Origin -->|yes| Recorded{remote and branch<br/>in spec.md?}
    Recorded -->|none| Record[Record and commit them]
    Recorded -->|same| Worktree
    Recorded -->|different| Stop
    Record -->|logbook check fails| Stop
    Record --> Worktree
    Worktree -->|none| Create[Create worktree, prepare agent,<br/>send delegation prompt]
    Worktree -->|agent working or blocked| Stop
    Worktree -->|agent idle, done, or missing| Resume{--resume?}
    Resume -->|no| Stop
    Resume -->|yes| Same{--agent names a<br/>different agent?}
    Same -->|yes| Stop
    Same -->|no| Continue[Keep or prepare the agent,<br/>send resume prompt]
    Create --> Print([Print workspace, worktree,<br/>branch, agent, and status])
    Continue --> Print
```

1. Checks that it runs inside Herdr (`HERDR_ENV=1`).
2. Reads the change with `logbook show --json`. It stops unless `spec.md`, `plan.md`, and `tasks.md` are all `approved`. Without the Logbook, it stops and points to `--unrecorded`.
3. Stops if the change folder is outside the Logbook's `changes/` folder. Stops if `changes/` is not the top level of its own Git repository, and names the fix `git init <logbook>/changes` with the absolute path; otherwise Git would use the Logbook repository, which ignores `changes/`. Stops if `git status` in the `changes/` repository shows uncommitted changes in the change folder.

   With `--unrecorded`, steps 2 and 3 are replaced: it makes no Logbook call and no `git status` check. It stops with "The unrecorded change was not found at <folder>. Unrecorded changes do not survive a restart." when the folder is missing, also with `--resume`. It stops with "<name>.md must be approved before delegation." unless `spec.md`, `plan.md`, and `tasks.md` exist with `status: approved` in their frontmatter. Because `/tmp` can be shared, it also stops when a folder or document of the change is a link or belongs to another user.
4. Resolves the target repository's local path through Charts, or from `--repo-path` when Charts is unavailable or has no usable path, and reads its `origin` remote with `git remote get-url origin`. The Logbook does not store an owner-given path, so the owner gives it again with each delegation. The prompt depends on whether the remote exists; see [Delegation prompt](#delegation-prompt).
5. For a recorded change with an `origin` remote, records where its merge request will come from, before any worktree exists:
   - When `spec.md` records no `remote` and `branch`, it writes both into its frontmatter. An `http://` or `https://` remote loses its user information, such as a token, and any other URL loses its password. It runs `logbook check --json` before and after the write. When the write adds an error, it restores `spec.md` and stops; errors the Logbook already had do not count. Otherwise it commits only `spec.md` in `changes/` with `🔗 chore(logbook): record <change-id> branch`.
   - When the recorded values match, it writes nothing.
   - When `spec.md` records a different remote or branch, it stops, names both, and sends no prompt.

   An unrecorded change, or a repository without `origin`, records nothing. An `origin` in a form the Logbook cannot record, such as a local path, an `http://` URL, or an ssh alias without `user@`, records nothing either: `delegate` still sends the merge request prompt and adds a warning to its output.
6. Looks for an existing Herdr worktree for the branch:
   - **None**: creates a worktree-backed workspace from the base, prepares the requested agent in its first pane, waits until the agent is ready, and sends the delegation prompt.
   - **Exists, agent working or blocked**: stops and reports the workspace and agent status. It never starts a second agent.
   - **Exists, agent idle, done, or missing**: stops unless `--resume` is given. The skill asks the owner before adding it. With `--resume`, it keeps the agent already in the worktree and sends the resume prompt. It stops if `--agent` names a different agent, or if Herdr does not name the worktree's agent as one it knows and `--agent` is not given. A worktree without an agent is reopened and prepared like a new one.
7. Prints the workspace, worktree, branch, agent, and agent status.

To prepare the agent in a new pane, `delegate` polls the pane and answers what it shows, as [The agent picker](herdr-setup.md#the-agent-picker) in the Herdr setup lists.

The started agent's name always meets Herdr's rule (a lowercase letter first, then lowercase letters, digits, `-`, or `_`, 1 to 32 characters). A recorded change's agent is named after its change ID in lowercase. An unrecorded change's agent joins the repository ID and the slug with `_`, gets the prefix `u_` when that starts with a digit, and when it is longer than 32 characters keeps its first 25 characters followed by `_` and the first 6 hexadecimal characters of the SHA-256 hash of the change ID. In rare cases a cut name equals the name of another change; Herdr then refuses the second start, and `delegate` reports its error.

### Prompt sending

A blocked agent, such as Claude asking whether to trust the new folder, stops the command before the prompt is sent. [docs/herdr-setup.md](herdr-setup.md) explains the Herdr setups and how to add an agent.

If no agent becomes ready within the timeout, `delegate` stops and reports the workspace so the owner can check it.

Before each send attempt, `delegate` checks that the expected agent is in the pane's foreground. Herdr can refuse a prompt before queuing it if it exceeds the terminal's 1,024-byte line-input limit. In that case, `delegate` waits and retries within the existing timeout while the same agent stays idle and in the foreground. It stops on other send failures. It never resends a prompt Herdr accepted.

The worktree and the agent's state in Herdr are the run record. The Bridge stores no run data.

### Delegation prompt

[`src/stations/helm/delegate-prompt.md`](../src/stations/helm/delegate-prompt.md) holds the wording of the delegation prompt and the resume prompt. `delegate` fills in the worktree, branch, base, and the absolute paths of `spec.md`, `plan.md`, and `tasks.md`.

The prompt approves implementing the change, editing files in the worktree, running the listed checks, and committing locally. It tells the agent to implement the tasks in order, install dependencies, run the checks, commit without merging, and follow the target repository's constitution. It sets the **Plan deviation** limits and when to stop and ask the change owner, and asks for a final report with a "Deviations from the plan" section. The agent never edits the change documents.

For a recorded change, the prompt follows the target repository's commit rules when it has them. Otherwise it uses `<emoji> <type>(<change-id>): <subject>`, as the branch rule does. Every commit names at least one task and ends with one `Task: <task-id>` trailer for each task it touches. A code review fix names the task whose code it fixes, and a plan deviation names the task it belongs to. For an unrecorded change, the prompt says to follow the target repository's commit rules.

The end of the prompt depends on the implementation agent. The template keeps it in a `# Review: <agent>` section for each agent, and `delegate` fills in the section for the agent that gets the prompt. A resume uses the worktree's agent.

- **Claude**: a code review after the last task, with `/code-review` and a sub-agent that checks the branch against `spec.md` and `plan.md`. The prompt states it as plain text, without a reference to the Bridge, so an agent without the Bridge can follow it.
- **Pi**: no code review yet, only a warning that code review is not automated, with the absolute path of `spec.md`.

Both sections end with the next step for the change owner, which `delegate` fills in:

- A recorded change with a recorded branch: after the merge, run `npm run bridge -- merge-request <change-id>`.
- A recorded change without a recorded branch, because the repository has no `origin` or one the Logbook cannot record: after the merge, mark the change done with the Logbook's `logbook-status` skill.
- An unrecorded change: it is not in the Logbook, so there is nothing to mark done.

The prompt ends with the merge request step. The template keeps it in two sections, `# Merge request` and `# Merge request: no remote`, and `delegate` fills in the one that matches the target repository. With an `origin` remote, the agent pushes its branch and opens a draft merge request into the base when every check passes and no code review finding is open, and adds its link to the report. `delegate` fills in its title, `<change-id>: <specification title>`, or the specification title alone for an unrecorded change. Without an `origin` remote, the agent pushes nothing and says so in the report; delegation still runs.

The resume prompt starts: “Continue `tasks.md`, and check `git log` for the tasks already started. The `Task:` trailers name them when the commits have them; check that the last task named is finished before you move on.” For Claude, it runs the code review when all tasks are committed and the review has not run.

## Merge request

```bash
npm run -s bridge -- merge-request [<change-id>] [--json]
```

`bridge merge-request` refreshes the merge request of one recorded change, or, without a change ID, of every change whose `spec.md` is `approved` and records a `branch`. Running it is the change owner's confirmation that a merged change is `done`; it asks no further question. Nothing runs it automatically. See [ADR 0005](adr/0005-the-agent-opens-the-merge-request.md).

For each change, it:

1. Skips the change when `spec.md` has uncommitted edits in `changes/` or records no branch.
2. Lists the merge requests from the recorded branch on the host of the recorded remote: `gh pr list --repo <host>/<owner>/<repo> --head <branch> --state all --json url,state,isDraft,createdAt,isCrossRepository` for `github.com`, and `glab mr list --repo https://<host>/<path> --source-branch <branch> --all --output json` for every other host. It ignores merge requests from a fork's branch of the same name. A failing, missing, or silent `gh` or `glab`, after 60 seconds, or output without a needed field, skips the change.
3. Takes the newest merge request by creation time. Without one, it changes nothing and prints `no merge request`.
4. Maps its state to `draft`, `open`, `merged`, or `closed`. GitLab's `locked` counts as `closed`.
5. Writes `merge-request` and `merge-request-status` into `spec.md` when they differ from the recorded values. When the status is `merged` and `spec.md`, `plan.md`, and `tasks.md` are `approved`, it also sets `spec.md` to `done` and keeps its `approved` date. A `closed` merge request is only recorded.
6. Runs `logbook check --json` before and after the write. When the write adds an error, it restores `spec.md` and reports an error; errors the Logbook already had do not count. Otherwise it commits only `spec.md` in `changes/` with `🔗 chore(logbook): record <change-id> merge request`, or `✅ chore(logbook): mark <change-id> done` when it set `done`.

It prints one line per change, `<change-id>: <status> <link>`, `<change-id>: no merge request`, or `<change-id>: skipped: <reason>`, or with `--json` one record per change with its ID, outcome, status, and link. It continues after a skipped or failed change and then exits with code 1. A change ID that is not in the Logbook, or a missing Logbook, is an error.

A change delegated before the Bridge recorded branches has no `branch`. Delegate it again, or record `remote` and `branch` in `spec.md` by hand.

## View

`npm run bridge -- view` opens a read-only viewer of the changes. It takes no arguments. It needs an interactive terminal and exits with code 2 otherwise.

### Startup checks

The viewer runs only when the Logbook and its `changes/` folder are in place. Before it draws the screen:

- Without the Logbook, found as in [Finding them](#finding-them), it prints `The Logbook was not found at <logbook>.` and exits with code 1.
- It runs `logbook check --json` once. When a warning starts with `changes/ not found`, it prints `The Logbook has no changes folder: <logbook>/changes.` and exits with code 1.

Other warnings, such as `changes/` not being a Git repository, and errors in the Logbook's content do not stop it. If `check` itself cannot run, the viewer starts and the refresh shows the `list` errors. The checks run only at startup: if the Logbook or `changes/` disappears later, the list shows the error until the viewer is restarted.

### The list

The list shows the recorded changes from `logbook list --json`, grouped by repository and sorted by change ID, with the status of each document. Below them, a section `Unrecorded` lists the [unrecorded changes](#unrecorded-changes) in `<temporary folder>/nautilus-bridge/`, sorted by repository ID and slug. Each unrecorded row shows `<repository-id>/<slug>` and the status of `spec.md`, `plan.md`, and `tasks.md` from their frontmatter, or `missing` for an absent document. Like `delegate`, the viewer hides a whole unrecorded change when its folders or documents are unsafe: links, or entries of another user.

The list shows open changes by default: changes whose `spec.md` is not `done` or `abandoned`. Press `a` to show all changes. Press `/` to filter by change ID, slug, repository, or ticket; for an unrecorded change, the filter matches its repository ID and slug. The filter ignores letter case. Press `Enter` to keep the filter or `Esc` to clear it. Use `↑`/`↓` or `k`/`j` to select a change, also across the `Unrecorded` section. Press `Enter` to open its reader. Press `q` to quit.

### The reader

The reader opens `spec.md` first. Press `1`, `2`, or `3` to select `spec.md`, `plan.md`, or `tasks.md`. Use `↑`/`↓`, `k`/`j`, `PgUp`/`PgDn`, `g`, or `G` to scroll. Press `Esc` or `q` to return to the list. The help line shows the keys for the current screen. A missing document shows `<document>.md does not exist yet`.

### Refresh and layout

The viewer refreshes every 2 seconds without blocking the keys. It keeps the selection by change ID and keeps the reader scroll position when the document text does not change. When `logbook list` fails or returns invalid JSON, the viewer keeps the last recorded changes, shows the error, and tries again on the next refresh. Unrecorded changes are still shown.

At 60 columns or more, list rows show all fields. A recorded row ends with `mr=<status>`, the merge request status from `logbook list --json`, or `mr=-` without one; unrecorded rows have no such column. From 40 to 59 columns, rows show only the change ID and specification status. Below 40 columns, the viewer shows `Pane too narrow` until the terminal is resized. `NO_COLOR` disables colors and text styles. The viewer never writes files. If a hard kill leaves the terminal in raw mode, run `reset` to restore it.

The Bridge viewer is the only change viewer; see [ADR 0004](adr/0004-the-change-viewer-lives-in-the-bridge.md).

## Not in version 1

- Code review for a Pi implementation agent.
- Moving an unrecorded change into the Logbook, or resuming one after a restart.
- Progress tracking, Beads, or run records.
- A shared `nautilus` command.
- Merging, approving, or marking a merge request ready. The change owner does this on the host.
- GitHub Enterprise and hosts other than GitHub and GitLab.
- Setting a change to `abandoned` when its merge request is closed.
- Refreshing merge requests automatically, for example from the viewer or a schedule.
- Tracking the merge request of an unrecorded change. Its agent still opens one and reports its link.

## Open points

- How a Pi implementation agent reviews its own branch.
