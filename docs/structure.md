# Bridge structure

The Bridge is where work is ordered. It guides a change from the first idea to a delegated implementation: it drafts the specification and plan with the change owner, drafts the task list, and delegates the approved change to one agent in a separate worktree. Any coding agent can run the Bridge, for example Pi or Claude.

The Bridge owns the process. The documents and their format belong to `nautilus-logbook`. An [unrecorded change](#unrecorded-changes) is the exception: its documents stay in a temporary folder.

## Stages

| Stage | Skill | Result |
| --- | --- | --- |
| Specify and plan | `bridge-specify` | Approved `spec.md` and `plan.md` in the Logbook. |
| Tasks | `bridge-tasks` | Approved `tasks.md` in the Logbook. |
| Delegate | `bridge-delegate` | One agent implementing the change in a Herdr worktree of the target repository. |

A Claude implementation agent runs a **Code review** of its branch before it reports; see [Delegation prompt](#delegation-prompt). A Pi agent has no code review yet and ends with a warning that code review is still manual. When the checks pass and no code review finding is open, the agent pushes its branch and opens a draft **Merge request**. After the merge, the change owner runs [`bridge merge-request`](#merge-request), which marks a recorded change done.

## Layout

```
nautilus-bridge/
├── .agents/skills/
│   ├── bridge-specify/SKILL.md
│   ├── bridge-tasks/SKILL.md
│   ├── bridge-delegate/SKILL.md
│   ├── bridge-charts/SKILL.md
│   └── engineering/           # grilling, domain modeling, and related skills
├── docs/herdr-setup.md        # Herdr and agent picker setup
├── templates/
│   ├── delegate-prompt.md
│   └── herdr-plus-worktree.toml  # example layout with the agent picker
├── scripts/
│   ├── bridge.ts              # delegate, view, and merge-request
│   ├── merge-request.ts       # merge request refresh
│   ├── view.ts                # change viewer
│   └── start-agent.sh         # agent picker
├── tests/
├── GLOSSARY.md
└── package.json
```

The tooling follows the setup of the other modules: TypeScript, Node 20 or later, ES modules, `tsx`, `tsc --noEmit`, and `node:test`. `npm run check` runs the type check and the tests.

## Other modules

### Finding them

Modules live in `NAUTILUS_HOME`, as `<NAUTILUS_HOME>/nautilus-<name>`. An environment variable `NAUTILUS_<NAME>`, for example `NAUTILUS_LOGBOOK`, overrides the path of one module. A missing folder means the module is not available.

| Module | With it | Without it |
| --- | --- | --- |
| `nautilus-logbook` | The Bridge records change documents, IDs, and approvals. | Each skill asks the owner to confirm an [unrecorded change](#unrecorded-changes). Without confirmation, it stops. `delegate` without `--unrecorded` stops and points to `--unrecorded`. |
| `nautilus-charts` | The Bridge uses the repository ID, key, and local path in the Charts entry. It registers a missing repository only after the owner agrees. If an existing entry has no key, `bridge-specify` asks the owner to add one with the Charts skill and stops until Charts lists it. If the entry has no usable local path, it asks the owner to add one with the Charts skill and provide an absolute path for this change. When the owner later asks to delegate, they provide the path again with `--repo-path`; the Logbook does not store it. The Bridge does not change existing entries. | A direct `bridge-charts` request stops without a change. `bridge-specify` asks the owner to confirm the repository ID, local path, and key, checks the key against the Logbook, then continues without registration. It may suggest the last path folder as an ID, but does not use it without confirmation. |
| `nautilus-library` | The Bridge looks up related knowledge. | The Bridge skips the knowledge lookup and says so once. |

### Calling them

The Bridge and its skills call other modules only through their npm scripts, with `-s` to keep the output short and `--json` when a script reads the result:

```bash
npm --prefix "$NAUTILUS_HOME/nautilus-logbook" run -s logbook -- show NBR-0001 --json
npm --prefix "$NAUTILUS_HOME/nautilus-charts" run -s charts -- show pi-integrations --json
```

The Bridge reaches other modules only through their commands, with text in and out and no path into their store ([ADR 0006](adr/0006-modules-reach-each-other-only-through-their-commands.md)). The Logbook file access below is a temporary exception from rule III of the [constitution](../CONSTITUTION.md), until the Bridge switches to the Logbook's commands. The cases are:

- The Bridge copies the Logbook's templates to create a new change folder.
- The [viewer](#view) reads Logbook documents at the paths that `logbook list --json` returns, and only inside the Logbook folder. `delegate` likewise uses the document paths that `logbook show --json` returns.
- When Charts does not list a repository, `bridge-specify` offers to register the confirmed ID, key, and local path. After the owner agrees, it hands the confirmed ID, key when needed, and optional owner-provided local path to `bridge-charts`, which adds the entry through `charts add`. The handoff does not ask for the same general confirmation again. A direct `bridge-charts` request is already intent to add and does not ask for a second general confirmation. A repository remote still needs the confirmation set by the Charts rules.
- When an existing Charts repository entry lacks a key, `bridge-specify` names the missing key and asks the owner to add it with the Charts module's own `charts` skill in the Charts repository. It stops until `charts show` lists a key. When the entry lacks a usable local path, `bridge-specify` names the missing path and asks the owner to add one with that skill and provide a path for this change. It does not change the entry, read Charts files, or call `bridge-charts`. When the owner later asks to delegate, they provide the owner-given path again with `--repo-path`; the Logbook does not store it.
- `delegate` and `merge-request` set the `remote`, `branch`, `merge-request`, `merge-request-status`, and `status` fields in the frontmatter of a recorded change's `spec.md`, at the path that `logbook show --json` or `logbook list --json` returns. They run `logbook check --json` before and after the write, stop only on an error the write added, and commit only that `spec.md`.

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

1. Finds the target repository in Charts and uses its repository ID and key. If Charts does not list the repository, it asks the owner to confirm the ID and key, then offers to register it. After agreement, it hands the confirmed ID, key when needed, and optional owner-provided local path to `bridge-charts`; a declined offer leaves Charts unchanged. If an existing entry lacks a key, it asks the owner to add it with the Charts module's own `charts` skill and stops until Charts lists it. If an existing entry lacks a usable local path, it asks the owner to add one with that skill and provide an absolute path for this change. It continues with that path during this session. When the owner later asks to delegate, they provide the path again with `--repo-path`; the Logbook does not store it. It does not change existing entries, read Charts files, or call `bridge-charts` for either missing value. Without Charts, it asks the owner to confirm the repository ID, local path, and key, checks the key in the Logbook, and continues without registration. It checks for key drift in the Logbook before creating a change.
2. Reads the target repository's instructions, such as `AGENTS.md`, `CONTRIBUTING.md`, and `CONSTITUTION.md`, and the files needed to understand the change. It reads only what the change needs. It checks the specification and plan against the target repository's constitution and stops on a conflict until the change owner resolves it.
3. Looks up related knowledge with `library find` and `library show --section`, when the Library is available.
4. Clarifies the change with the owner using the `grilling` skill until scope, requirements, acceptance criteria, and non-goals are clear. It asks once whether the change has an optional ticket. It does not contact a ticket tracker.
5. Gets the next change ID and its folder with `logbook --json next <key> --repo <repository-id> --slug <slug>`, creates the returned `changes/<repository-id>/<change-id>-<slug>/` from the Logbook templates, and drafts `spec.md` and `plan.md` together.
6. Presents both and asks for approval. On approval, it sets both to `approved` with the current date, runs `logbook check`, and commits with the approval message.

For an unrecorded change, it first decides the path as described in [Unrecorded changes](#unrecorded-changes). In step 5, it skips `logbook next` and `logbook check` and writes `spec.md` and `plan.md` with `status: draft` frontmatter to the change's temporary folder. If the folder already exists, it shows the documents' statuses and asks the owner; it never overwrites them. On approval, it sets the frontmatter and does not commit.

## Tasks

The `bridge-tasks` skill runs after the specification and plan are approved. It drafts `tasks.md` as ordered tasks, each with an observable check, that together cover every acceptance criterion. It presents the list, and on approval sets it to `approved`, runs `logbook check`, and commits with the approval message.

For an unrecorded change, it stops when the temporary folder is missing or when `spec.md` and `plan.md` are not both `approved` in their frontmatter. It writes `tasks.md` in that folder and, on approval, sets its frontmatter without a commit.

## Delegate

The `bridge-delegate` skill agrees the branch, base, and implementation agent with the owner, then runs:

```bash
npm run -s bridge -- delegate <change-id> --branch <branch> --base <ref> [--agent <pi|claude>] [--resume]
npm run -s bridge -- delegate <repository-id>/<slug> --unrecorded --branch <branch> --base <ref> [--agent <pi|claude>] [--resume]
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
4. Resolves the target repository's local path through Charts, or from `--repo-path` when Charts is unavailable or has no usable path, and reads its `origin` remote with `git remote get-url origin`. The prompt depends on whether the remote exists; see [Delegation prompt](#delegation-prompt).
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

To prepare the agent in a new pane, `delegate` polls the pane until one of three outcomes:

- **Agent picker shown**: it presses the requested agent's key.
- **Agent started directly by a layout**: it continues if that is the requested agent. Otherwise it stops, sends nothing, and names [docs/herdr-setup.md](herdr-setup.md).
- **Neither, shell prompt after a 10-second grace period**: it starts the requested agent with `herdr agent start`.

The started agent's name always meets Herdr's rule (a lowercase letter first, then lowercase letters, digits, `-`, or `_`, 1 to 32 characters) and differs for different change IDs. A recorded change's agent is named after its change ID in lowercase. An unrecorded change's agent joins the repository ID and the slug with `_`, gets the prefix `u_` when that starts with a digit, and when it is longer than 32 characters keeps its first 25 characters followed by `_` and the first 6 hexadecimal characters of the SHA-256 hash of the change ID. Two long IDs could share a hash in rare cases; Herdr then refuses the second start, and `delegate` reports its error.

A blocked agent, such as Claude asking whether to trust the new folder, stops the command before the prompt is sent. [docs/herdr-setup.md](herdr-setup.md) explains the Herdr setups and how to add an agent.

If no agent becomes ready within the timeout, `delegate` stops and reports the workspace so the owner can check it. It never retries sending a prompt on its own.

The worktree and the agent's state in Herdr are the run record. The Bridge stores no run data.

### Delegation prompt

`templates/delegate-prompt.md` holds the prompt, with the paths filled in. It names the worktree and tells the agent to:

- Change files only inside that worktree.
- Read the change folder at its absolute path: `spec.md`, `plan.md`, and `tasks.md`.
- Implement `tasks.md` in order.
- Install dependencies as the target repository's instructions describe before running
  checks. If the instructions name no method, report that.
- Run the checks named in the plan and tasks.
- Commit in small steps following the target repository's rules. Do not merge.
- Follow the target repository's `CONSTITUTION.md` when it has one, and stop and ask the change
  owner when a task conflicts with it.
- State that the delegation approves implementing the change, editing files in the worktree,
  running the listed checks, and committing locally. The agent should not ask for routine
  confirmation.
- Allow a **Plan deviation** without asking when the specification's requirements and scope
  stay the same, no dependency is added, and no rule or configuration that others rely on
  changes, such as compiler, lint, or CI settings.
- Stop and ask the change owner when the specification does not fit the repository, a needed
  plan deviation breaks one of those limits, or a precondition about the base or other changes
  fails. Other "stop and ask" lines in the task list follow the plan deviation rule. Never edit
  Logbook documents, or change documents for an unrecorded change.
- End with a report of changed files, passed, failed, and skipped checks, and a "Deviations from
  the plan" section that names each plan deviation, why it was made, and its commit, or says
  "None".

The end of the prompt depends on the implementation agent. The template keeps it in a
`# Review: <agent>` section for each agent, and `delegate` fills in the section for the agent
that gets the prompt. A resume uses the worktree's agent.

For Claude, the prompt adds a code review after the last task. It states the review as plain
text, without a reference to the Bridge, so an agent without the Bridge can follow it:

- Review the whole branch, the changes from the base to `HEAD`, before the report.
- Run `/code-review` at effort `high` on the branch for correctness.
- In parallel, start a separate sub-agent that checks the branch against `spec.md` and `plan.md`
  for missing or partial requirements, behavior that was not asked for, requirements that look
  implemented but wrong, and plan deviations that were not reported.
- Stop and ask the change owner when `/code-review` or sub-agents are not available.
- Fix a finding without asking when the fix stays within the plan deviation limits, run the
  checks again, and commit the fixes as their own commits.
- For every other finding, stop, list the open findings with a recommendation for each, and
  wait for the change owner's decision.
- Add a "Code review" section to the report with the findings and results for Correctness and
  Spec, the fix commits, and the change owner's decisions.
- End the report with the next step for the change owner: after the merge, run
  `npm run bridge -- merge-request <change-id>` to record the merge request and mark the change
  done. When no branch could be recorded, because the repository has no `origin` or one the
  Logbook cannot record, the step says instead to mark the change done with the
  `logbook-status` skill. For an unrecorded change, there is nothing to mark done.

For Pi, the prompt has no code review yet. The report is followed by this warning:

> ⚠️ **Code review is not automated yet.** Check the result against `<absolute path to spec.md>`. After the merge, run `npm run bridge -- merge-request <change-id>` to record the merge request and mark the change done.

When no branch could be recorded, the Pi warning ends instead with "After the merge, mark the change done with the `logbook-status` skill."

For an unrecorded change, the Pi warning ends instead:

> ⚠️ **Code review is not automated yet.** Check the result against `<absolute path to spec.md>`. This change is not in the Logbook, so there is nothing to mark done.

After the review, or the Pi warning, the prompt ends with the merge request step. The template
keeps it in two sections, `# Merge request` and `# Merge request: no remote`, and `delegate` fills
in the one that matches the target repository. With an `origin` remote, it tells the agent to:

- Push and open the merge request only when every check passes and no code review finding is
  open. Otherwise stop and ask the change owner, and push nothing.
- Push the branch with `git push -u origin <branch>`. When a merge request for the branch already
  exists, for example on a resume, only push.
- Otherwise open a **draft** merge request from the branch into the base: with `gh pr create
  --draft` when the remote's host is `github.com`, and with `glab mr create --draft` for every
  other host, including self-hosted GitLab.
- Title it `<change-id>: <specification title>`, or the specification title alone for an
  unrecorded change.
- Use the target repository's merge request template, `.github/pull_request_template.md` or
  `.gitlab/merge_request_templates/Default.md`, for the body when it has one, and otherwise the
  report.
- Stop and report the error when the push or the merge request creation fails, for example
  because `gh` or `glab` is missing or not logged in. Do not retry.
- Add the merge request link to the report.

Without an `origin` remote, the prompt tells the agent not to push or open a merge request, and
to say so in the report. Delegation still runs.

The resume prompt is the same, but starts with: continue `tasks.md`, and check `git log` for the
tasks already done. For Claude, it runs the code review when all tasks are committed and the
review has not run.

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
