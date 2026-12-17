# Herdr setup

`bridge delegate`, `bridge review`, and `bridge watch` run inside [Herdr](https://herdr.dev): either Herdr TUI (`herdr`) or herdr-core (`hc`), the terminal core under herdr-app. Both work while the change owner moves to herdr-core. Herdr TUI support is to be removed later, but no change plans it yet. The Bridge picks the backend from where it runs: herdr-core when `HC_TERMINAL_ID` is set, even when an inherited `HERDR_ENV` is also set, else Herdr TUI when `HERDR_ENV` is `1`. Outside both, these commands stop with `not-in-herdr`, except `bridge watch --once`. The `bridge` and module commands must be on `PATH`; see [module setup](overview.md#getting-started).

Watcher limits and the poll interval are per-machine settings. `bridge settings` shows and changes them. A running watcher reads changes live. `bridge watch --status` shows agent and review slot counts, and `bridge watch --poll-now` requests a poll. Saved harness defaults guide `bridge queue` and `bridge delegate` when a change has no recorded or given choice; see [Watch](watch.md#watch) and [Queue and delegate](delegate.md#queue-and-delegate).

This guide explains how to set up Herdr TUI so the change owner can choose the harness type, Pi, Claude, or Copilot, that runs the implementation agent, for each delegation and for worktrees opened by hand, and how to set up [herdr-core](#herdr-core).

A change stays on the backend that started it. `bridge delegate --resume` and `bridge review` of a change started on the other backend stop with `refused` and name the backend to use, and the watcher cleans up a merged change on the backend that started it; see [Cleanup](watch.md#cleanup).

## Install Herdr TUI

1. Install Herdr as described on [herdr.dev](https://herdr.dev). The Bridge needs `herdr` 0.9.5 or a later 0.9 release; with another version, a command that opens a Herdr workspace stops with a message that names it.
2. Install the agents you want to delegate to, `pi`, `claude`, or `copilot`, so that they start from a shell prompt, and log each in to a model; see [The harness check](#the-harness-check).
3. Open your [deck](changes.md#the-deck) in Herdr and start your agent session there. Herdr sets `HERDR_ENV=1` in its panes.

The harness picker, plain Herdr, and Herdr Plus below apply to Herdr TUI only.

## Harness models

`bridge describe --json` lists this machine's harness models. Claude offers `default`, `opus`, `sonnet`, and `haiku`. Pi and Copilot offer `default` and the IDs in their lists in `${XDG_CONFIG_HOME:-~/.config}/nautilus-bridge/harness-models.json`, for example `{"pi":["openai/gpt-5"],"copilot":["gpt-5"]}`. `default` starts the harness without `--model`. A missing file gives Pi and Copilot only `default`, and so does a file without a `copilot` list; an unreadable or invalid file gives the same list and a warning. `bridge settings` saves this machine's default harness type and model. Queue and delegate use those values only when a change has no recorded or given value; a saved model applies only when the harness type in use matches the saved type.

`bridge queue --model <name>` records a model for the watcher. `bridge delegate --model <name>` selects a model for a direct delegation. Models other than `default` need herdr-core. Herdr TUI refuses them before it claims the change. On herdr-core, a new agent starts with `--model <name>` and its terminal has the label `nautilus.model=<name>`. A resume with a live agent keeps its current model and warns that the selected model applies only when a new agent starts.

## The harness picker

`scripts/start-agent.sh` is the harness picker. Run in a pane, it prints one line and waits, without a time limit, for one key:

```text
Nautilus harness type? [p] pi  [c] claude  [g] copilot  (Enter = pi)
```

`p` or Enter starts Pi, `c` starts Claude, `g` starts Copilot, and any other key shows the line again. The picker then replaces itself with the chosen agent, started as you would start it by hand: `pi`, `claude`, or `copilot`, with no extra options. The exception is Copilot in a pane that sets `NAUTILUS_HARNESS_ALLOW_ALL=1`: the picker then starts `copilot --allow-all-tools`, so an unattended implementation or specify agent does not wait for tool approvals. The example layout sets the variable; the Bridge never sets it for review panes, which stay read-only ([ADR 0049](../docs/adr/0049-the-bridge-records-copilot-trust-and-starts-implementation-agents-with-all-tools-allowed.md)).

`bridge delegate --harness-type <pi|claude|copilot>` picks the harness type for you, and a watcher picks the one recorded with `bridge queue`. In the new worktree's first pane it waits for one of three outcomes:

| The pane shows | The Bridge |
| --- | --- |
| The harness picker | Presses the key for the requested harness type. |
| An agent started directly by a layout | Continues if it is the requested agent. Otherwise it stops, sends nothing, and points to this guide. |
| Neither, only a shell prompt, after 10 seconds | Starts the requested agent in that pane with `herdr agent start`. |

[What `delegate` does](delegate.md#what-delegate-does) describes the rest of the delegation.

## Plain Herdr

Nothing to install. Without a layout, a new worktree opens at a shell prompt, and the Bridge starts the requested agent there. Worktrees you open by hand get a plain shell; run `scripts/start-agent.sh` yourself if you want the picker.

## Herdr Plus

Herdr Plus applies a worktree layout every time a worktree is created or opened, both by `bridge delegate` and from the projects picker. Its first tab lands in the worktree's first pane, where the Bridge looks for the harness picker.

1. Copy [`templates/herdr-plus-worktree.toml`](../templates/herdr-plus-worktree.toml) into the Herdr Plus worktrees folder, usually `~/.config/herdr/plugins/config/cloudmanic.herdr-plus/worktrees/`, for example as `default.toml`.
2. Replace `<path to nautilus-bridge>` with the absolute path of your `nautilus-bridge` checkout. If the path contains spaces, put it in single quotes inside the command.
3. Open a worktree from the projects picker. Its first tab shows `Nautilus harness type?`.

The example layout uses `repo = "*"`, so it applies to every repository. A layout for a specific repository overrides it for that repository; change that layout as described below if you want the picker there too.

## Changing an existing layout

If your layout's first tab starts an agent directly, for example `exec pi`, `bridge delegate --harness-type claude` stops for that repository. Replace the agent with the picker and keep your own steps before it:

```toml
[[tabs]]
name = "Agent"
command = "my-setup-step && exec env NAUTILUS_HARNESS_ALLOW_ALL=1 <path to nautilus-bridge>/scripts/start-agent.sh"
```

Keep the picker in the first tab, so it lands in the worktree's first pane.

## herdr-core

herdr-core (`hc`) runs programs in persistent terminals and reports the status of recognized agents, such as Claude, Pi, and Copilot, with `hc get --json`. On herdr-core the Bridge needs neither Herdr's command-line tool nor its server, and never runs `herdr`. The herdr-app interface is optional. Bridge does not start herdr-app or call it. You choose one backend: Herdr TUI, or herdr-core with the optional herdr-app. They cannot run at the same time, and a change stays on the backend that started it.

1. Install herdr-core so that `hc` is on `PATH`. The Bridge reads hc's JSON and needs `hc --version` 0.1.22 or a later 0.1 release; `hc update --version 0.1.22` installs at least that version. Another version stops `bridge delegate`, `bridge review`, and `bridge watch` with a message that names it.
2. Install the agents you want to delegate to, `pi`, `claude`, or `copilot`, so that they start from a shell prompt, and log each in to a model; see [The harness check](#the-harness-check).
3. Start your agent session in an hc terminal on your [deck](changes.md#the-deck), for example with `hc run claude` there, or from herdr-app. hc sets `HC_TERMINAL_ID` in its terminals.

On herdr-core:

- Before a direct or watcher-queued implementation claim, a resume, and a review, Bridge makes sure the target repository has a repository space, the herdr-app space for the repository's main checkout, so herdr-app nests the change's space under it. Any live hc terminal with a `herdr.space` label that started in the repository's main checkout counts, your own too. Otherwise Bridge starts one idle shell there with `hc run --bg --keep`, labelled `herdr.space=nautilus-repo-<repository-id>` and `nautilus.role=repository`, without focusing it. If that fails, Bridge reports a warning, or the watcher logs one, and continues: the space only affects how herdr-app shows things.
- Bridge creates a plain Git worktree at `~/.herdr/worktrees/<repository folder>/<branch, lower-cased, "/" replaced by "-">` and starts the given agent, `pi`, `claude`, or `copilot`, in a new hc terminal there, by the absolute path that the [harness check](#the-harness-check) found on the Bridge's `PATH`. A non-default model adds `--model <name>` and the `nautilus.model=<name>` label; Copilot implementation agents also get `--allow-all-tools`, before `--model`. Find the terminal with `hc ls --label nautilus.change=<change-id>` and take it over with `hc attach <address>`.
- The terminal has no parent (`--no-parent`), so it keeps running after the Bridge command ends.
- A change belongs to herdr-core when an hc terminal, live or finished, carries its `nautilus.change` label. A worktree for the branch without one is treated as an existing worktree: delegation stops with `worktree-exists`, a resume needs `--resume`, and cleanup keeps it.
- The watcher ends the change's hc terminals, removes the checkout with `git worktree remove`, then deletes the branch. This includes checkouts that an earlier Bridge opened as Herdr child workspaces; their stale Herdr TUI workspace is left for you to close. Cleanup keeps the repository space. Without a Charts path for the repository, cleanup skips the change with a note.
- `bridge review` opens one hc terminal per review axis in the worktree, labelled `nautilus.axis=<axis>` and `herdr.space=nautilus-<change-id>`. With no harness type given or recorded, it opens none, since there is no picker.
- The Bridge keeps the per-change `herdr.space=nautilus-<change-id>` labels on every implementation and review terminal. herdr-app stays optional for viewing. Closing a change's space in herdr-app ends its terminals, including a working agent. Closing the repository space ends the Bridge's shell; the next delegation, resume, or review starts it again.

## The harness check

Before it claims a change, and before `bridge review` starts a review agent, the Bridge runs a harness check, which confirms that the harness on this machine is installed, can be found, and is logged in to a model: it finds the harness program on the Bridge's `PATH` with `command -v`, then asks the harness, with the harness's own status command run by that absolute path, whether it can run a turn. The check costs no tokens.

A harness that `command -v` does not find fails the check with `<Harness> is not on this machine's PATH (command -v <name> finds nothing). Install it or add it to PATH, then try again.` On herdr-core, the Bridge starts the harness with `hc run` by the absolute path the check found. The hc holder runs programs with its own `PATH`, which depends on how herdr-core was started: herdr-app on Windows starts it in WSL through a non-login `sh -c`, without `~/.local/bin`, nvm, or linuxbrew. The absolute path makes that `PATH` irrelevant. The `nautilus.harness` label still holds the harness type. The Herdr TUI starts the harness by name, since its pane shell has your `PATH`.

- **Claude** passes when `claude auth status` reports `loggedIn: true`. Otherwise run `claude auth login`.
- **Pi** passes when `pi --list-models` lists at least one model. Until you log in to a provider or configure a model, Pi prints `No models available`. Start `pi` and use `/login`, or configure a model.
- **Copilot** passes when `copilot --version` runs. The check does not contact GitHub, so it cannot see a missing login: install Copilot CLI, start `copilot` once, and log in with `/login`. With `trustRepository` on, the Bridge records Copilot's folder trust in `trustedFolders` in Copilot's `config.json`, as [ADR 0049](../docs/adr/0049-the-bridge-records-copilot-trust-and-starts-implementation-agents-with-all-tools-allowed.md) describes.

A missing command, a nonzero exit code, or an answer the Bridge cannot read also fails the check, and the message quotes the harness's own text. `bridge delegate`, also with `--resume`, then stops with nothing claimed, `bridge review` starts no review agent, and the watcher logs one `skipped:` line and checks again on the next poll. When the Herdr TUI picker chooses the harness of a review later, there is nothing to check.

## Blocked agents

An agent that reports `blocked` before the prompt is sent stops the command without sending the prompt; a claim made before it stays. The failure quotes the last 5 non-blank lines of the agent's screen, read with `herdr pane read` or `hc read`, and gives a hint for the harness that was used. When the screen cannot be read, the failure says so and still gives the hint. For example, a Pi without a model inside herdr-core:

```text
The agent in hc terminal t1w became 'blocked' before the prompt was sent. No prompt was sent. The agent's screen ends with:
    Error: No API key found for the selected model
Pi may have no model: attach with hc attach t1w, then log in to a provider with /login or configure a model, and resume with --resume. See guide/herdr-setup.md.
```

### Claude and repository trust

Claude asks whether you trust a repository the first time it starts in it. It asks once per repository: the question names the repository's main checkout, and one yes covers every worktree of that repository. Until you answer, Herdr TUI or hc reports Claude as `blocked`, and `bridge delegate` stops without sending the prompt.

To answer for a repository before Claude asks, record its repository trust with the Bridge. Repository trust is Claude's per-repository answer that lets it start in that repository and its worktrees without asking; Claude records it for the main checkout, and the Bridge records the same answer for the deck:

- `bridge trust <local path>` records it once for the repository at that path, whatever the setting below. A linked worktree's path records it for its main checkout. `bridge-charts-onboard` offers this when it adds a repository with a local path.
- `bridge settings --trust-repository on` turns on the per-machine setting `trustRepository` in `${XDG_CONFIG_HOME:-~/.config}/nautilus-bridge/settings.json`. With it on, the Bridge records the trust before Claude or Copilot starts for `bridge delegate`, also with `--resume`, a watcher delegation, and `bridge review`, on Herdr TUI and herdr-core, and for the deck before `bridge specify` starts Claude or Copilot; for Copilot it adds the main checkout to `trustedFolders` in Copilot's `config.json` and never records Claude's trust for a Copilot session; `bridge deck init` records the deck's trust whatever the setting. Review records it also when the Herdr TUI picker chooses the harness later. `bridge delegate` and `bridge review` print `trusted in Claude: <path>` or `trusted in Copilot: <path>`, and the watcher logs `bridge.watch.change.repository_trusted`. `bridge settings` shows the setting; `--trust-repository off` turns it off. A missing file or key means off, and an invalid file means off with a warning that names it.

The Bridge writes `projects["<main checkout>"].hasTrustDialogAccepted: true` into Claude's own file, `~/.claude.json`, and changes nothing else there. When the flag is already set, it writes nothing. When the write fails, it warns, and the watcher logs `bridge.watch.change.trust_warning`, and starts Claude anyway.

If Claude still asks, answer the question in the worktree's pane, or in its hc terminal with `hc attach <address>`, then run the same `bridge delegate` command again with `--resume`.

### Pi needs a model

Pi does not ask about folders. Without a model login it shows `No API key found for the selected model`, and Herdr TUI or hc reports it as `blocked`. The harness check stops this before the claim. If it still happens, open Pi in the worktree's pane, or in its hc terminal with `hc attach <address>`, log in with `/login` or configure a model, then run the same `bridge delegate` command again with `--resume`.

## Adding an agent

The agent must be a kind that `herdr agent start --kind` supports; see `herdr agent start --help`. On herdr-core, it must report its status to hc, as `hc get --json` shows. Then:

1. Add `<key>:<command>` to `HARNESS_TYPES` in `scripts/start-agent.sh`. The first entry is the Enter default.
2. Add the same name and key to `HARNESS_TYPES` in `src/stations/helm/harness-types.ts`, in the same order.
3. Run `npm run check`. A test fails if the two lists differ.

`--harness-type`, `bridge queue`, and the picker prompt then offer the new harness type.
