# The viewer

This document describes the `view` command.

## View

```bash
bridge view [--no-watch]
```

`bridge view` opens a viewer of the changes. It needs an interactive terminal; when one is not available, it reports an external failure and exits with code 4. Change the watcher's per-machine limits, poll interval, harness defaults, and `delegate_untargeted` on the viewer's [settings screen](#settings-screen), or with `bridge settings` in any terminal. A running watcher reads settings live. `bridge watch --status` shows the slot counts, and `bridge watch --poll-now` asks it to poll at once. `--no-watch` prevents the viewer from starting a watcher. `-h` and `--help` show the view options. Failed command messages and shared exit codes are in [Command errors](changes.md#command-errors).

### Startup checks

The viewer needs the Logbook and at least one volume. A failed `bridge view` prints its message on standard error. Before it draws the screen, it runs `logbook --version --json` and requires version `^0.1`. An old or unreadable version stops the viewer with `module-version-unsupported`, an external error with exit code 4, and says to run `brew upgrade nautilus-logbook`, or `git pull && npm ci` in the checkout that `NAUTILUS_LOGBOOK` names.

- Without the Logbook command, found as the overview's [Finding modules](overview.md#finding-modules) describes, it returns `logbook-unavailable`, an external error with exit code 4. The message says that the command is not available on `PATH` or through `NAUTILUS_LOGBOOK`.
- It runs `logbook check --json` once. When a warning says no volume is registered, it returns `refused`, exit code 3, and prints ``The Logbook has no volume. Create one with `logbook init <name> <path>`.``

Other warnings and errors in the Logbook's content do not stop it. If `check` cannot run, the viewer starts and the refresh shows any `list` errors. After these startup checks pass, the viewer starts `bridge watch` as a silent, detached child unless `--no-watch` is set or a live `watch.lock` already exists. The detached child does not receive the viewer terminal's SIGHUP. The viewer itself writes nothing to the Logbook, Charts, or a target repository. It can start `bridge watch --pause` or `bridge watch --resume` as a child to change this machine's delegation pause, and its settings screen runs `bridge settings` to read and change this machine's watcher settings. It does not stop a watcher that it did not start. Outside the viewer, `bridge watch --status [--json]` reports this machine's watcher and delegation pause, and `bridge watch --stop` stops this machine's watcher wherever it was started, also the viewer's own; the viewer then shows it as stopped (`watcher off`). See [Status and stop](watch.md#status-and-stop). If the watcher it starts cannot start or stops with an error, the viewer stays open and shows the reason on the log screen. The viewer does not restart a failed watcher by itself; press `w` on the log screen to start one again.

### Surfaces and layouts

The viewer draws its screens with Ink, without JSX or a build step, in a fixed palette with background fills. It draws no box borders: areas are separated by surface shades, filled strips, and empty space. The shared parts in `src/stations/viewer/ui/parts.ts`, a surface, a strip, a pill, document cells, a card, a tab bar, a selected row, and the status and warning lines, know nothing about changes, so later changes can build screens from them. Their text comes from `ui/style.ts`. The viewer itself writes nothing.

Every screen shows a tab bar on its first row: `Changes`, `l Log`, and `, Settings`, in this order, on a filled strip. Agent readiness is not in the viewer; run `lookout view` from the Lookout module instead. The list, the reader, and the split layout belong to `Changes`. The current screen's tab is a filled block in the accent colour; the other tabs show their key and name in dim text. With `NO_COLOR`, the current tab is in brackets, such as `[l Log]`. The screen's surfaces start on the row below the tab bar, and the [status bar](#status-bar) is the last row.

- **Split layout**, at 100 columns or more:
  - the **changes list** on the left;
  - on the right, the **card** of the selected change, the **document switcher**, and the **document**.

  The left column is a third of the width, rounded down, and at least 44 columns. The list and the right side sit on different surface shades, and the card on a lighter one. The card fits its content. When the terminal is too short, the card shrinks first, and the document keeps at least three rows.
- **Single layout**, below 100 columns: the list, reader, and watcher log are full-width screens in the same style. The reader shows the card above the switcher and the document. `Enter` opens the reader. `l` opens today's watcher log. `Esc` or `q` returns from the reader to the list. The log screen returns to the screen that opened it with `Esc` or `l`. From 40 to 59 columns, a list row shows only the change ID, its document cells, and a short watcher failure marker. Below 40 columns, the list shows `Pane too narrow` until the terminal is resized.

The layout follows the width on every resize and keeps the selection.

### The changes list

The changes list shows the recorded changes from `logbook list --json`, grouped by repository and sorted by change ID. A repository heading reads `<repository> · <volume>` when the Logbook gives the volume, with one heading for each volume that holds the repository's changes. Below them, a section `Unrecorded` lists the [unrecorded changes](changes.md#unrecorded-changes) in `<temporary folder>/nautilus-bridge/`, sorted by repository ID and slug. An unrecorded row shows `<repository-id>/<slug>`, and its statuses come from the frontmatter of `spec.md`, `plan.md`, and `tasks.md`, or `missing` for an absent document. Like `delegate`, the viewer hides a whole unrecorded change when its folders or documents are unsafe: links, or entries of another user. The `reviews` folder there holds [review reports](review.md#the-review-report) and is no change. Repository and `Unrecorded` headings are strips on a darker surface. The selected row is filled in a lighter surface with an accent bar `▌` at its left edge; with `NO_COLOR`, it starts with `>`.

A row shows three small filled cells for `spec`, `plan`, and `tasks`, in that order, coloured by status: approved in the success colour, draft in warning, done in info, abandoned and missing in neutral, and any other status in danger. With `NO_COLOR`, the cells are markers: `○` draft, `●` approved, `✓` done, `✗` abandoned, `·` missing, and `?` for any other status.

The row rules follow the screen width. From 60 columns, a row shows the change ID, slug, ticket, and document cells, then pills. A recorded open change with blocking prerequisites shows a `blocked` pill. After it, a queued, unclaimed open change with a target machine shows `Queued for <machine>` as a pill, then its harness pill. The harness pill includes ` · <model>` when a model is recorded, for example `claude · opus`. Without a target machine, it shows only the harness pill. The values `claude` and `pi` use the info colour. A missing harness type shows `no harness` in warning. Any other value is shown as given in neutral. A claimed open change shows an `@<machine>` pill instead. A recorded row with a merge request status from `logbook list --json` shows it as a pill, such as `mr open`; a change without one shows none. A queued, unclaimed change with a review request also shows a `review` pill in the info colour after its harness pill. A change with a [review](#review) shows its latest verdict as the last pill. Done and abandoned changes and unrecorded changes have no `blocked`, harness, review-request, or `@<machine>` pill. A recorded row ends with a [watcher failure](#watcher-failures) marker when the watcher has one for it. A row that is too wide drops its ticket first. Then it cuts its slug to fit and ends it with `…`, for example `NBR-0061 validate-deleg…`, keeping at least 8 slug characters; when fewer fit, the row shows the ID, cells, pills, and marker only. From 40 to 59 columns, a row shows only the change ID, its document cells, and a short watcher failure marker. With `NO_COLOR`, pills are words in brackets, such as `[blocked]`, `[pi · gpt-5]`, `[review]`, `[no harness]`, `[mr open]`, and `[review clean]`.

The list shows open changes by default: changes whose `spec.md` is not `done` or `abandoned`. Press `a` to show all changes. Press `/` to filter by change ID, slug, repository, ticket, or volume; for an unrecorded change, the filter matches its repository ID and slug. The filter ignores letter case. Press `Enter` to keep the filter or `Esc` to clear it. While the filter is edited, keys type into it. The list's heading shows the mode and the number of visible changes, for example `Changes (open, 12)`, followed by ` /<filter>` while a filter is set.

### The card

The card shows the selected change. Its title is the change ID and slug, or `<repository-id>/<slug>` for an unrecorded change. Below the title come pills: ` spec `, ` plan `, and ` tasks ` in the colour of each document's status, then the `blocked`, harness, review-request, `@<machine>`, and merge request pills of the list row. A queued, unclaimed open change with a target machine shows `Queued for <machine>` as its workflow pill and still shows its harness type, or `no harness` when the type is missing. Without a target machine, it shows only the harness pill. A claimed open change uses `@<machine>`. With `NO_COLOR`, the document pills read like `[spec approved]`. Then come the facts that are set, each with a dim label and a normal value:

- the repository, the volume for a recorded change, and the ticket;
- for a recorded change, the branch, the remote, and the merge request link, from `branch`, `remote`, and `merge_request` in `logbook list --json`;
- for a recorded change with a harness type, `Harness <harness-type>`, or `Harness <harness-type>, model <model>` when a model is recorded, including done and abandoned changes;
- for a change with a review request, `Review  requested`;
- for a reviewed change, `Review <verdict> at <commit>`, with the short reviewed commit of its latest review;
- one `Blocked by <id> (<reason>)` line for each blocking prerequisite of an open recorded change, in order. The lines disappear after a refresh when no prerequisites block;
- below them, `Queued for <machine>` when an open queued change has a target machine and is not claimed, `Queued` when it has no target, or `Claimed by <machine>` for a claimed open change.

Lines wrap to the card's width. With no selected change, the card shows `No change selected`.

### The document

Below the card, the document switcher strip shows `spec`, `plan`, and `tasks` as tabs, with the current one filled in the accent colour, or as `[spec] plan tasks` with `NO_COLOR`. The document below it shows `spec.md`, `plan.md`, or `tasks.md` of the selected change. It renders Markdown headings in the accent colour and bold, emphasis, inline code, code blocks, lists, task boxes, tables, blockquotes, rules, and links. Frontmatter stays raw and dimmed. Code blocks and frontmatter sit on a surface fill across the document width; with `NO_COLOR`, a code line starts with `│`. A Mermaid fence is drawn as Unicode box art. A legend names nodes assigned to `classDef` classes; `new`, `changed`, and `removed` are colored when color is available. If a diagram type is unsupported, the source does not parse, or the renderer fails, the document shows a short reason and the source as code. Other code blocks stay code. For a recorded change, it reads text with `logbook show <change-id> --document <kind> --json`. A document that `logbook list --json` lists as `missing` shows `<document>.md does not exist yet` without that read, like an unrecorded one; any other failed read appears as an error above the document. For an unrecorded change, it reads the document from the temporary folder; a missing file shows `<document>.md does not exist yet`. Prose and tables wrap to the document width; code and diagrams do not. All code and diagrams share one pan offset.

In the split layout, the document follows the selection: moving the selection reads the newly selected change's document of the same kind, scrolled to the top. Reads are not cancelled, but only the latest selection's document is shown; a read that finishes after the selection has moved on is dropped. In the single layout, `Enter` opens `spec.md` first.

### Review

A change with a [review](review.md) shows the verdict of its latest review, the report folder whose `review.json` has the newest start time: a `review clean` pill in the success colour, `review findings` in warning, or `review incomplete` in neutral while an axis file is missing or unreadable. A change without a review shows no review pill. The viewer reads the report on each refresh, so the verdict follows the review agents as they write their axis files.

`v` opens the latest review in the document view. The switcher then shows a `review` tab after `tasks`, and the document shows the verdict, the reviewed commit range, and each axis file under its own heading, without its frontmatter. A missing or unreadable axis file shows as such. For a change without a review, the document says that the change has no review.

### Watcher failures

On each refresh, the viewer reads the watcher's [state file](watch.md#state-file), `watcher-state.json` in the state directory, only while `watch.lock` names a live watcher, so a file left by a killed watcher shows nothing. A missing or unreadable file shows no markers and no error. The viewer only reads the file. Times are local `HH:MM`:

- A change the watcher retries shows `retrying since HH:MM (<reason>)`.
- A change whose delegation failed after its claim shows `needs you: <reason>`.
- An open change on a failing host shows `retrying since HH:MM (<host>: <reason>)` with the host's reason.
- A failure of the whole poll, such as a failed `logbook list`, replaces the `watcher on` pill in the status bar with a `retrying since HH:MM` pill in the warning colour.

A marker is in the danger colour for `needs you` and in the warning colour for `retrying`. A marker that does not fit the row goes on a line of its own below it. From 40 to 59 columns, the marker is only `retrying` or `needs you`. The viewer does not restart a stopped watcher.

### Watcher log screen

Press `l` outside filter editing in the list or reader to open this machine's log for today. The screen reads `watch-YYYY-MM-DD.jsonl` from the state directory, whether the viewer started the watcher or `--no-watch` is set. The strip shows the date and the watcher pill of the [status bar](#status-bar).

Press `[` to open the newest earlier daily log file. Press `[` again to move further back. Press `]` to move forward. The viewer skips dates without a file, and plain-text `watch-YYYY-MM-DD.log` days of Bridge 3.5 and earlier. Today is always a step, even when today's file is absent. From the newest earlier file, `]` returns to today. Today's file refreshes and follows the new UTC day at midnight. An earlier file does not change on refresh.

Each [record](watch.md#log) shows its time, an event pill, its subject, and the rest of its body. An event pill is the short label before the subject. The label and tone come from the record's event name, not from its text: `WARN` events are warning and `ERROR` events danger, such as `skipped`, `not claimed`, `takeover` for `bridge.watch.lock.takeover`, `error`, and `stopped` for `bridge.watch.stopped.error`; `INFO` events are neutral, info, such as `mr draft` for a draft `bridge.watch.mr.status` or `delegated`, or success, such as `merged`, `cleaned up`, and `recovered`. An unknown event name shows the neutral label `event` with its severity's tone. A line that is not a record stays plain text. With `NO_COLOR`, the draft pill reads `[mr draft]`. Long lines wrap. The scroll keys move through the lines. When there are no lines to show and no filter is on, the screen says `No watcher log for <date> yet.`

Press `c` to show only lines for the change selected when the log opened. Press `c` again to remove the change filter. With no selected change, `c` does nothing. Press `e` to show only `WARN` and `ERROR` events and viewer notices. Press `e` again to remove the problem filter. The filters work together. The strip names each active filter, such as `NBR-0047 · problems`. When no line matches, the screen says `No lines match the filter for <date>.` The filters stay on while moving between days. The scroll stays at the end when it was at the end. Otherwise it is clamped to the new lines.

The viewer keeps up to 200 viewer notices in memory. It shows failed pause or resume commands, watcher start failures, and the notice that another process's watcher runs. These entries have the subject `viewer`. They appear only on today's log, in time order. Failure notices have an `error` pill and count as `ERROR`. Other notices, such as the one about another process, have a neutral `notice` pill. The `d` and `w` notices clear from the screen on the next key press, but the log lines stay until the viewer closes. The viewer writes no notice file.

If this viewer's watcher stops on an error, the screen shows the reason above the log lines. It uses the child's standard error output first. Otherwise, it finds this watcher's `bridge.watch.started` record by its `process.pid` and a `bridge.watch.stopped.error` record before another process started, and uses the last error event before that stop, read as `<subject> error: …`, or else the stop's own reason. Otherwise, it shows `watcher exited with code <n>` or `watcher exited with <signal>`. It does not use another process's log line.

Press `w` to stop a watcher that this viewer started and that is still running, or to start a watcher when none runs. A new watcher uses the current per-machine settings; this also works with `--no-watch`. If another process holds the live lock, `w` leaves that watcher running and shows a notice. While the viewer's watcher is stopping, `w` does nothing. Press `d` to run `bridge watch --pause` when delegation is on, or `bridge watch --resume` when it is paused. This works whether a watcher runs and with `--no-watch`. While the command runs, another `d` does nothing. When it fails, the screen shows the last standard error line as a notice. When the pause state is set, the watcher status ends with ` · delegation paused` for every watcher state, such as `watcher on · delegation paused` and `watcher off · delegation paused`. Press `Esc` or `l` to return to the list or reader that opened the log. ./docs/adr/0015-the-change-owner-turns-the-watcher-on-and-off.md) records.

### Settings screen

Press `,` in the list, the reader, the document, or the watcher log, outside filter editing, to open the settings screen. While the list filter is being typed, `,` is filter text. The screen shows this machine's six watcher settings: max agents, max reviews, interval, harness type, harness model, and delegate untargeted, which says whether this machine's watcher delegates queued changes that have no target machine. Each shows the value that `bridge settings --json` reports and `(default)` when that value is the default. The viewer runs `bridge settings --json` when the screen opens and after each change it makes, and at no other time, so a change made in another terminal shows the next time the screen opens.

`j`/`k` and the arrow keys select a setting. `Enter` starts an edit: max agents, max reviews, and interval take a typed whole number, with `Backspace` to delete; harness type and harness model offer only the allowed values, the models from this machine's harness model list for the saved harness type; delegate untargeted offers `off` and `on`. `Enter` confirms and runs one `bridge settings --<flag> <value> --json` call with `--max-agents`, `--max-reviews`, `--interval`, `--harness-type`, `--model`, or `--delegate-untargeted`; an empty number runs nothing. `Esc` cancels an edit without running a command. `r` resets the selected setting with `bridge settings --<flag> default --json`, and delegate untargeted with `bridge settings --delegate-untargeted off --json`. When a new harness type leaves the saved model invalid for it, the screen first asks for a model of the new type and then runs one call with both `--harness-type` and `--model`; cancelling that choice runs nothing.

`bridge settings` checks each value, writes the settings file, and tells a running watcher to reload; the viewer writes nothing itself. While a call runs, the strip shows `bridge settings…` and no other change starts. When a call fails, for example an interval below 60, the screen shows its message below the settings and keeps the values last reported. Warnings in a report, such as an unreadable settings file, show in the same place. Press `Esc` or `q` to return to the screen that opened the settings screen, as it was.

### Focus and keys

In the split layout, the changes list has focus when the viewer starts. The focused side shows its heading in the accent colour: the list's `Changes` heading, or the card's title. The other side's heading is dim. With `NO_COLOR`, the focused side's heading starts with `*`. The status bar shows the keys for the focused side.

| Keys | Where | Action |
| --- | --- | --- |
| `↑`/`↓`, `k`/`j` | Changes list | Move the selection, also across the `Unrecorded` section |
| `a`, `/` | Changes list | Toggle open and all changes; edit the filter |
| `s` | Changes list; document, reader | Force the next Logbook list read to sync now |
| `Tab`, `Enter` | Split layout, changes list | Focus the card and document |
| `l` | List or reader, outside filter editing | Open today's watcher log |
| `Enter` | Single layout, list | Open the reader |
| `Shift-Tab`, `h`, `Esc`, `q` | Split layout, document | Focus the changes list |
| `Esc`, `q` | Single layout, reader | Return to the list |
| `Esc`, `l` | Watcher log | Return to the list or reader that opened the log |
| `,` | List, reader, document, or watcher log, outside filter editing | Open the settings screen |
| `↑`/`↓`, `k`/`j` | Settings screen | Select a setting; in a choice, select a value |
| `Enter` | Settings screen | Start an edit; confirm it and run `bridge settings` |
| `r` | Settings screen | Reset the selected setting to its default |
| `Esc` | Settings screen, during an edit | Cancel the edit without running a command |
| `Esc`, `q` | Settings screen | Return to the screen that opened it |
| `↑`/`↓`, `k`/`j`, `PgUp`/`PgDn`, `g`, `G` | Watcher log | Scroll the log |
| `[`, `]` | Watcher log | Move to an earlier or later kept daily log file |
| `c` | Watcher log | Toggle the filter for the change selected when the log opened |
| `e` | Watcher log | Toggle the filter for `WARN` and `ERROR` events |
| `w` | Watcher log | Stop this viewer's watcher or start one; leave another process's watcher running |
| `d` | Watcher log | Pause or resume queued delegation on this machine |
| `q` | Watcher log | Quit the viewer |
| `q` | Changes list | Quit |
| `1`, `2`, `3` | Both sides of the split layout; the reader | Show `spec.md`, `plan.md`, or `tasks.md` |
| `[`, `]` | Both sides of the split layout; the reader | Cycle through spec, plan, and tasks |
| `v` | Changes list; both sides of the split layout; the reader | Show the axis files of the latest [review](#review) |
| `↑`/`↓`, `k`/`j`, `PgUp`/`PgDn`, `g`, `G` | Document, reader | Scroll |
| `←`, `→` | Document, reader | Pan code blocks and diagrams by about half the document width |
| `m` | Document, reader | Switch between the rendered view and the raw Markdown view |

### Refresh

The viewer refreshes every 2 seconds without blocking the keys. It reads `logbook list --json` and `logbook volumes --json` on each refresh. It reads the `delegation-paused` file on each refresh. It also reads the watcher's state file for the [watcher failures](#watcher-failures). It keeps the selection by change ID, re-reads the shown document, and keeps the document's scroll position and pan offset when its text does not change. The status bar always shows the watcher pill; see [Status bar](#status-bar). On `q`, Ctrl-C, SIGTERM, or SIGHUP, the viewer sends SIGTERM to children it started, shows the `stopping…` pill while it waits for its watcher, and restores the terminal after its children exit: it leaves the alternate screen, shows the cursor, and turns raw mode off. An error while a screen is drawn stops the children and restores the terminal the same way before the error is reported. It ignores more quit keys and signals while it waits. The pan offset resets when the viewer switches to another document or change. When `logbook list` fails or returns invalid JSON, the viewer keeps the last recorded changes, shows the error, and tries again on the next refresh. Unrecorded changes are still shown.

### Status bar

The last row of every screen is the status bar on a surface fill. It shows the keys of the current screen on the left, then, at its right end, a watcher pill and one pill per synced volume. The watcher pill reads:

- `watcher on` in the success colour while a live watcher runs on this machine;
- `retrying since HH:MM` in the warning colour while the watcher [retries a whole poll](#watcher-failures);
- `stopped on error` in the danger colour when the viewer's watcher failed or stopped unexpectedly;
- `watcher off` in neutral when none runs, and `stopping…` in neutral while the viewer waits for its watcher to exit.

When delegation is paused, the watcher status ends with ` · delegation paused`, for example `watcher on · delegation paused` or `watcher off · delegation paused`.

The sync pills show each volume whose state is not `none`, in Logbook order: synced volumes as `private ✓ <1m` in the success colour, ahead volumes as `work ↑1` and behind volumes as `work ↓2` in warning, diverged volumes as `work ⚠ diverged` in danger, and disabled sync as `work off` in neutral. The age since the last fetch reads `<1m`, whole minutes, or whole hours. With `NO_COLOR`, pills use words in brackets, such as `[watcher on]`, `[private synced <1m]`, and `[work ahead 1]`. When the bar is short, it shortens or drops sync pills before it shortens the keys, and it always keeps the watcher pill. While a forced sync runs, `syncing…` replaces the sync pills.

Warnings from Logbook `list`, `show`, and `volumes` reads appear on a separate line above the status bar. The line starts with `⚠` in the warning colour, or `warning:` with `NO_COLOR`, and ends at the screen width. It clears after a refresh with no warnings. If `volumes` fails or returns invalid JSON, the viewer keeps its last sync pills, shows the error on this line, and retries on the next refresh. Press `s` in the changes list or the document, outside filter editing, to force the next `list` read to sync every volume now. This key forces a read; the viewer still writes nothing. The keys remain active while the read runs, and another `s` has no effect until it ends.

### Colour

The viewer uses one fixed palette based on gruvbox dark, defined in `src/stations/viewer/ui/palette.ts`: a base background, three surface shades, a text and a dim text colour, an accent colour, and pill colours for success, warning, danger, info, and neutral. It does not follow the terminal's theme. It picks its colour depth from the environment once at start: 24-bit when `COLORTERM` is `truecolor` or `24bit`, the 256 colours when `TERM` contains `256color`, and the 16 ANSI colours otherwise. Each palette colour maps to the nearest colour of that depth. With only 16 colours, the surface shades may look the same.

`NO_COLOR` turns all colours and text styles off, and the viewer writes no escape sequences for them. Pills become words in brackets, such as `[spec approved]` and `[mr open]`; the document cells become the markers `○ ● ✓ ✗ · ?`; the selected row starts with `>`; the active tab and the current document are in brackets, such as `[Changes]` and `[spec]`; the focused heading of the split layout starts with `*`; and strips and surfaces become empty space. The rendered view still shows its indents, bullets, task boxes, tables, diagrams, blockquote bars, and class legend. The raw/rendered view choice stays set across documents and changes until `m` is pressed again. The viewer itself writes no files. Viewer notices stay in memory and disappear when the viewer closes. The watcher writes its daily log and `watcher-state.json`; and a `bridge watch --pause` or `--resume` child writes `delegation-paused`. If a hard kill leaves the terminal in raw mode, run `reset` to restore it.

The Bridge viewer is the only change viewer.
