# Operations

This document is for the change owner who runs the Bridge on their machines. It lists the environment variables the Bridge reads, the files it keeps, and how to update, clean up, uninstall, and troubleshoot it. [Getting started](overview.md#getting-started) sets up the whole stack. To install only the Bridge, add the tap and run `brew trust` for it, as [the tap repository](https://github.com/manuelstolze/homebrew-nautilus) describes, then run `brew install manuelstolze/nautilus/nautilus-bridge`. To work on the Bridge itself, see Development setup in the repository README.

## Environment variables

| Variable | Effect |
| --- | --- |
| `NAUTILUS_MACHINE` | The machine name in claims and target machines. Without it, the Bridge uses the lowercased host name. An invalid name stops `delegate` and `watch`; see [What `delegate` does](delegate.md#what-delegate-does). |
| `NAUTILUS_LOGBOOK` | A Logbook checkout to run with Node, as `bin/logbook.js`, instead of `logbook` on `PATH`; see [Finding modules](overview.md#finding-modules). |
| `NAUTILUS_CHARTS` | A Charts checkout to run instead of `charts` on `PATH`. |
| `NAUTILUS_BRIDGE_ROOT` | The Bridge folder that `bridge deck init` links the deck to, when it names an existing absolute folder. Otherwise the links point at the running Bridge's real folder. A packaged install sets it to a path that survives upgrades; see [The deck](changes.md#the-deck). |
| `NAUTILUS_LOOKOUT` | A Lookout checkout for `bridge-specify` to run instead of `lookout` on `PATH`. No Bridge command runs `lookout`. |
| `XDG_STATE_HOME` | The parent of the [state directory](#state-directory), `~/.local/state` when unset. |
| `XDG_CONFIG_HOME` | The parent of the Bridge's configuration folder, `~/.config` when unset. It holds `nautilus-bridge/harness-models.json`, the Pi models that `bridge describe --json` lists; see [Harness models](herdr-setup.md#harness-models). It also holds `nautilus-bridge/settings.json`, this machine's Bridge settings, which `bridge settings` shows and changes. Settings include watcher limits, poll interval, saved harness type and model, and `delegate_untargeted`, as well as `deck` and Claude repository trust. A running watcher reads changes live. Use `bridge watch --status` to see slot use and `bridge watch --poll-now` to request a poll. `bridge settings --trust-repository on` makes the Bridge record Claude's trust before Claude starts, and `bridge trust <local path>` records it for one repository; see [Claude and repository trust](herdr-setup.md#claude-and-repository-trust). |
| `TMPDIR` | The temporary folder, `/tmp` when unset. It holds [unrecorded changes](changes.md#unrecorded-changes) and [review reports](review.md) under `nautilus-bridge/`. |
| `HC_TERMINAL_ID` | Set by herdr-core in its terminals. When set, the Bridge uses herdr-core, even when `HERDR_ENV` is also set; see [Herdr setup](herdr-setup.md). |
| `HERDR_ENV` | Set to `1` by Herdr TUI in its panes. Without `HC_TERMINAL_ID`, the Bridge then uses Herdr TUI. |
| `NO_COLOR` | When set to any value, the viewer writes no colour and no text style. |
| `COLORTERM` | `truecolor` or `24bit` makes the viewer draw 24-bit colour. Otherwise `TERM` with `256color` gives 256 colours, and any other terminal 16. |

The Bridge also reads `PATH` to find module commands and harnesses, `SHELL` for the shell of a herdr-core repository space, and `TERM` for the colour depth.

## State directory

The state directory is `${XDG_STATE_HOME:-~/.local/state}/nautilus-bridge/`, one per machine. The watcher or the first failed module call of a one-shot command creates it. Watcher limits and harness defaults live in the separate config directory. Change them with `bridge settings`; a running watcher reads them at each poll and before each claim and review. Use `bridge watch --poll-now` to request an extra poll. The state directory holds:

| File | Holds |
| --- | --- |
| `watch.lock` | The process ID of the running watcher; see [Lock](watch.md#lock). |
| `watch-YYYY-MM-DD.jsonl` | One UTC day of the [watcher log](watch.md#log): one OpenTelemetry log record per line, with `Timestamp`, `SeverityText`, `SeverityNumber`, `Body`, and `Attributes` holding `event.name`. Read it with `bridge watch --log`. The watcher keeps 14 days and removes older ones, also older plain-text `watch-YYYY-MM-DD.log` days. |
| `commands-YYYY-MM-DD.jsonl` | One UTC day of the command log, the daily log of this machine's one-shot Bridge commands: one record per line, in the format of the watcher log, for each failed Logbook or Charts call of `delegate`, `review`, `prepare`, `specify`, `queue`, and `unqueue` (event `bridge.command.module_failed`). No file exists for a day without a failure. Read it with `jq . commands-YYYY-MM-DD.jsonl`. The commands keep 14 days and remove older `commands-` days, never `watch-` days. |
| `watcher-state.json` | Failures, changes that need the change owner, and held-agent and running-review counts with their limits, for the viewer; see [State file](watch.md#state-file). |
| `claims-seen.json` | When the watcher first saw each claim of this machine without a merge request; see [Delegation](watch.md#delegation). |
| `delegation-paused` | The time the [delegation pause](watch.md#delegation-pause) started. A missing file means delegation is on. |

### Leftover readiness.json

Earlier Bridge versions saved the last agent readiness result as `readiness.json` in the state directory. Nothing reads it now, and the Lookout keeps its own report. Delete it by hand:

```bash
rm -f "${XDG_STATE_HOME:-$HOME/.local/state}/nautilus-bridge/readiness.json"
```

## Update the Bridge

1. Stop the watcher on this machine: `bridge watch --stop`. A running watcher keeps its code and prompt templates until it stops, and warns when the Bridge version changes; see [Bridge updates](watch.md#bridge-updates).
2. Upgrade:

   ```bash
   brew upgrade nautilus-bridge
   ```

3. Check that `bridge --version` shows the new version, and run `bridge deck init <your deck>` again after every upgrade. It adds and repairs the deck's links, replaces the Bridge block of `RULES.md` and keeps your own rules, and from 0.2.6 on removes the links to `docs`, `src`, `CONSTITUTION.md`, and the development skills that earlier versions made.
4. Start the watcher again with `bridge watch` inside Herdr TUI or herdr-core, or open `bridge view`, which starts one when none runs.

Update the other modules with `brew upgrade <formula>`, such as `brew upgrade nautilus-logbook`. An old Logbook stops Bridge commands with a message that says how to update it; see [Calling modules](overview.md#calling-modules).

## Uninstall

1. Stop the watcher: `bridge watch --stop`. Note your deck's folder, which `bridge settings` shows.
2. Uninstall the formula:

   ```bash
   brew uninstall nautilus-bridge
   ```

   If an old `~/.local/bin/bridge` link to a checkout is left, remove it too.

3. Remove the state directory, the configuration folder, and the temporary folder:

   ```bash
   rm -rf "${XDG_STATE_HOME:-$HOME/.local/state}/nautilus-bridge"
   rm -rf "${XDG_CONFIG_HOME:-$HOME/.config}/nautilus-bridge"
   rm -rf "${TMPDIR:-/tmp}/nautilus-bridge"
   ```

4. Remove the deck folder. List it first with `ls -A <your deck>`. When it holds only what `bridge deck init` made, delete the folder. When it also holds your own things, such as module checkouts, remove only `AGENTS.md`, `CLAUDE.md`, `RULES.md`, `guide`, `templates`, and the Bridge's entries in `.agents/skills/`, `.claude/skills/`, and `.claude/settings.json`. `RULES.md` is a copy, so copy out your own rules first if you want them. Deleting a link keeps what it points to; a deck from 0.2.5 or earlier may also still have `docs`, `CONSTITUTION.md`, and `src` links to remove. Claude keeps its trust entry for the deck's path in `~/.claude.json`.

Worktrees of delegated changes stay in the target repositories; remove them with `git worktree remove` after their changes are done. Recorded changes stay in the Logbook.

## Troubleshooting

- **`module-version-unsupported`.** A module is older than the range in [Compatibility](overview.md#compatibility). Update it with `brew upgrade <formula>`, such as `brew upgrade nautilus-logbook`, or with `git pull && npm ci` in a checkout that an override such as `NAUTILUS_LOGBOOK` names.
- **`not-in-herdr`.** `delegate`, `review`, and `watch` need Herdr TUI or herdr-core; start the session inside one. `bridge watch --once` runs without it.
- **An invalid machine name.** Set `NAUTILUS_MACHINE` to a valid name; see [What `delegate` does](delegate.md#what-delegate-does).
- **A second watcher is `refused`.** Another watcher on this machine holds `watch.lock`. Check it with `bridge watch --status`, and stop it with `bridge watch --stop`.
- **`unauthenticated`.** `gh`, `glab`, or `git` lost its login. Log in again with `gh auth login` or `glab auth login`, then start the watcher again; see [Errors](watch.md#errors).
- **The agent is blocked.** The harness asks a question, such as Claude's folder-trust prompt, or Pi has no model; see [Blocked agents](herdr-setup.md#blocked-agents) and [The harness check](herdr-setup.md#the-harness-check).
- **The watcher does not delegate.** Check for a [delegation pause](watch.md#delegation-pause) with `bridge watch --status`, open prerequisites in `bridge view`, and a target machine that names another machine. A change without a target machine waits until a watcher's `delegate_untargeted` setting is on; `bridge watch --status` shows it, and the log says `skipped: no target machine; delegate_untargeted is off`. After an upgrade, re-queue such a change with `--machine <name>`, or turn the setting on with `bridge settings --delegate-untargeted on` on the machine that should take it.
- **A change needs the change owner.** The viewer marks it and the watcher log says why; follow `bridge-delegate`'s recovery path.
