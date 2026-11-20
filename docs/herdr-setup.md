# Herdr setup

`bridge delegate` runs inside [Herdr](https://herdr.dev) and starts the implementation agent in a new Herdr worktree. The `bridge` and module commands must be on `PATH`; see [module setup](overview.md#getting-started). This guide explains how to set up Herdr so the change owner can choose the harness type, Pi or Claude, that runs the implementation agent, for each delegation and for worktrees opened by hand.

## Install Herdr

1. Install Herdr as described on [herdr.dev](https://herdr.dev).
2. Install the agents you want to delegate to, `pi` or `claude`, so that they start from a shell prompt.
3. Open the Bridge repository in Herdr and start your agent session there. `bridge delegate` stops when it does not run inside Herdr, that is, when `HERDR_ENV` is not `1`.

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

## Claude and new folders

Claude asks whether you trust a folder the first time it starts there, and every new worktree is a new folder. Until you answer, Herdr reports Claude as `blocked`, and `bridge delegate` stops without sending the prompt. Either:

- answer the question in the worktree's pane, then run the same `bridge delegate` command again with `--resume`, or
- tell Claude once to trust the folder that holds your Herdr worktrees, if your Claude version applies that to the folders inside it.

Pi does not ask.

## Adding an agent

The agent must be a kind that `herdr agent start --kind` supports; see `herdr agent start --help`. Then:

1. Add `<key>:<command>` to `HARNESS_TYPES` in `scripts/start-agent.sh`. The first entry is the Enter default.
2. Add the same name and key to `HARNESS_TYPES` in `src/stations/helm/harness-types.ts`, in the same order.
3. Run `npm run check`. A test fails if the two lists differ.

`--harness-type`, `bridge queue`, and the picker prompt then offer the new harness type.
