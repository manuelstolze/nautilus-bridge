# Herdr setup

`bridge delegate`, `bridge review`, and `bridge watch` run inside [Herdr](https://herdr.dev): either Herdr TUI (`herdr`) or herdr-core (`hc`), the terminal core under herdr-app. Both work while the change owner moves to herdr-core; Herdr TUI support is removed in a later change. The Bridge picks the backend from where it runs: herdr-core when `HC_TERMINAL_ID` is set, even when an inherited `HERDR_ENV` is also set, else Herdr TUI when `HERDR_ENV` is `1`. Outside both, these commands stop with `not-in-herdr`, except `bridge watch --once`. The `bridge` and module commands must be on `PATH`; see [module setup](overview.md#getting-started).

This guide explains how to set up Herdr TUI so the change owner can choose the harness type, Pi or Claude, that runs the implementation agent, for each delegation and for worktrees opened by hand, and how to set up [herdr-core](#herdr-core).

A change stays on the backend that started it. `bridge delegate --resume` and `bridge review` of a change started on the other backend stop with `refused` and name the backend to use, and the watcher cleans up a merged change on the backend that started it; see [Cleanup](watch.md#cleanup).

## Install Herdr TUI

1. Install Herdr as described on [herdr.dev](https://herdr.dev).
2. Install the agents you want to delegate to, `pi` or `claude`, so that they start from a shell prompt.
3. Open the Bridge repository in Herdr and start your agent session there. Herdr sets `HERDR_ENV=1` in its panes.

The harness picker, plain Herdr, and Herdr Plus below apply to Herdr TUI only.

## The harness picker

`scripts/start-agent.sh` is the harness picker. Run in a pane, it prints one line and waits, without a time limit, for one key:

```text
Nautilus harness type? [p] pi  [c] claude  (Enter = pi)
```

`p` or Enter starts Pi, `c` starts Claude, and any other key shows the line again. The picker then replaces itself with the chosen agent, started as you would start it by hand: `pi` or `claude`, with no extra options.

`bridge delegate --harness-type <pi|claude>` picks the harness type for you, and a watcher picks the one recorded with `bridge queue`. In the new worktree's first pane it waits for one of three outcomes:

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
command = "my-setup-step && exec <path to nautilus-bridge>/scripts/start-agent.sh"
```

Keep the picker in the first tab, so it lands in the worktree's first pane.

## herdr-core

herdr-core (`hc`) runs programs in persistent terminals and reports the status of recognized agents, such as Claude and Pi, with `hc get --json`. Herdr's command-line tool and server provide the workspaces and worktree commands that group these checkouts. The Herdr-app interface is optional. Bridge does not start Herdr or its interface ([ADR 0029](adr/0029-on-herdr-core-the-bridge-creates-its-own-worktrees.md)).

1. Install herdr-core so that `hc` is on `PATH`. The Bridge reads hc's JSON and needs `hc --version` 0.1.22 or a later 0.1 release; `hc update --version 0.1.22` installs at least that version. Another version stops `bridge delegate`, `bridge review`, and `bridge watch` with a message that names it.
2. Herdr is optional for herdr-core implementation delegation. When installed, use the Herdr command-line tool (`herdr`) at version 0.9.5 through 0.9.x and keep its server running; check it with `herdr status server`. Bridge does not start the server or Herdr-app. If the CLI is missing or the server is stopped, Bridge warns and uses a Git worktree without grouping. If Herdr answers but its version or workspace setup fails, a direct claim stops and the watcher retries.
3. Install the agents you want to delegate to, `pi` or `claude`, so that they start from a shell prompt.
4. Start your agent session in an hc terminal in the Bridge repository, for example with `hc run claude` there, or from Herdr-app. hc sets `HC_TERMINAL_ID` in its terminals.

On herdr-core:

- Before a direct or watcher-queued implementation claim, Bridge checks whether Herdr can provide a repository workspace rooted at the main checkout. If Herdr is available, Bridge reuses one workspace or creates it, and groups the worktree under it. If Herdr is unavailable, Bridge reports a warning and continues with an ungrouped Git worktree at `~/.herdr/worktrees/<repository folder>/<branch, lower-cased, "/" replaced by "-">`. The watcher logs that the worktree is not grouped because Herdr is unavailable.
- Bridge starts the given agent, `pi` or `claude`, in a new hc terminal after it creates the worktree. Find it with `hc ls --label nautilus.change=<change-id>` and take it over with `hc attach <address>`.
- On resume, Bridge opens the existing checkout under the repository workspace when Herdr is available, including a checkout created without grouping. If Herdr is unavailable, Bridge skips the open and resumes hc without another Herdr call.
- The terminal has no parent (`--no-parent`), so it keeps running after the Bridge command ends.
- The watcher ends the implementation terminals, removes a linked child workspace and its checkout through Herdr, then deletes the branch. It keeps the repository workspace. If Herdr cannot report or remove a child, cleanup keeps the checkout. An ungrouped legacy worktree keeps the Git cleanup path when Herdr confirms that it has no child workspace.
- `bridge review` keeps its current behavior. It opens one hc terminal per review axis in the worktree, labelled `nautilus.axis=<axis>` and `herdr.space=nautilus-<change-id>`. With no harness type given or recorded, it opens none, since there is no picker.
- The Bridge keeps the per-change `herdr.space=nautilus-<change-id>` labels on every implementation and review terminal. Herdr-app stays optional for viewing. Closing a space in Herdr-app ends the change's terminals, including a working agent.

## Claude and new folders

Claude asks whether you trust a folder the first time it starts there, and every new worktree is a new folder. Until you answer, Herdr TUI or hc reports Claude as `blocked`, and `bridge delegate` stops without sending the prompt. Either:

- answer the question in the worktree's pane, or in its hc terminal with `hc attach <address>`, then run the same `bridge delegate` command again with `--resume`, or
- tell Claude once to trust the folder that holds your worktrees, `~/.herdr/worktrees`, if your Claude version applies that to the folders inside it.

Pi does not ask.

## Adding an agent

The agent must be a kind that `herdr agent start --kind` supports; see `herdr agent start --help`. On herdr-core, it must report its status to hc, as `hc get --json` shows. Then:

1. Add `<key>:<command>` to `HARNESS_TYPES` in `scripts/start-agent.sh`. The first entry is the Enter default.
2. Add the same name and key to `HARNESS_TYPES` in `src/stations/helm/harness-types.ts`, in the same order.
3. Run `npm run check`. A test fails if the two lists differ.

`--harness-type`, `bridge queue`, and the picker prompt then offer the new harness type.
