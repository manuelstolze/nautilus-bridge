# Queue and delegate

This document describes the `queue`, `unqueue`, and `delegate` commands and the delegation prompt.

## Queue

```bash
bridge queue <change-id> --branch <branch> [--harness-type <pi|claude>] [--model <name>] [--review|--no-review] [--machine <name>] [--repo-path <path>] [--json]
bridge unqueue <change-id> [--json]
```

Failed command output and shared exit codes follow [Command errors](changes.md#command-errors).

Before `queue`, `unqueue`, or recorded `delegate` calls Logbook, it reads `logbook --version --json` once. It requires `^0.1`. Before it calls Charts, it reads `charts --version --json` once and requires `^0.1`. An old or unreadable Logbook version stops the command and says to run `brew upgrade nautilus-logbook`, or `git pull && npm ci` in the checkout that `NAUTILUS_LOGBOOK` names. An old or unreadable Charts version makes Charts unavailable; `--repo-path` still works.

`bridge-tasks` proposes queuing by default after task approval, in the main session also when a subagent drafted the task list, in one confirmation line: `Queue <change-id> on <branch> with <harness-type>, model <model>, review <yes|no>? (yes / change / no)`. Only the change owner's `yes` runs `bridge queue`. `change` lets the change owner edit the branch, harness type, model, or review request and shows the line again. `no` or no answer queues nothing. The change owner may ask for `bridge-delegate` directly as a fallback. Unrecorded changes are never queued.

`bridge queue` makes a recorded change a queued change, which a [watcher](watch.md#watch) delegates once it is ready. Queuing is the change owner's request to delegate ([session rule II](../RULES.md#ii-delegate-only-on-direct-request)). When no harness type is given or recorded, queue uses the saved `harness_type` from `bridge settings --json`. Without a saved type, queue keeps refusing as it did before. The saved `harness_model` is used when no model is given or recorded and the selected type matches the saved type; otherwise the model is `default`. The optional `--machine <name>` sets the target machine. Only that machine's watcher may delegate the change. Omit the option to clear a previous target and allow any machine. The name follows the Logbook claim name rule. The command writes nothing when it fails. It uses `change-not-found` with exit code 2 when the change is missing; `not-approved` or `refused` with exit code 3 when approval, status, or claim rules block it, or when the target repository has no commits; `branch-mismatch` or `ticket-mismatch` with exit code 3 for recorded value mismatches; and `repository-unavailable` with exit code 4 when it cannot find the target repository. An invalid branch, harness type, model, or machine name is a `usage` error with exit code 1. An unknown model error names the valid models and writes nothing. A failure from Logbook keeps Logbook's error code.

A watcher could never delegate a change into a repository that has no commits on any ref (`git rev-list -n 1 --all` prints nothing), as a new repository made by `git init` has. `bridge queue` refuses it with `refused` and `<repository path> has no commits yet, so base <base> names no commit. Make a first commit on <base>, push it to origin, and queue again. Nothing was queued.` The base is the repository's default branch, else `main`. Without `origin`, the message leaves out `, push it to origin,`. The Bridge never makes that commit. A failed `rev-list` does not block queuing.

Otherwise it finds the target repository as `delegate` does, through Charts, else `--repo-path`, and reads its `origin` remote without credentials. It records the branch, harness type, harness model, review request, and the remote, when there is a recordable one and none is recorded yet, then runs `logbook queue`. It writes only values that differ. Re-queuing with the same values makes no changes. Omitted model and review options keep their recorded values. `--model default` clears the stored model; `--review` records `yes`, and `--no-review` records `no`. A changed or omitted target machine updates only the target. JSON output and the message name the selected model and review request.

`bridge unqueue` runs `logbook unqueue`. If a claim blocks it, the error code is `claim-held` and the exit code is 3. The failure message is in `error.message`; only the change owner releases a claim, with the Logbook's `logbook-status` skill.

## Delegate

The `bridge-delegate` skill agrees the branch, base, and harness type with the change owner, then runs:

```bash
bridge delegate <change-id> --branch <branch> --base <ref> [--harness-type <pi|claude>] [--model <name>] [--repo-path <path>] [--resume [--with-review]] [--review] [--timeout <seconds>] [--json]
bridge delegate <repository-id>/<slug> --unrecorded --branch <branch> --base <ref> [--harness-type <pi|claude>] [--model <name>] [--repo-path <path>] [--resume [--with-review]] [--review] [--timeout <seconds>] [--json]
```

A watcher delegates a queued change the same way, with the recorded branch, harness type, model, and review request; see [Watch](watch.md#watch). `bridge delegate` stays the fallback, and delegating a queued change by hand is allowed: its claim makes the watcher skip the change.

A recorded change ID has the form `<KEY>-<NNNN>`, such as `NBR-0006`. `--unrecorded` reads an unrecorded change from its temporary folder instead of the Logbook. Without it, `delegate` accepts only a change ID.

`--review`, with or without `--resume`, tells the agent to add the `nautilus-review` label to the merge request; see [Review label](#review-label). `--with-review` gives a resumed agent the change's latest review report and is valid only with `--resume`; without it, it is a `usage` error with exit code 1. See [Resume with the review](#resume-with-the-review).

### Branch and base

- **Branch**: if the Logbook already records a branch, keep it. Otherwise, follow the target repository's branch rules when it has them. Otherwise, a recorded change uses `<type>/<scope>_<slug>`. An unrecorded change uses the ticket named by the change owner, else `<ticket key>-0`, else `<repository key>-0` with the key from the repository's Logbook key record (`logbook key list --repo <repository-id> --json`), skipped when the Logbook is unavailable or has no record; only when none exists, use `<type>/<slug>`. See [Ticket scope](#ticket-scope). The agent proposes the type and the change owner confirms it.
- **Base**: the repository's `default-branch` from Charts. Without Charts, the repository's `origin/HEAD`, else `main`. The skill shows it to the change owner before running the command. This base as given stays the merge request target.
- **Harness type**: `--harness-type pi` or `--harness-type claude`. The skill reads saved defaults with `bridge settings --json`. It uses the recorded type when set, else the saved type, and Pi only when neither is set. The skill asks the change owner and shows the type with the branch and base. On a resume, the option is left out unless the change owner names one; a resume without it uses the harness the live agent names, else the recorded type, else the saved type, and Pi only when none is saved. Any other value, or `--agent`, is a usage error before anything is created.
- **Harness model**: `--model <name>` selects a model from this machine's list, which `bridge describe --json` publishes. Claude offers `default`, `opus`, `sonnet`, and `haiku`. Pi offers `default` and the IDs in `${XDG_CONFIG_HOME:-~/.config}/nautilus-bridge/harness-models.json`, for example `{"pi":["openai/gpt-5"]}`. `default` starts the harness without `--model`. A missing file gives Pi only `default`; an unreadable or invalid file does the same and adds a warning. A model not in the list is a `usage` error that names the valid models and stops before the claim. Non-default models need herdr-core; Herdr TUI refuses them before the claim. When no model is given or recorded, the saved `harness_model` applies only when the harness type in use matches the saved type; otherwise the model is `default`. On resume, a new agent uses the given model, else the recorded model, else this saved fallback. A live agent is not restarted; for a non-default model the result warns `the harness model applies only when a new agent starts`.
- **Review request**: `--review` records `yes`, and `--no-review` records `no`. Omit both to keep the recorded choice. The watcher adds the review label when the request is `yes`.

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
5. When `origin` exists, it checks for the exact remote branch with `git ls-remote --exit-code --heads origin refs/heads/<base>`. When the branch exists, it fetches only that branch into `origin/<base>`, then uses that ref for the constitution check and for a new worktree. Another process, such as a Git client's background fetch in the main checkout or a worktree, can update the same ref at the same moment, and Git then refuses with `cannot lock ref`. So when the fetch fails, it reads the ref with `git rev-parse --verify --quiet refs/remotes/origin/<base>`, and the fetch counts as successful when the ref names the commit that `ls-remote` reported. Otherwise, after a `cannot lock ref` error, it waits one second, fetches once more, and checks the ref again. It never retries more than once. When the branch does not exist, or there is no `origin`, it uses the base as given without a warning. A different lookup or fetch failure, including a timeout, stops before the claim and any Herdr call. The error names the repository, base, and Git error. It then checks that the resolved ref names a commit with `git rev-parse --verify --quiet <ref>^{commit}`, so a remote branch, a local branch, a tag, or a commit hash passes. Otherwise it stops before the claim, the default-branch fast-forward, and any Herdr call with `error.code: usage`, exit code 1, and `Base <base> does not name a commit in <repository path>. Nothing was delegated.` When the repository has no commits on any ref (`git rev-list -n 1 --all` prints nothing), as a new repository made by `git init` does, the message instead tells the change owner how to fix it: `<repository path> has no commits yet, so base <base> names no commit. Make a first commit on <base>, push it to origin, and delegate again. Nothing was delegated.` Without `origin`, it leaves out `, push it to origin,`. The Bridge never makes that commit. A failed `rev-list` keeps the first message. The watcher logs these messages for a queued change as `skipped:` and tries the change again on the next poll. The base as given stays the report's base and the merge request target.
6. With `--resume`, it first stops with `refused` when the change was started on the other backend: hc terminals labelled with the change ID mean herdr-core. Only hc is asked, so inside herdr-core a change is never named as Herdr TUI's; a worktree without an hc terminal for the change is handled as an existing worktree. A change stays on the backend that started it. Before the claim, a new delegation checks whether this machine already has a worktree for the branch. A match stops with `worktree-exists` (exit code 3); `error.message` names the path and the full resume command, and `error.details` includes `worktree` and `resume_command`. The resume command is `bridge delegate <change-id> --resume --branch <branch> --base <base>`, followed by `--harness-type <type>` when the harness type is known: the one given with `--harness-type`, else the recorded change's. Nothing is claimed, recorded, or sent. On herdr-core, Bridge then makes sure the target repository has a [repository space](herdr-setup.md#herdr-core) before the claim; a failure adds a warning and delegation continues. Next, still before the claim, it runs the [harness check](herdr-setup.md#the-harness-check) for the harness it will start: `claude auth status` must report `loggedIn: true`, and `pi --list-models` must list at least one model. Without `--harness-type`, a resume checks and starts the harness that the existing agent names, its Herdr pane agent or its hc `nautilus.harness` label; without a live agent, the recorded change's `harness_type`; else Pi. An unrecorded change has no recorded harness type. A recorded harness type that is not `pi` or `claude` stops with `error.code: usage`. A Logbook read that fails stops before the claim with the Logbook's error and `Nothing was delegated.`, so a resume never falls back to Pi in place of the recorded harness. A failed check stops with `error.code: external`, exit code 4, and `claimed: false`; the message names the harness, the cause, and the fix, for example `Pi has no model on this machine (pi --list-models prints "No models available"). Start pi and use /login, or configure a model, then try again. Nothing was delegated.` The after-claim check stays as a guard for a worktree created between the checks. When the harness is Claude and the change owner turned on `bridge settings --trust-repository on`, it then records Claude's [repository trust](herdr-setup.md#claude-and-repository-trust) for the main checkout in `~/.claude.json`, so Claude does not stop at its trust question; the report's `trusted_repository` names the main checkout when it wrote the flag, and a failed write adds a `trust_warning` and a warning and delegation continues. `bridge trust <local path>` records it once for one repository, whatever the setting. A recorded change then uses `logbook claim <change-id> --machine <name>` before Bridge creates or opens the branch worktree. With a recordable `origin` remote, the claim also records `--remote` and `--branch`; it removes credentials from the remote first. If a recorded remote or branch differs, it stops before the claim with `error.code: branch-mismatch`. When this machine already holds the claim without a remote, for example from the watcher for a change queued without one, it claims again without new fields and records the remote after it. A resume on the claiming machine claims again, which changes nothing. When another machine holds the claim, it stops with `error.code: claim-held` and the Logbook's `error.message`, which names that machine, for example `cannot claim NBR-0006: it is claimed by laptop-2. Nothing was delegated.` The exit code is 3. Nothing is created. Any other claim failure also stops before Herdr and shows `error.message`. A sync warning is shown, and delegation continues. A later stop keeps the claim. The `claimed` field is false before a successful claim and true after one; failures include it in `error.details`. An unrecorded delegation does not claim, so it reports false. The watcher result also carries `claimed` and the error code. A repository without `origin`, or an origin the Logbook cannot record, claims with the machine name only; delegation continues with a warning when the origin cannot be recorded. An unrecorded change runs no claim. After a successful claim with an `origin` remote, and before it records the remote, it reads the change again with `logbook show <change-id> --json` and builds the [document links](#document-links) from `remote_location`, so they pin the pushed claim commit.
7. For a new delegation, after any claim and before it prepares the agent, it tries to fast-forward the main checkout's local default branch to `origin/<default branch>`. The default branch is the Charts value, else the branch `origin/HEAD` points to, else `main`. This does not change the change's base or its merge request target. When the base fetch already fetched this branch, it does not fetch it again. Its own fetch checks the ref and retries once after `cannot lock ref`, as the base fetch does. It keeps the local branch and files unchanged when there is no `origin` remote or no matching remote branch; the fetch fails or times out; there is no local branch; the local branch has commits that `origin` does not contain; the default branch is checked out in another worktree; the default branch is checked out in the main checkout with uncommitted tracked-file changes; or Git refuses the fast-forward. It reports one `kept local <branch>: <reason>` warning and continues with the usual exit code. A resume does not fetch or update the default branch.
8. Prepares the agent pane, which looks for an existing Herdr worktree for the branch, or a Git worktree inside herdr-core:
   - **None**: Herdr TUI creates a worktree-backed workspace from the base. On herdr-core, Bridge creates the Git worktree at the usual checkout path and starts hc there.
   - **Exists, agent working or blocked**: stops and reports the workspace and agent status. It never starts a second agent.
   - **Exists, agent idle, done, or missing**: stops unless `--resume` is given. The skill asks the change owner before adding it. With `--resume`, it keeps the agent already in the worktree and sends the resume prompt. It stops if `--harness-type` names a different agent, or if Herdr does not name the worktree's agent as one it knows and `--harness-type` is not given.
9. Renders the prompt for the agent pane's mode and harness type, and sends it through the agent pane.
10. Prints the Herdr workspace when it is available, the worktree, branch, agent, and agent status, and `trusted in Claude: <path>` when it recorded Claude's trust. On herdr-core, it reports the checkout and hc status.

Inside the helm, `src/stations/helm/agent-pane.ts` holds the Herdr TUI side of a delegation behind two steps. Shared Herdr worktree operations live in `src/stations/helm/worktree.ts`. `prepare` finds or creates the worktree and its pane, applies the resume rules, and gets the agent ready. `send` sends the prompt and reads the final status. Each returns a failure with its message and report details instead of stopping, and `delegate` turns it into the report. The tests use an in-memory Herdr, and the `delegate` tests use a fake agent pane.

Inside herdr-core, the hc agent pane (`src/stations/helm/hc-agent-pane.ts`) takes its place behind the same two steps, and is the only helm file that runs `hc`. On herdr-core the Bridge never runs `herdr`, and does not start or call herdr-app. Before a direct or queued claim and on resume, Bridge makes sure herdr-app has a repository space for the main checkout: it reuses any live hc terminal with a `herdr.space` label that started there, or starts one idle, kept shell labelled `herdr.space=nautilus-repo-<repository-id>` and `nautilus.role=repository`. A failure is a warning. Bridge creates the Git checkout at `~/.herdr/worktrees/<repository folder>/<branch, lower-cased, "/" replaced by "-">`. Cleanup ends the change's hc terminals and removes the checkout and branch with Git, also a checkout that Herdr once opened as a child workspace, and keeps the repository space. The `herdr.space=nautilus-<change-id>` terminal label stays unchanged, also on review terminals. herdr-app remains optional for viewing; closing a change's space ends its terminals, including a working agent.

To prepare the agent in a new pane, the agent pane polls the pane and answers what it shows, as [The harness picker](herdr-setup.md#the-harness-picker) in the Herdr setup lists.

The started agent's name always meets Herdr's rule (a lowercase letter first, then lowercase letters, digits, `-`, or `_`, 1 to 32 characters). A recorded change's agent is named after its change ID in lowercase. An unrecorded change's agent joins the repository ID and the slug with `_`, gets the prefix `u_` when that starts with a digit, and when it is longer than 32 characters keeps its first 25 characters followed by `_` and the first 6 hexadecimal characters of the SHA-256 hash of the change ID. In rare cases a cut name equals the name of another change; Herdr then refuses the second start, and `delegate` reports its error. Here, `blocked` means that a prerequisite is not done. It is not the Herdr agent status `blocked`.

### Prompt sending

A blocked agent stops the command before the prompt is sent, such as Claude asking whether to trust the new folder, or Pi without a model. `blocked` stays a hard stop, and a claim made before it stays. The failure quotes the last 5 non-blank lines of the agent's screen, read with `herdr pane read <pane> --source recent-unwrapped --format text` or `hc read <address>`, as an indented block after "No prompt was sent.", then gives a hint for the harness that was used: the folder-trust question for Claude, and logging in to a provider with `/login` or configuring a model for Pi. Pi never gets the folder-trust hint. When the screen cannot be read, the failure says `The agent's screen could not be read: <error>.` and still gives the hint. Inside herdr-core, the hint names the terminal with `hc attach <address>`. See [Blocked agents](herdr-setup.md#blocked-agents). [docs/herdr-setup.md](herdr-setup.md) explains the Herdr TUI and herdr-core setups and how to add an agent.

If no agent becomes ready within the timeout, `delegate` stops and reports the workspace so the change owner can check it.

Inside Herdr TUI, before each send attempt, the agent pane checks that the expected agent is in the pane's foreground. Herdr can refuse a prompt before queuing it if it exceeds the terminal's 1,024-byte line-input limit. In that case, the agent pane waits and retries within the existing timeout while the same agent stays idle and in the foreground. It stops on other send failures. It never resends a prompt Herdr accepted.

The worktree and the agent's state in Herdr or hc are the run record. The Bridge stores no run data.

### Delegation prompt

`delegate-prompt.md` in `templates/` holds the wording of the delegation and resume prompts; read it for what the agent is told. This section names what `delegate` fills in and why. Each `# ` heading in the template is a section, and `delegate` stops before any Herdr call when one is missing, even one this delegation does not use.

- **Opening**: `# Opening: delegate` or `# Opening: resume`, by the mode the agent pane reports, with the worktree, branch, and base, and "the tasks" or "the remaining tasks".
- **Document reading**: for a recorded change, the `logbook show <change-id> --document <kind> --json` commands; for an unrecorded change, the absolute paths of its temporary files. The [review](review.md) prompt reuses this text. The prompt does not ask the agent to check document statuses, because `delegate` refuses a change whose documents are not approved ([session rule II](../RULES.md#ii-delegate-only-on-direct-request)). The agent reads the documents once. Before each task it reads the files its `Files:` line names first, and another file only after a search shows the task needs it, so a task list keeps working whatever detail its tasks carry and a file missing from `Files:` costs no workaround. Changing a file outside `Files:` within the specification's scope, such as a test, a caller, or an entry point, is not a **Plan deviation**.
- **Commits**: for a recorded change, `# Commits` with the header scope and any `Change:` trailer from [Ticket scope](#ticket-scope); for an unrecorded change, `# Commits: unrecorded`. The Library entry `work/delegated-commit-message-layout` records the layout.
- **Constitution**: `# Constitution` when the target repository has a `CONSTITUTION.md` in its checkout or at the base, and nothing otherwise ([session rule III](../RULES.md#iii-the-target-repositorys-constitution-comes-first)).
- **Report**: the agent reports its changed files, marking each that no task's `Files:` line names with one reason, its **Plan deviation**s, and an **Acceptance trace**, and stops before pushing when a criterion has no evidence.
- **Review warning**: `# Review`, or `# Review: label` with `--review`. No implementation agent reviews its branch. The warning ends with the next step for the change owner:
  - A recorded change with a recorded branch: the watcher marks it done after the merge. See [Watch](watch.md#watch) and [Once](watch.md#once).
  - A recorded change without a recorded branch, because the repository has no `origin` or one the Logbook cannot record: the Logbook's `logbook-status` skill.
  - An unrecorded change: nothing to mark done.
- **Merge request**: `# Merge request` with an `origin` remote, else `# Merge request: no remote`. Its host steps come from `# Merge request: gh` for a `github.com` origin and `# Merge request: glab` for any other host, so the agent reads only the commands it can run. For an origin of unknown form, `# Merge request: unknown host` gives both. The title is `<change-id>: <specification title>`, or the specification title alone for an unrecorded change. The merge request is a draft with the `nautilus` label, assigned to the change owner and given no reviewer, so the change owner checks the AI-generated code before asking colleagues to review it.

### Review label

With `--review`, `delegate` fills `# Merge request: review label` into the merge request step for a recorded change with an `origin` remote, with the host steps from `# Merge request: review label: gh` or `# Merge request: review label: glab`, chosen as above. While the `nautilus-review` label is set, the [watcher](watch.md#reviews) on the machine that holds the change reviews each new head commit. Without an `origin` remote, or for an unrecorded change, the watcher cannot review the change, so `delegate` fills in `# Merge request: review without remote`, which points to `bridge review`.

### Resume with the review

With `--resume --with-review`, `delegate` finds the change's latest [review report](review.md#the-review-report), whatever its commit, before the claim and before any Herdr call. Without a report on this machine, or when the latest review is `incomplete`, it stops with `error.code: review-missing` and exit code 1, and nothing is claimed or sent. Otherwise it fills `# Resume: review` into the prompt after the tasks to implement, with the reviewed commit, the verdict, and the absolute path of each axis file.

### Document links

For a recorded change, `delegate` fills `# Merge request: document links` into the merge request step: the change ID and links to the specification, plan, and task list for a `## Nautilus` section at the end of a new merge request's body. It builds the links after the claim from `remote_location` in `logbook show --json`, so they pin the volume commit that holds the claim: `https://<host>/<path>/blob/<commit>/<document path>` on `github.com`, and `https://<host>/<path>/-/blob/<commit>/<document path>` on every other host. An `ssh://`, `user@host:path`, or `https://` volume remote becomes `https://<host>/<path>`, without the user, the port, or `.git`. The section is left out without a note for an unrecorded change, a volume without a remote (`remote_location: null`), or a Logbook that does not return `remote_location`. A volume remote of another form, or a failed read after the claim, leaves the section out and adds a warning to the report that the merge request has no document links. The [watcher](watch.md#delegation) logs this warning, so a queued change whose links are left out gets a note in the watcher log. Reviewers need access to the volume's remote to follow the links; the change owner grants it.
