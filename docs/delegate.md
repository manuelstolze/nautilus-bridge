# Queue and delegate

This document describes the `queue`, `unqueue`, and `delegate` commands and the delegation prompt. The Bridge's design is in [docs/structure.md](structure.md).

## Queue

```bash
bridge queue <change-id> --branch <branch> --harness-type <pi|claude> [--machine <name>] [--repo-path <path>] [--json]
bridge unqueue <change-id> [--json]
```

Failed command output and shared exit codes follow [Command errors](structure.md#command-errors).

Before `queue`, `unqueue`, or recorded `delegate` calls Logbook, it reads `logbook --version --json` once. It requires `^1.1`. Before it calls Charts, it reads `charts --version --json` once and requires `^1.0 || ^2.0`. An old or unreadable Logbook version stops the command and says to run `git pull && npm ci` in the Logbook checkout. An old or unreadable Charts version makes Charts unavailable; `--repo-path` still works.

`bridge-tasks` proposes queuing by default after task approval, in the main session also when a subagent drafted the task list, in one confirmation line with the change ID, branch, and harness type. Only the change owner's `yes` runs `bridge queue`. `change` lets the change owner edit the branch or harness and shows the line again. `no` or no answer queues nothing. The change owner may ask for `bridge-delegate` directly as a fallback. Unrecorded changes are never queued.

`bridge queue` makes a recorded change a queued change, which a [watcher](watch.md#watch) delegates once it is ready. Queuing is the change owner's request to delegate ([rule II](../CONSTITUTION.md#ii-delegate-only-on-direct-request)). The optional `--machine <name>` sets the target machine. Only that machine's watcher may delegate the change. Omit the option to clear a previous target and allow any machine. The name follows the Logbook claim name rule. The command writes nothing when it fails. It uses `change-not-found` with exit code 2 when the change is missing; `not-approved` or `refused` with exit code 3 when approval, status, or claim rules block it; `branch-mismatch` or `ticket-mismatch` with exit code 3 for recorded value mismatches; and `repository-unavailable` with exit code 4 when it cannot find the target repository. An invalid branch, harness type, or machine name is a `usage` error with exit code 1. A failure from Logbook keeps Logbook's error code.

Otherwise it finds the target repository as `delegate` does, through Charts, else `--repo-path`, and reads its `origin` remote without credentials. It records the branch, the harness type, and the remote, when there is a recordable one and none is recorded yet, with `logbook record`, then runs `logbook queue`. It writes only values that differ. Re-queuing with the same values makes no changes. A different harness type updates only that value. A changed or omitted target machine updates only the target.

`bridge unqueue` runs `logbook unqueue`. If a claim blocks it, the error code is `claim-held` and the exit code is 3. The failure message is in `error.message`; only the change owner releases a claim, with the Logbook's `logbook-status` skill.

## Delegate

The `bridge-delegate` skill agrees the branch, base, and harness type with the change owner, then runs:

```bash
bridge delegate <change-id> --branch <branch> --base <ref> [--harness-type <pi|claude>] [--repo-path <path>] [--resume [--with-review]] [--review] [--timeout <seconds>] [--json]
bridge delegate <repository-id>/<slug> --unrecorded --branch <branch> --base <ref> [--harness-type <pi|claude>] [--repo-path <path>] [--resume [--with-review]] [--review] [--timeout <seconds>] [--json]
```

A watcher delegates a queued change the same way, with the recorded branch and harness type; see [Watch](watch.md#watch). `bridge delegate` stays the fallback, and delegating a queued change by hand is allowed: its claim makes the watcher skip the change.

A recorded change ID has the form `<KEY>-<NNNN>`, such as `NBR-0006`. `--unrecorded` reads an unrecorded change from its temporary folder instead of the Logbook. Without it, `delegate` accepts only a change ID.

`--review`, with or without `--resume`, tells the agent to add the `nautilus-review` label to the merge request; see [Review label](#review-label). `--with-review` gives a resumed agent the change's latest review report and is valid only with `--resume`; without it, it is a `usage` error with exit code 1. See [Resume with the review](#resume-with-the-review).

### Branch and base

- **Branch**: if the Logbook already records a branch, keep it. Otherwise, follow the target repository's branch rules when it has them. Otherwise, a recorded change uses `<type>/<scope>_<slug>`. An unrecorded change uses the ticket named by the change owner, else `<ticket key>-0`, else `<repository key>-0`; only when none exists, use `<type>/<slug>`. See [Ticket scope](#ticket-scope). The agent proposes the type and the change owner confirms it.
- **Base**: the repository's `default-branch` from Charts. Without Charts, the repository's `origin/HEAD`, else `main`. The skill shows it to the change owner before running the command. This base as given stays the merge request target.
- **Harness type**: `--harness-type pi` or `--harness-type claude`, with Pi as the default. The skill asks the change owner and shows it with the branch and base. On a resume, it is left out unless the change owner names one. Any other value, or `--agent`, is a usage error before anything is created.

A branch that is not a valid Git branch name, and a base that does not resolve to a commit in the target repository, are `usage` errors with exit code 1, before anything is claimed, recorded, or created. The branch follows the same rule as in `bridge queue`. Both checks also apply to `--unrecorded`, to `--resume`, and to a watcher's delegation.

### Ticket scope

For a recorded change, its scope is its ticket when set. Otherwise, when Charts returns a `resolved_ticket_key`, its scope is `<ticket key>-0`; without a ticket key, its scope is the change ID. Charts is the only source of the ticket key. Without Charts, or when Charts does not list the repository, no ticket key applies.

When a ticket key applies, the ticket must match `<ticket key>-<number>`. `bridge queue` and `bridge delegate` return `ticket-mismatch` with exit code 3 for `ticket <ticket> does not match ticket key <key>; expected <key>-<number>`. Queue fails before it writes to the Logbook. Delegate fails before it claims the change or calls Herdr. `bridge-specify` uses `<ticket key>-0` when no ticket is named, and refuses a mismatch before it creates the Logbook record. Without a ticket key, a ticket stays optional.

The default commit header is `<emoji> <type>(<scope>): <subject>`. When the scope differs from the change ID, every commit must end with `Change: <change-id>` after its `Task:` trailers, including when the target repository has its own commit rules. The target repository's commit and branch rules take precedence over these defaults.

### What `delegate` does

```mermaid
flowchart TD
    Start([bridge delegate]) --> Herdr{Inside Herdr TUI<br/>or herdr-core?}
    Herdr -->|no| Stop([Stop and report])
    Herdr -->|yes| Branch{Valid branch name?}
    Branch -->|no| Stop
    Branch -->|yes| Flag{--unrecorded?}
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
    Resolve --> Base{Base names<br/>a commit?}
    Base -->|no| Stop
    Base -->|yes| Backend{herdr-core?}
    Backend -->|yes| Existing
    Backend -->|no| Existing
    Existing{New delegation<br/>worktree exists?} -->|yes| WorktreeExists[worktree-exists<br/>exit 3] --> Stop
    Existing -->|none or --resume| Space{herdr-core?}
    Space -->|yes| RepositorySpace[Make sure of the repository space;<br/>warn on failure] --> HarnessCheck{Harness check<br/>passes?}
    Space -->|no| HarnessCheck
    HarnessCheck -->|no| Stop
    HarnessCheck -->|yes| Origin{Recorded change?}
    Origin -->|no| Claim[logbook claim --machine]
    Origin -->|yes| Recorded{remote and branch<br/>match?}
    Recorded -->|different| Stop
    Recorded -->|match or missing| Claim[logbook claim --machine]
    Claim -->|another machine or error| Stop
    Claim -->|success or warning| DefaultBranch
    DefaultBranch[Fast-forward local default branch<br/>for a new delegation only] --> Worktree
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

1. Checks that it runs inside herdr-core (`HC_TERMINAL_ID` is set, even when an inherited `HERDR_ENV` is too) or Herdr TUI (`HERDR_ENV=1`); otherwise it stops with `not-in-herdr`, which names both. Inside herdr-core it also checks that `hc --version` is within `^0.1.22`, whose JSON the Bridge reads. It then checks the branch name before any Logbook call, fetch, or Herdr call: a name is valid only when `git check-ref-format refs/heads/<branch>` accepts it, it does not start with `-`, and it contains no `@{`. Otherwise it stops with `error.code: usage`, exit code 1, and `'<branch>' is not a valid Git branch name. Nothing was delegated.`
2. For a recorded change, reads statuses and prerequisites with `logbook show <change-id> --json`. It stops unless the specification, plan, and task list are all `approved`. A status failure uses `error.code: not-approved` and lists the documents in `error.details.documents`. It then applies the shared prerequisite rule. If any prerequisite is not `done`, it stops before reading the specification, claiming, rendering a prompt, or calling Herdr. A JSON failure uses `error.code: prerequisites-open`; `error.details.blocked_by` lists every blocking prerequisite ID and reason in order. A missing or empty prerequisite list does not block. Without the Logbook, it stops and points to `--unrecorded`. It then computes the machine name: `NAUTILUS_MACHINE` when it is set, else the lowercased host name. The name must match the Logbook's rule: lowercase letters, digits, dots, and hyphens, starting with a letter or digit, with at most 63 characters. Otherwise it stops with exit code 1 and a message that names the value and `NAUTILUS_MACHINE`, before any Logbook write.
3. With `--unrecorded`, it reads approval from the temporary documents' frontmatter instead. It does not check prerequisites. It stops if the folder is missing, a document is not approved, or the folder or a document is unsafe. Because `/tmp` can be shared, it rejects links and entries owned by another user.
4. Resolves the target repository's local path through Charts, or from `--repo-path` when Charts is unavailable or has no usable path. It reads the target repository's `origin` remote with `git remote get-url origin`. Charts does not store a path that the change owner gives, so they give it again with each delegation. The prompt depends on whether the remote exists; see [Delegation prompt](#delegation-prompt).
5. When `origin` exists, it checks for the exact remote branch with `git ls-remote --exit-code --heads origin refs/heads/<base>`. When the branch exists, it fetches only that branch into `origin/<base>`, then uses that ref for the constitution check and for a new worktree. When the branch does not exist, or there is no `origin`, it uses the base as given without a warning. A different lookup or fetch failure, including a timeout, stops before the claim and any Herdr call. The error names the repository, base, and Git error. It then checks that the resolved ref names a commit with `git rev-parse --verify --quiet <ref>^{commit}`, so a remote branch, a local branch, a tag, or a commit hash passes. Otherwise it stops before the claim, the default-branch fast-forward, and any Herdr call with `error.code: usage`, exit code 1, and `Base <base> does not name a commit in <repository path>. Nothing was delegated.` The base as given stays the report's base and the merge request target.
6. With `--resume`, it first stops with `refused` when the change was started on the other backend: hc terminals labelled with the change ID mean herdr-core. Only hc is asked, so inside herdr-core a change is never named as Herdr TUI's; a worktree without an hc terminal for the change is handled as an existing worktree. A change stays on the backend that started it ([ADR 0029](adr/0029-on-herdr-core-the-bridge-creates-its-own-worktrees.md), [ADR 0032](adr/0032-on-herdr-core-the-bridge-opens-a-herdr-app-repository-space-and-never-calls-herdr.md)). Before the claim, a new delegation checks whether this machine already has a worktree for the branch. A match stops with `worktree-exists` (exit code 3); `error.message` names the path and the full resume command, and `error.details` includes `worktree` and `resume_command`. Nothing is claimed, recorded, or sent. On herdr-core, Bridge then makes sure the target repository has a [repository space](herdr-setup.md#herdr-core) before the claim; a failure adds a warning and delegation continues. Next, still before the claim, it runs the [harness check](herdr-setup.md#the-harness-check) for the harness it will start: `claude auth status` must report `loggedIn: true`, and `pi --list-models` must list at least one model. A resume checks the harness that the existing agent names, its Herdr pane agent or its hc `nautilus.harness` label, unless `--harness-type` is given. A failed check stops with `error.code: external`, exit code 4, and `claimed: false`; the message names the harness, the cause, and the fix, for example `Pi has no model on this machine (pi --list-models prints "No models available"). Start pi and use /login, or configure a model, then try again. Nothing was delegated.` The after-claim check stays as a guard for a worktree created between the checks. A recorded change then uses `logbook claim <change-id> --machine <name>` before Bridge creates or opens the branch worktree ([ADR 0009](adr/0009-a-pushed-logbook-commit-claims-a-change.md)). With a recordable `origin` remote, the claim also records `--remote` and `--branch`; it removes credentials from the remote first. If a recorded remote or branch differs, it stops before the claim with `error.code: branch-mismatch`. When this machine already holds the claim without a remote, for example from the watcher for a change queued without one, it claims again without new fields and records the remote after it. A resume on the claiming machine claims again, which changes nothing. When another machine holds the claim, it stops with `error.code: claim-held` and the Logbook's `error.message`, which names that machine, for example `cannot claim NBR-0006: it is claimed by laptop-2. Nothing was delegated.` The exit code is 3. Nothing is created. Any other claim failure also stops before Herdr and shows `error.message`. A sync warning is shown, and delegation continues. A later stop keeps the claim. The `claimed` field is false before a successful claim and true after one; failures include it in `error.details`. An unrecorded delegation does not claim, so it reports false. The watcher result also carries `claimed` and the error code. A repository without `origin`, or an origin the Logbook cannot record, claims with the machine name only; delegation continues with a warning when the origin cannot be recorded. An unrecorded change runs no claim. After a successful claim with an `origin` remote, and before it records the remote, it reads the change again with `logbook show <change-id> --json` and builds the [document links](#document-links) from `remote_location`, so they pin the pushed claim commit.
7. For a new delegation, after any claim and before it prepares the agent, it tries to fast-forward the main checkout's local default branch to `origin/<default branch>`. The default branch is the Charts value, else the branch `origin/HEAD` points to, else `main`. This does not change the change's base or its merge request target. When the base fetch already fetched this branch, it does not fetch it again. It keeps the local branch and files unchanged when there is no `origin` remote or no matching remote branch; the fetch fails or times out; there is no local branch; the local branch has commits that `origin` does not contain; the default branch is checked out in another worktree; the default branch is checked out in the main checkout with uncommitted tracked-file changes; or Git refuses the fast-forward. It reports one `kept local <branch>: <reason>` warning and continues with the usual exit code. A resume does not fetch or update the default branch.
8. Prepares the agent pane, which looks for an existing Herdr worktree for the branch, or a Git worktree inside herdr-core:
   - **None**: Herdr TUI creates a worktree-backed workspace from the base. On herdr-core, Bridge creates the Git worktree at the usual checkout path and starts hc there.
   - **Exists, agent working or blocked**: stops and reports the workspace and agent status. It never starts a second agent.
   - **Exists, agent idle, done, or missing**: stops unless `--resume` is given. The skill asks the change owner before adding it. With `--resume`, it keeps the agent already in the worktree and sends the resume prompt. It stops if `--harness-type` names a different agent, or if Herdr does not name the worktree's agent as one it knows and `--harness-type` is not given.
9. Renders the prompt for the agent pane's mode and harness type, and sends it through the agent pane.
10. Prints the Herdr workspace when it is available, the worktree, branch, agent, and agent status. On herdr-core, it reports the checkout and hc status.

Inside the helm, `src/stations/helm/agent-pane.ts` holds the Herdr TUI side of a delegation behind two steps. Shared Herdr worktree operations live in `src/stations/helm/worktree.ts`. `prepare` finds or creates the worktree and its pane, applies the resume rules, and gets the agent ready. `send` sends the prompt and reads the final status. Each returns a failure with its message and report details instead of stopping, and `delegate` turns it into the report. The tests use an in-memory Herdr, and the `delegate` tests use a fake agent pane.

Inside herdr-core, the hc agent pane (`src/stations/helm/hc-agent-pane.ts`) takes its place behind the same two steps, and is the only helm file that runs `hc`. On herdr-core the Bridge never runs `herdr`, and does not start or call herdr-app. Before a direct or queued claim and on resume, Bridge makes sure herdr-app has a repository space for the main checkout: it reuses any live hc terminal with a `herdr.space` label that started there, or starts one idle, kept shell labelled `herdr.space=nautilus-repo-<repository-id>` and `nautilus.role=repository`. A failure is a warning. Bridge creates the Git checkout at `~/.herdr/worktrees/<repository folder>/<branch, lower-cased, "/" replaced by "-">`. Cleanup ends the change's hc terminals and removes the checkout and branch with Git, also a checkout that Herdr once opened as a child workspace, and keeps the repository space. The `herdr.space=nautilus-<change-id>` terminal label stays unchanged, also on review terminals. herdr-app remains optional for viewing; closing a change's space ends its terminals, including a working agent. The reasons are in [ADR 0029](adr/0029-on-herdr-core-the-bridge-creates-its-own-worktrees.md), [ADR 0030](adr/0030-on-herdr-core-each-change-gets-its-own-herdr-app-space.md), and [ADR 0032](adr/0032-on-herdr-core-the-bridge-opens-a-herdr-app-repository-space-and-never-calls-herdr.md).

To prepare the agent in a new pane, the agent pane polls the pane and answers what it shows, as [The harness picker](herdr-setup.md#the-harness-picker) in the Herdr setup lists.

The started agent's name always meets Herdr's rule (a lowercase letter first, then lowercase letters, digits, `-`, or `_`, 1 to 32 characters). A recorded change's agent is named after its change ID in lowercase. An unrecorded change's agent joins the repository ID and the slug with `_`, gets the prefix `u_` when that starts with a digit, and when it is longer than 32 characters keeps its first 25 characters followed by `_` and the first 6 hexadecimal characters of the SHA-256 hash of the change ID. In rare cases a cut name equals the name of another change; Herdr then refuses the second start, and `delegate` reports its error. Here, `blocked` means that a prerequisite is not done. It is not the Herdr agent status `blocked`.

### Prompt sending

A blocked agent stops the command before the prompt is sent, such as Claude asking whether to trust the new folder, or Pi without a model. `blocked` stays a hard stop, and a claim made before it stays. The failure quotes the last 5 non-blank lines of the agent's screen, read with `herdr pane read <pane> --source recent-unwrapped --format text` or `hc read <address>`, as an indented block after "No prompt was sent.", then gives a hint for the harness that was used: the folder-trust question for Claude, and logging in to a provider with `/login` or configuring a model for Pi. Pi never gets the folder-trust hint. When the screen cannot be read, the failure says `The agent's screen could not be read: <error>.` and still gives the hint. Inside herdr-core, the hint names the terminal with `hc attach <address>`. See [Blocked agents](herdr-setup.md#blocked-agents). [docs/herdr-setup.md](herdr-setup.md) explains the Herdr TUI and herdr-core setups and how to add an agent.

If no agent becomes ready within the timeout, `delegate` stops and reports the workspace so the change owner can check it.

Inside Herdr TUI, before each send attempt, the agent pane checks that the expected agent is in the pane's foreground. Herdr can refuse a prompt before queuing it if it exceeds the terminal's 1,024-byte line-input limit. In that case, the agent pane waits and retries within the existing timeout while the same agent stays idle and in the foreground. It stops on other send failures. It never resends a prompt Herdr accepted.

The worktree and the agent's state in Herdr or hc are the run record. The Bridge stores no run data.

### Delegation prompt

[`src/stations/helm/delegate-prompt.md`](../src/stations/helm/delegate-prompt.md) holds the wording of the delegation prompt and the resume prompt. They share one `# Prompt` section; the `# Opening: delegate` and `# Opening: resume` sections hold the opening lines that differ, and `delegate` fills in the opening for the mode and "the tasks" or "the remaining tasks". `delegate` also fills in the worktree, branch, base, and the recorded change ID. For recorded changes, the prompts tell the agent to read the specification, plan, and task list with `logbook show <change-id> --document <kind> --json`. Every prompt tells the agent to read the specification and plan once in full, then before each task only what its `Covers:`, `Plan:`, and `Files:` lines name. Unrecorded prompts still name their temporary file paths.

The recorded prompt tells the agent to stop and ask the change owner if any document status is not `approved`. It tells the agent never to change the documents. The prompt approves implementing the change, editing files in the worktree, running the listed checks, and committing locally. It tells the agent to implement the tasks in order, install dependencies, run the checks, and commit without merging. When the target repository has a `CONSTITUTION.md`, in its checkout or at the base, `delegate` fills in the `# Constitution` section: follow it; when the change conflicts with it, adapt the change within the plan deviation limits and report the adaptation as a plan deviation; when it cannot fit, stop and wait for the change owner, push nothing, and open no merge request ([rule V](../CONSTITUTION.md#v-the-target-repositorys-constitution-comes-first)). Without one, the prompt says nothing about a constitution. It sets the **Plan deviation** limits and when to stop and ask the change owner, and asks for a final report with a "Deviations from the plan" section.

For a recorded change, the prompt follows the target repository's commit rules when it has them. Its default header scope and any `Change:` trailer follow [Ticket scope](#ticket-scope). The prompt then gives an empty line, a body of one to three lines that says what changed, and why when the header does not make it clear (each body line is 72 characters or fewer), another empty line, and the `Task:` trailers. Plan deviations use the same layout. Every commit names at least one task and ends with one `Task: <task-id>` trailer for each task it touches. A plan deviation names the task it belongs to. Unrecorded changes remain unchanged: their prompt says to follow the target repository's commit rules.

The template's `# Review` section ends the report part. It is the same for every harness type, because no implementation agent reviews its branch ([ADR 0022](adr/0022-review-is-a-separate-step.md)):

- **Every harness type**: the prompt warns that code review is not automated. It names the specification file for an unrecorded change and gives the `logbook show` command for a recorded change.
- **With `--review`**: `delegate` fills in the `# Review: label` section instead. It warns that the code review is advisory: while the merge request has the `nautilus-review` label, the watcher runs an advisory review of each new head commit and writes a review report, and the change owner checks the review report and the result against the approved specification. Without `--review`, the warning stays as it is.

The warning ends with the next step for the change owner, which `delegate` fills in:

- A recorded change with a recorded branch: “After the merge, a running watcher marks the change done; without one, run `bridge watch --once`.” See [Watch](watch.md#watch) and [Once](watch.md#once).
- A recorded change without a recorded branch, because the repository has no `origin` or one the Logbook cannot record: after the merge, mark the change done with the Logbook's `logbook-status` skill.
- An unrecorded change: it is not in the Logbook, so there is nothing to mark done.

The prompt ends with the merge request step. The template keeps it in two sections, `# Merge request` and `# Merge request: no remote`, and `delegate` fills in the one that matches the target repository. With an `origin` remote, the agent pushes its branch and opens a draft merge request into the base when every check passes, and adds its link to the report. A new merge request gets the label `nautilus`, so agent merge requests can be told apart on the host. The agent first makes sure the label exists: `gh label create nautilus --description "Opened by a Nautilus agent" --force` on `github.com`, and on every other host `glab label create --name nautilus` when `glab label list` does not show it. It assigns a new merge request to the change owner, the account `gh` or `glab` is logged in as: `gh pr create … --assignee @me` on `github.com`, and on every other host `glab mr create … --assignee <username>` with the username from `glab api user`. The merge request stays a draft and gets no reviewer, so the change owner checks the AI-generated code before asking colleagues to review it. A failure to push, create the label, or open the merge request stops the agent. A failed username lookup or assignment does not: the agent opens the merge request without `--assignee`, or skips `glab mr update` on a resume, keeps the merge request, notes the failure in its report, and finishes normally. When `gh pr create` fails but `gh pr view <branch>` finds the merge request, the agent treats it as a failed assignment. A resumed agent that finds an existing merge request pushes, leaves its body unchanged, and adds the change owner as assignee without removing others, with `gh pr edit <branch> --add-assignee @me` or `glab mr update <branch> --assignee +<username>`. `delegate` fills in its title, `<change-id>: <specification title>`, or the specification title alone for an unrecorded change. Without an `origin` remote, the agent pushes nothing and says so in the report; delegation still runs.

The resume prompt starts: “Continue `tasks.md`, and check `git log` for the tasks already started. The `Task:` trailers name them when the commits have them; check that the last task named is finished before you move on.”

### Review label

With `--review`, `delegate` fills the `# Merge request: review label` section into the end of the merge request step, for a recorded change with an `origin` remote. The agent creates the `nautilus-review` label as it creates `nautilus`: `gh label create nautilus-review --description "Reviewed by the Nautilus watcher" --force` on `github.com`, and on every other host `glab label create --name nautilus-review` when `glab label list` does not show it. It adds `--label nautilus-review` to `gh pr create` or `glab mr create` for a new merge request. When the merge request already exists, for example with `--resume --review`, it adds the label with `gh pr edit <branch> --add-label nautilus-review` or `glab mr update <branch> --label nautilus-review`. Unlike a failure with `nautilus`, a failure to create or add `nautilus-review` does not stop the agent: it notes the failure in its report. While the label is set, the [watcher](watch.md#reviews) on the machine that holds the change reviews each new head commit. Without an `origin` remote, or for an unrecorded change, the watcher cannot review the change: `delegate` fills in `# Merge request: review without remote` instead, and the agent says in its report that the change owner can start a review with `bridge review <change-id>`, or `bridge review <repository-id>/<slug> --unrecorded --branch <branch>`.

### Resume with the review

With `--resume --with-review`, `delegate` finds the change's latest [review report](review.md#the-review-report), whatever its commit, before the claim and before any Herdr call. Without a report on this machine, or when the latest review is `incomplete`, it stops with `error.code: review-missing` and exit code 1, and nothing is claimed or sent. Otherwise it fills the `# Resume: review` section into the prompt after the tasks to implement: it names the reviewed commit, the verdict, and the absolute path of each axis file, and asks the agent to fix the findings it agrees with, in the task each one belongs to, and to list each finding it leaves, with its reason, in a "Review findings not addressed" section of its report.

### Document links

For a recorded change, the merge request step tells the agent to end a new merge request's body with a `## Nautilus` section, also after the repository's template: the change ID, then links to the specification, plan, and task list. The template keeps the instruction in `# Merge request: document links`. `delegate` builds the links after the claim from `remote_location` in `logbook show --json`, so they pin the volume commit that holds the claim ([ADR 0018](adr/0018-merge-requests-link-the-approved-documents.md)): `https://<host>/<path>/blob/<commit>/<document path>` on `github.com`, and `https://<host>/<path>/-/blob/<commit>/<document path>` on every other host. An `ssh://`, `user@host:path`, or `https://` volume remote becomes `https://<host>/<path>`, without the user, the port, or `.git`. The agent pastes the links as given. The section is left out without a note for an unrecorded change, a volume without a remote (`remote_location: null`), or a Logbook that does not return `remote_location`. A volume remote of another form, or a failed read after the claim, leaves the section out and adds a warning to the report that the merge request has no document links. A resume does not change the body of an existing merge request. The watcher logs no warnings from a queued delegation, so a queued change whose links are left out gets no note in the watcher log. Reviewers need access to the volume's remote to follow the links; the change owner grants it.
