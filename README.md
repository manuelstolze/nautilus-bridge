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

The Bridge is where work is ordered. It drafts the specification and plan for a change to one target repository with the change owner. After the change owner approves them, `bridge-specify` continues with the task list in the same session. The change owner approves the task list separately. `bridge-tasks` can also start alone. On explicit request, the Bridge delegates the approved change to one implementation agent in a separate Herdr worktree.

The Bridge also keeps [the overview of all Nautilus modules](guide/overview.md).

## Service map

```mermaid
flowchart LR
    Bridge[nautilus-bridge]
    Logbook[(nautilus-logbook)]
    Charts[(nautilus-charts)]
    Library[(nautilus-library)]
    Herdr[Herdr TUI or herdr-core]

    Bridge -.->|documents and approvals| Logbook
    Bridge -.->|repositories and paths| Charts
    Bridge -.->|knowledge| Library
    Bridge -->|delegation| Herdr
```

Solid lines are required. Dashed lines are optional: the Bridge works without `nautilus-logbook`, `nautilus-charts`, and `nautilus-library`.

## Stages

A change passes through three stages: specify and plan, tasks, and delegate. `bridge-specify` continues into `bridge-tasks` after the change owner approves the specification and plan. The task list still needs its own approval. See [docs/structure.md](docs/structure.md#stages). Without the Logbook, or on request, a change is an [unrecorded change](guide/changes.md#unrecorded-changes) that lasts only until the computer restarts. After delegation, the implementation agent can open a draft merge request, as the [delegation prompt](guide/delegate.md#delegation-prompt) sets out. For a recorded change, its body ends with a `## Nautilus` section that links the approved specification, plan, and task list; see [Document links](guide/delegate.md#document-links).

## Use

Run `bridge deck init` once on each machine. It sets up your [deck](GLOSSARY.md), `~/nautilus` by default, the folder where Nautilus agent sessions start; see [The deck](guide/changes.md#the-deck). Ask the Bridge agent, for example Pi or Claude, in a session on the deck:

- "Specify a change to `<repository>`: …" starts `bridge-specify`. The agent sets up with `bridge prepare`, then grills the change with domain modeling until it is clear, while a background subagent explores the code when the harness offers subagents. It drafts the specification and plan, with the plan's decisions, for approval. After approval, it checks the Library version and offers Library drafts in one question that names the shelf to draft on, without a candidate picker, then has `bridge-tasks` draft the task list in a fresh-context subagent, or inline without subagents, and asks for its approval in the same session.
- "Draft the tasks for `<change-id>`" starts `bridge-tasks` alone, inline. After specification and plan approval, `bridge-specify` starts it automatically. Each task names the files it reads or changes in a `Files:` line.
- "Delegate `<change-id>`" starts `bridge-delegate`. Run it inside Herdr TUI or herdr-core. The Bridge delegates only when the change owner asks for it directly or has queued the change.
- "Onboard `<repository>` into Charts" starts [`bridge-charts-onboard`](.agents/skills/bridge-charts-onboard/SKILL.md). It also answers "ingest" or "register" and covers repositories, systems, and externals. It proposes field values from similar entries and the repository, clones the repository only after you confirm the folder, asks you to confirm all values at once, and hands the entry to `bridge-charts` or Charts' own `charts` skill.
- "Update a repository in Charts" starts [`bridge-charts`](.agents/skills/bridge-charts/SKILL.md). It updates entries with `charts set` and adds handed-off ones with `charts add`; it never touches a repository key, which the Logbook records. For example, ask it to "Set the owner of `<repository>` to `<owner>`." Use Charts' own `charts` skill for systems and external services.
- Add "as an unrecorded change" to a specify, tasks, or delegate request, for example "Specify an unrecorded change to `<repository>`: …". Unrecorded changes are named `<repository-id>/<slug>`.

Run `bridge view [--no-watch]` in a terminal to see the changes in a viewer that writes nothing itself. It needs the Logbook with at least one volume. It shows each volume's sync status and the latest Logbook sync warning. Press `s` in the list or reader to force the next Logbook read to sync every volume; the viewer still writes nothing. Unless you set `--no-watch`, the viewer starts a watcher on this machine when none is already running and stops its own watcher on quit. Press `w` on the watcher log screen to start or stop the viewer's watcher; it does not stop a watcher started elsewhere. Press `,` to open the settings screen, where `Enter` changes and `r` resets this machine's watcher settings, each through `bridge settings`. The watcher writes each event as one OpenTelemetry log record with an event name and severity to daily `watch-YYYY-MM-DD.jsonl` files and keeps the last 14 UTC days. Read them with `bridge watch --log [--date <YYYY-MM-DD> | --follow] [--json]`. It no longer writes plain-text `watch-YYYY-MM-DD.log` files; retention deletes the old ones. See [View](guide/view.md#view) and [Watch](guide/watch.md#watch).

To check the agent readiness of repositories in Charts, use the Lookout module: `lookout check` and `lookout view`.

Run `bridge specify <repository-id> --readiness [--harness-type pi|claude|copilot] [--json]` inside Herdr TUI or herdr-core to fix a repository that the Lookout flags. It checks that Charts lists the repository and runs the harness check, then opens one agent session, Claude by default, in the repository's herdr-app space or Herdr TUI workspace, with your deck as its working directory; without a deck it stops with `deck-missing`. The session gets the request to make the repository agent-ready with `bridge-specify`, which reads `lookout suggest` when the Lookout is available. It only clarifies and drafts; you approve as usual. With `--json` it prints `repository`, `backend`, `harness_type`, and `space`.

Run `bridge review <change-id>` inside Herdr TUI or herdr-core to start an advisory review of a delegated change. It opens one review agent per review axis, Spec and Standards, each in its own tab or hc terminal in the change's worktree, and the viewer shows the verdict. A merge request with the label `nautilus-review`, which `bridge delegate --review` has the agent add, gets this review for each new head commit from the watcher, up to `--max-reviews` at once, 1 by default; `bridge delegate --resume --with-review` gives a resumed agent the latest review report. The change owner still checks every merge request. See [Review](guide/review.md).

Run `bridge prepare <repository> [--unrecorded] [--repo-path <path>] [--json]` to resolve repository facts before specifying; `bridge-specify` runs it as its first step. It only reads Charts, the Logbook, and the target repository. Its `needs_owner` list names decisions for the change owner; see [Prepare](guide/changes.md#prepare) for its output fields and codes.

After task approval, `bridge-tasks` proposes this line: `Queue <change-id> on <branch> with <harness-type>, model <model>, review <yes|no>? (yes / change / no)`. Only `yes` queues the change. `change` lets the change owner edit the branch, harness type, model, or review request and confirm again; `no` or no answer queues nothing. The queue command is `bridge queue <change-id> --branch <branch> --harness-type <pi|claude> --model <model> [--review|--no-review] [--machine <name>|--any-machine]`. Use `--review` for a yes review request or `--no-review` for no. By default the change targets the machine that queues it, and only that machine's watcher delegates it. `--machine <name>` targets another machine; `--any-machine` queues it without a target, and a watcher delegates such a change only when its `bridge settings --delegate-untargeted on` is set. `bridge unqueue <change-id>` removes it until it is claimed; see [Queue](guide/delegate.md#queue). `bridge describe --json` lists the models available on this machine: Claude aliases are built in, and Pi IDs come from `${XDG_CONFIG_HOME:-~/.config}/nautilus-bridge/harness-models.json`. `default` starts the harness without `--model`. Non-default models work only in herdr-core; Herdr TUI refuses them.

Claude asks once per repository whether to trust it, and stops a delegation until someone answers. Run `bridge trust <local path>` to record that trust for one repository, or `bridge settings --trust-repository on` to have `bridge delegate`, the watcher, `bridge review`, and `bridge specify` record it before Claude starts; `bridge settings` shows the setting. See [Claude and repository trust](guide/herdr-setup.md#claude-and-repository-trust).

Run `bridge watch` in a Herdr TUI pane or a herdr-core terminal on each machine. From another process, pass `--backend hc` or `--backend herdr`; the selected backend must answer. Without this option, `bridge watch` still detects the backend from the environment. The watcher records merge requests, marks a recorded change done when its merge request is merged, and cleans up the change's worktree on the machine that holds it. When Charts does not list a change's repository, the watcher skips cleanup and delegation and logs the skip once. During delegation, it makes no claim; any other Charts failure stops it. It also claims ready queued changes for its machine and delegates them, up to `--max-agents` changes per machine, 3 by default; see [Watch](guide/watch.md#watch). It skips a queued change whose harness is not installed or whose model is missing from this machine's list, makes no claim, and logs the skip once. It needs at least one of `gh` and `glab` installed and logged in, and skips changes on the host of a missing one. When no watcher runs, `bridge watch --once` runs one poll without delegation: it records merge requests and marks merged changes done at once; see [Once](guide/watch.md#once).

A machine claims changes under its name: `NAUTILUS_MACHINE` when it is set, otherwise its lowercased host name. Set `NAUTILUS_MACHINE` when two machines may have the same host name, or when the host name has characters the Logbook does not accept, such as `_`. `bridge delegate` claims the same way.

## Requirements

| Needs | Without it |
| --- | --- |
| [Node 26 or later](docs/overview.md#toolchain) | The Bridge does not run. |
| [Herdr](https://herdr.dev): Herdr TUI (`herdr` 0.9.5 or a later 0.9 release) or herdr-core (`hc` 0.1.22 or a later 0.1 release) | Delegation is not possible. The other stages work. |
| [`gh`](https://cli.github.com) or [`glab`](https://gitlab.com/gitlab-org/cli), logged in | The implementation agent cannot open a merge request, and the watcher cannot find one, on GitHub or GitLab. `bridge watch` needs at least one, logged in, refuses to start without either, and skips changes on the host of a missing one. |
| [`nautilus-logbook`](https://github.com/manuelstolze/nautilus-logbook) | The Bridge offers an unrecorded change, kept in the temporary folder until a restart. |
| [`nautilus-charts`](https://github.com/manuelstolze/nautilus-charts) | `bridge-charts-onboard` guides new entries and hands them off. `bridge-charts` updates repository entries and adds handed-off ones through `charts add` and `charts set`; the Logbook, not Charts, records repository keys. Use Charts' own `charts` skill for systems and external services. Without Charts, `bridge-specify` asks the change owner for the repository ID and local path; see [`bridge-specify`](.agents/skills/bridge-specify/SKILL.md). |
| [`nautilus-library`](https://github.com/manuelstolze/nautilus-library) | The Bridge skips the knowledge lookup and drafting. |

The Bridge finds these modules as [Finding modules](guide/overview.md#finding-modules) describes, and calls them through the [module command contract](guide/overview.md#calling-modules).

## Setup

These steps set up the Bridge. [Getting started](guide/overview.md#getting-started) sets up all modules.

Install the Bridge with Homebrew. First add the tap and run `brew trust` for it, as [the tap repository](https://github.com/manuelstolze/homebrew-nautilus) describes. Then:

```bash
brew install manuelstolze/nautilus/nautilus-bridge
bridge deck init
```

Update with `brew upgrade nautilus-bridge`, as [Update the Bridge](guide/operations.md#update-the-bridge) sets out, and remove it with `brew uninstall nautilus-bridge`; see [Uninstall](guide/operations.md#uninstall).

If you linked a checkout's command before, remove the old `~/.local/bin/bridge` link, before or after installing with Homebrew, so that it does not hide the installed command. Then run `bridge deck init` again so that the deck links point at the installed Bridge.

`bridge deck init [path] [--force]` sets up the deck. Start your agent sessions there. Run it again after every update: it adds and repairs links, refreshes the Bridge block of `RULES.md`, removes links the deck no longer has, and keeps files you edited unless you pass `--force`.

To delegate, install Herdr TUI or herdr-core and start your agent session on the deck inside it, as described in [guide/herdr-setup.md](guide/herdr-setup.md). The same guide explains how to choose the harness type and model per delegation.

## Development setup

Use a checkout to work on the Bridge itself, not to install it.

```bash
git clone https://github.com/manuelstolze/nautilus-bridge.git
cd nautilus-bridge
npm ci
npm run check
node bin/bridge.js --version
```

Run the checkout's command with `node bin/bridge.js`. To have the Bridge call a checkout of another module, set `NAUTILUS_LOGBOOK`, `NAUTILUS_CHARTS`, or `NAUTILUS_LOOKOUT` to its path; see [Finding modules](guide/overview.md#finding-modules). A deck made from a checkout with `node bin/bridge.js deck init` links into it, so the branch checked out there decides which skills the deck sees.

Skills live in `.agents/skills/`. For Claude Code, their links in `.claude/skills/` are tracked. To add a link for a new skill, run:

```bash
ln -s ../../.agents/skills/<path> .claude/skills/<name>
```

For example, `bridge-charts-onboard` is linked with `ln -s ../../.agents/skills/bridge-charts-onboard .claude/skills/bridge-charts-onboard`.

On Windows, enable Developer Mode and run `git config --global core.symlinks true` before cloning. Otherwise, Git checks out symlinks as text files.

## Rules

[CONSTITUTION.md](CONSTITUTION.md) holds the Bridge's mandatory rules, including what the Bridge is and is not responsible for.

## More

- [docs/structure.md](docs/structure.md): stages, approval, and the Bridge's design.
- [guide/delegate.md](guide/delegate.md): the `queue`, `unqueue`, and `delegate` commands and the delegation prompt.
- [Ticket scope](guide/delegate.md#ticket-scope): the branch and commit scope rule.
- [guide/watch.md](guide/watch.md): the `watch` command and `watch --once`.
- [guide/view.md](guide/view.md): the `view` command.
- [CONSTITUTION.md](CONSTITUTION.md): the mandatory rules.
- [GLOSSARY.md](GLOSSARY.md): the terms the Bridge uses.
- [CONTRIBUTING.md](CONTRIBUTING.md): how to change the Bridge.
