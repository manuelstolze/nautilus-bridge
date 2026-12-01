# The viewer

This document describes the `view` command. The Bridge's design is in [docs/structure.md](structure.md).

## View

```bash
bridge view [--no-watch] [--interval <seconds>] [--max-agents <n>]
```

`bridge view` opens a read-only viewer of the changes. It needs an interactive terminal; when one is not available, it reports an external failure and exits with code 4. Unknown options and invalid values are `usage` errors with exit code 1. `--interval` and `--max-agents` use the same value rules as [`bridge watch`](watch.md#watch); `--no-watch` cannot be used with either option. `-h` and `--help` show the view options. Failed command messages and shared exit codes are in [Command errors](structure.md#command-errors).

### Startup checks

The viewer needs the Logbook and at least one volume. A failed `bridge view` prints its message on standard error. Before it draws the screen, it runs `logbook --version --json` and requires version `^1.2`. An old or unreadable version stops the viewer with `module-version-unsupported`, an external error with exit code 4, and says to run `git pull && npm ci` in the Logbook checkout.

- Without the Logbook command, found as in [Finding them](structure.md#finding-them), it returns `logbook-unavailable`, an external error with exit code 4. The message says that the command is not available on `PATH` or through `NAUTILUS_LOGBOOK`.
- It runs `logbook check --json` once. When a warning says no volume is registered, it returns `refused`, exit code 3, and prints ``The Logbook has no volume. Create one with `logbook init <name>`.``

Other warnings and errors in the Logbook's content do not stop it. If `check` cannot run, the viewer starts and the refresh shows any `list` errors. After these startup checks pass, the viewer starts `bridge watch` as a silent, detached child unless `--no-watch` is set or a live `watch.lock` already exists. The detached child does not receive the viewer terminal's SIGHUP. The viewer itself writes nothing to the Logbook, Charts, or a target repository. It can start `bridge watch --pause` or `bridge watch --resume` as a child to change this machine's delegation pause. It does not stop a watcher that it did not start. Outside the viewer, `bridge watch --status [--json]` reports this machine's watcher and delegation pause, and `bridge watch --stop` stops this machine's watcher wherever it was started, also the viewer's own; the viewer then shows it as stopped (`watcher off`). See [Status and stop](watch.md#status-and-stop) and [ADR 0034](adr/0034-a-stop-command-stops-this-machines-watcher.md). If the watcher it starts cannot start or stops with an error, the viewer stays open and shows the reason on the log screen. The viewer does not restart a failed watcher by itself; press `w` on the log screen to start one again. On the readiness screen, it can start a separate `bridge readiness --json` child. That child saves the report; the viewer does not write it.

### Surfaces and layouts

The viewer draws its screens with Ink, without JSX or a build step ([ADR 0024](adr/0024-the-viewer-draws-with-ink.md)), in a fixed palette with background fills ([ADR 0025](adr/0025-the-viewer-uses-its-own-palette.md)). It draws no box borders: areas are separated by surface shades, filled strips, and empty space. The shared parts in `src/stations/viewer/ui/parts.ts`, a surface, a strip, a pill, document cells, a card, a tab bar, a selected row, a stacked bar, and the status and warning lines, know nothing about changes or readiness, so later changes can build screens from them. Their text comes from `ui/style.ts`. The viewer itself stays read-only.

Every screen shows a tab bar on its first row: `Changes`, `l Log`, and `r Readiness`, in this order, on a filled strip. The list, the reader, and the split layout belong to `Changes`. The current screen's tab is a filled block in the accent colour; the other tabs show their key and name in dim text. With `NO_COLOR`, the current tab is in brackets, such as `[l Log]`. The screen's surfaces start on the row below the tab bar, and the [status bar](#status-bar) is the last row.

- **Split layout**, at 100 columns or more:
  - the **changes list** on the left;
  - on the right, the **card** of the selected change, the **document switcher**, and the **document**.

  The left column is a third of the width, rounded down, and at least 44 columns. The list and the right side sit on different surface shades, and the card on a lighter one. The card fits its content. When the terminal is too short, the card shrinks first, and the document keeps at least three rows.
- **Single layout**, below 100 columns: the list, reader, and watcher log are full-width screens in the same style, and the readiness screen shows its overview above its list; see [Readiness screen](#readiness-screen). The reader shows the card above the switcher and the document. `Enter` opens the reader. `l` opens today's watcher log. `r` opens the readiness screen from the list or reader, outside filter editing. `Esc` or `q` returns from the reader to the list. The log screen returns to the screen that opened it with `Esc` or `l`. The readiness screen returns with `r`, `Esc`, or `q`. `l` on the readiness screen opens the log, and `r` on the log opens the readiness screen; then `Esc` returns to the list or reader that opened the first of them. From 40 to 59 columns, a list row shows only the change ID, its document cells, and a short watcher failure marker. Below 40 columns, the list shows `Pane too narrow` until the terminal is resized.

The layout follows the width on every resize and keeps the selection.

### The changes list

The changes list shows the recorded changes from `logbook list --json`, grouped by repository and sorted by change ID. A repository heading reads `<repository> · <volume>` when the Logbook gives the volume, with one heading for each volume that holds the repository's changes. Below them, a section `Unrecorded` lists the [unrecorded changes](structure.md#unrecorded-changes) in `<temporary folder>/nautilus-bridge/`, sorted by repository ID and slug. An unrecorded row shows `<repository-id>/<slug>`, and its statuses come from the frontmatter of `spec.md`, `plan.md`, and `tasks.md`, or `missing` for an absent document. Like `delegate`, the viewer hides a whole unrecorded change when its folders or documents are unsafe: links, or entries of another user. The `reviews` folder there holds [review reports](review.md#the-review-report) and is no change. Repository and `Unrecorded` headings are strips on a darker surface. The selected row is filled in a lighter surface with an accent bar `▌` at its left edge; with `NO_COLOR`, it starts with `>`.

A row shows three small filled cells for `spec`, `plan`, and `tasks`, in that order, coloured by status: approved in the success colour, draft in warning, done in info, abandoned and missing in neutral, and any other status in danger. With `NO_COLOR`, the cells are markers: `○` draft, `●` approved, `✓` done, `✗` abandoned, `·` missing, and `?` for any other status.

The row rules follow the screen width. From 60 columns, a row shows the change ID, slug, ticket, and document cells, then pills. A recorded open change with blocking prerequisites shows a `blocked` pill. After it, a queued, unclaimed open change with a target machine shows `Queued for <machine>` as a pill, then its harness pill. The harness pill includes ` · <model>` when a model is recorded, for example `claude · opus`. Without a target machine, it shows only the harness pill. The values `claude`, `pi`, and `copilot` use the info colour. A missing harness type shows `no harness` in warning. Any other value is shown as given in neutral. A claimed open change shows an `@<machine>` pill instead. A recorded row with a merge request status from `logbook list --json` shows it as a pill, such as `mr open`; a change without one shows none. A queued, unclaimed change with a review request also shows a `review` pill in the info colour after its harness pill. A change with a [review](#review) shows its latest verdict as the last pill. Done and abandoned changes and unrecorded changes have no `blocked`, harness, review-request, or `@<machine>` pill. A recorded row ends with a [watcher failure](#watcher-failures) marker when the watcher has one for it. A row that is too wide drops its ticket first. Then it cuts its slug to fit and ends it with `…`, for example `NBR-0061 validate-deleg…`, keeping at least 8 slug characters; when fewer fit, the row shows the ID, cells, pills, and marker only. From 40 to 59 columns, a row shows only the change ID, its document cells, and a short watcher failure marker. With `NO_COLOR`, pills are words in brackets, such as `[blocked]`, `[pi · gpt-5]`, `[review]`, `[no harness]`, `[mr open]`, and `[review clean]`.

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

A marker is in the danger colour for `needs you` and in the warning colour for `retrying`. A marker that does not fit the row goes on a line of its own below it. From 40 to 59 columns, the marker is only `retrying` or `needs you`. The viewer does not restart a stopped watcher; see [ADR 0012](adr/0012-the-viewer-starts-and-stops-the-watcher.md).

### Watcher log screen

Press `l` outside filter editing in the list or reader to open this machine's log for today. The screen reads `watch-YYYY-MM-DD.log` from the state directory, whether the viewer started the watcher or `--no-watch` is set. The strip shows the date and the watcher pill of the [status bar](#status-bar).

Press `[` to open the newest earlier daily log file. Press `[` again to move further back. Press `]` to move forward. The viewer skips dates without a file. Today is always a step, even when today's file is absent. From the newest earlier file, `]` returns to today. Today's file refreshes and follows the new UTC day at midnight. An earlier file does not change on refresh.

A log line that matches the watcher format shows its time, an event pill, its subject, and the remaining text. An event pill is the short label before the subject. Known phrases have labels and tones: `draft <url>` becomes `mr draft` in info; `took over the lock` becomes `takeover` in warning; `not claimed` and `skipped` are warning; `cleanup skipped` is neutral; `merged`, `cleaned up`, and `recovered` are success; `error` and `stopped on an error` are danger. Unknown phrases use their first word in neutral. A line outside the watcher format stays plain text. With `NO_COLOR`, the draft pill reads `[mr draft]`. Long lines wrap. The scroll keys move through the lines. When there are no lines to show and no filter is on, the screen says `No watcher log for <date> yet.`

Press `c` to show only lines for the change selected when the log opened. Press `c` again to remove the change filter. With no selected change, `c` does nothing. Press `e` to show only lines whose pills are warning or danger. Press `e` again to remove the problem filter. The filters work together. The strip names each active filter, such as `NBR-0047 · problems`. When no line matches, the screen says `No lines match the filter for <date>.` The filters stay on while moving between days. The scroll stays at the end when it was at the end. Otherwise it is clamped to the new lines.

The viewer keeps up to 200 viewer notices in memory. It shows failed pause or resume commands, failed readiness checks, watcher start failures, and the notice that another process's watcher runs. These lines have the subject `viewer`. They appear only on today's log, in time order. Failure lines have an error pill. The notice about another process is neutral. The `d` and `w` notices clear from the screen on the next key press, but the log lines stay until the viewer closes. The viewer writes no notice file.

If this viewer's watcher stops on an error, the screen shows the reason above the log lines. It uses the child's standard error output first. Otherwise, it uses the last `<subject> error: …` line written after this watcher process started and before another process started. Otherwise, it shows `watcher exited with code <n>` or `watcher exited with <signal>`. It does not use another process's log line.

Press `w` to stop a watcher that this viewer started and that is still running, or to start a watcher when none runs. A new watcher uses the viewer's interval and agent limit, or their defaults when none were given; this also works with `--no-watch`. If another process holds the live lock, `w` leaves that watcher running and shows a notice. While the viewer's watcher is stopping, `w` does nothing. Press `d` to run `bridge watch --pause` when delegation is on, or `bridge watch --resume` when it is paused. This works whether a watcher runs and with `--no-watch`. While the command runs, another `d` does nothing. When it fails, the screen shows the last standard error line as a notice. When the pause state is set, the watcher status ends with ` · delegation paused` for every watcher state, such as `watcher on · delegation paused` and `watcher off · delegation paused`. Press `r` to switch to the readiness screen. Press `Esc` or `l` to return to the list or reader that opened the log, or that opened the readiness screen when the log was opened from there. This key partly replaces [ADR 0012](adr/0012-the-viewer-starts-and-stops-the-watcher.md), as [ADR 0015](adr/0015-the-change-owner-turns-the-watcher-on-and-off.md) records.

### Readiness screen

Press `r` outside filter editing in the list or reader to open the saved agent readiness report. The screen uses the viewer's style: status pills, a stacked bar in the palette's tones, and the filled selected row of the changes list.

From 100 columns, the screen shows three areas. The overview spans the full width on a surface. Below it, the repository list is on the left and the detail of the selected repository is on the right, on different surfaces. The left column follows the changes screen's width rule: a third of the width and at least 44 columns. Below 100 columns, the screen shows the overview and the list. Press `Enter` to open the selected repository's detail as a full screen. In that screen, the scroll keys scroll the detail, and `Esc` or `q` return to the list with the same selection.

The overview shows, from top to bottom:

- while a check runs, `Checking agent readiness… showing the last result.`; after a failed check, `Readiness check failed:` and the child's last error line;
- a pill per status with its count, in the order `ready`, `partly ready`, `not ready`, `check failed`, and `not checked`;
- `checked <age> ago · <checked_at>`, with the age as `<1m`, minutes, hours, or days;
- a stacked bar of the checked repositories: `ready` in the success colour, `partly ready` in warning, and `not ready` in danger;
- `Required:` and `Recommended:` lines that name each check with a short label and how many checked repositories pass it, such as `README 20/20`. The labels are `README`, `CONTRIBUTING`, `AGENTS/CLAUDE`, `GLOSSARY`, `ADRs`, and `CONSTITUTION`.

On a short screen, the overview drops its `Required:` and `Recommended:` lines first, so the list keeps at least eight rows. Without a stored report, the overview says that no result is stored and names `s`, and the list and detail are empty.

The list has two sections. `Checked` holds the checked repositories, sorted `not ready`, `partly ready`, then `ready`, and by ID within a status. `Not checked or failed` holds `check failed` and then `not checked` repositories, sorted by ID within a status. A section without repositories is left out. Each row starts with a status icon: `●` ready, `◐` partly ready, `○` not ready, `⚠` check failed, and `–` not checked. A checked repository's row then shows its ID and one mark per check in report order: the three required marks, a gap, and the three recommended marks, such as `●●● ○○○`. `●` is a passed check in the success colour and `○` a failed one, in danger for a required check and dim for a recommended one. Section headings are strips on a darker surface. A row in the second section shows the icon and the ID only. An ID that does not fit is shortened with `…`. The list scrolls to keep the selected row in view.

For a checked repository, the detail shows its status pill, `Required <passed>/3 · Recommended <passed>/3`, and its checks under the headings `Required` and `Recommended`, each with `✓` in the success colour or `✗` in danger. Under each failed check, an indented, dim fix hint says what to add:

| Check | Fix hint |
| --- | --- |
| `README.md` | Add a non-empty README.md at the repository root. |
| `CONTRIBUTING.md` | Add a non-empty CONTRIBUTING.md at the repository root. |
| `AGENTS.md or CLAUDE.md` | Add a non-empty AGENTS.md or CLAUDE.md at the repository root. |
| `GLOSSARY.md or GLOSSARY-MAP.md` | Add a non-empty GLOSSARY.md or GLOSSARY-MAP.md at the repository root. |
| `docs/adr/ contains a file` | Add at least one file to docs/adr/. |
| `CONSTITUTION.md` | Add a non-empty CONSTITUTION.md at the repository root. |

A check without a hint shows none. For a `check failed` or `not checked` repository, the detail shows the status pill and the report's reason instead of checks.

`↑`/`↓`, `k`/`j`, `PgUp`/`PgDn`, `g`, and `G` move the selection through the list, across both sections; `PgUp` and `PgDn` move by the visible list height. The selection keeps its repository ID across refreshes and new reports. When the ID is gone, the first row is selected. Press `l` to switch to the watcher log. On the list, press `r`, `Esc`, or `q` to return to the list or reader that opened the readiness screen, or that opened the log when the readiness screen was opened from there.

Press `s` to start `bridge readiness --json` as a child. While it runs, the overview shows `Checking agent readiness…` when no result is stored, or `Checking agent readiness… showing the last result.` above the stored result. The status bar starts with `checking…`; another `s` does nothing. When it ends, the screen reads the saved report again. If the child fails, the overview shows its last error line. When the viewer closes, it sends SIGTERM to a running check child and waits for it to stop. The viewer itself writes no files.

With `NO_COLOR`, pills show their status in brackets, such as `[ready 9]`; the selected row starts with `>`; and the stacked bar uses `█` for ready, `▓` for partly ready, and `░` for not ready. The status icons and the check marks keep their different shapes.

### Focus and keys

In the split layout, the changes list has focus when the viewer starts. The focused side shows its heading in the accent colour: the list's `Changes` heading, or the card's title. The other side's heading is dim. With `NO_COLOR`, the focused side's heading starts with `*`. The status bar shows the keys for the focused side.

| Keys | Where | Action |
| --- | --- | --- |
| `↑`/`↓`, `k`/`j` | Changes list | Move the selection, also across the `Unrecorded` section |
| `a`, `/` | Changes list | Toggle open and all changes; edit the filter |
| `s` | Changes list; document, reader | Force the next Logbook list read to sync now |
| `Tab`, `Enter` | Split layout, changes list | Focus the card and document |
| `l` | List or reader, outside filter editing | Open today's watcher log |
| `r` | List or reader, outside filter editing | Open the readiness screen |
| `Enter` | Single layout, list | Open the reader |
| `Shift-Tab`, `h`, `Esc`, `q` | Split layout, document | Focus the changes list |
| `Esc`, `q` | Single layout, reader | Return to the list |
| `Esc`, `l` | Watcher log | Return to the list or reader that opened the log or the readiness screen |
| `r` | Watcher log | Switch to the readiness screen |
| `↑`/`↓`, `k`/`j`, `PgUp`/`PgDn`, `g`, `G` | Readiness screen, list | Move the selection, also across the `Not checked or failed` section |
| `Enter` | Readiness screen, list, single layout | Open the selected repository's detail as a full screen |
| `↑`/`↓`, `k`/`j`, `PgUp`/`PgDn`, `g`, `G` | Readiness screen, detail screen | Scroll the detail |
| `Esc`, `q` | Readiness screen, detail screen | Return to the readiness list with the same selection |
| `r`, `Esc`, `q` | Readiness screen, list | Return to the list or reader that opened the readiness screen or the log |
| `r` | Readiness screen, detail screen | Return to the list or reader that opened the readiness screen or the log |
| `l` | Readiness screen | Switch to the watcher log |
| `s` | Readiness screen | Start a readiness check; ignore another `s` while it runs |
| `↑`/`↓`, `k`/`j`, `PgUp`/`PgDn`, `g`, `G` | Watcher log | Scroll the log |
| `[`, `]` | Watcher log | Move to an earlier or later kept daily log file |
| `c` | Watcher log | Toggle the filter for the change selected when the log opened |
| `e` | Watcher log | Toggle the warning and danger filter |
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

The viewer refreshes every 2 seconds without blocking the keys. It reads `logbook list --json` and `logbook volumes --json` on each refresh. It reads the `delegation-paused` file on each refresh. While the readiness screen is open, it also reads `readiness.json` from the state directory. It also reads the watcher's state file for the [watcher failures](#watcher-failures). It keeps the selection by change ID, re-reads the shown document, and keeps the document's scroll position and pan offset when its text does not change. The status bar always shows the watcher pill; see [Status bar](#status-bar). On `q`, Ctrl-C, SIGTERM, or SIGHUP, the viewer sends SIGTERM to children it started, shows the `stopping…` pill while it waits for its watcher, and restores the terminal after its children exit: it leaves the alternate screen, shows the cursor, and turns raw mode off. An error while a screen is drawn stops the children and restores the terminal the same way before the error is reported. It ignores more quit keys and signals while it waits. The pan offset resets when the viewer switches to another document or change. When `logbook list` fails or returns invalid JSON, the viewer keeps the last recorded changes, shows the error, and tries again on the next refresh. Unrecorded changes are still shown.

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

The viewer uses one fixed palette based on gruvbox dark, defined in `src/stations/viewer/ui/palette.ts`: a base background, three surface shades, a text and a dim text colour, an accent colour, and pill colours for success, warning, danger, info, and neutral ([ADR 0025](adr/0025-the-viewer-uses-its-own-palette.md)). It does not follow the terminal's theme. It picks its colour depth from the environment once at start: 24-bit when `COLORTERM` is `truecolor` or `24bit`, the 256 colours when `TERM` contains `256color`, and the 16 ANSI colours otherwise. Each palette colour maps to the nearest colour of that depth. With only 16 colours, the surface shades may look the same.

`NO_COLOR` turns all colours and text styles off, and the viewer writes no escape sequences for them. Pills become words in brackets, such as `[spec approved]` and `[mr open]`; the document cells become the markers `○ ● ✓ ✗ · ?`; the selected row starts with `>`; the active tab and the current document are in brackets, such as `[Changes]` and `[spec]`; the focused heading of the split layout starts with `*`; and strips and surfaces become empty space. The rendered view still shows its indents, bullets, task boxes, tables, diagrams, blockquote bars, and class legend. The raw/rendered view choice stays set across documents and changes until `m` is pressed again. The viewer itself writes no files. Viewer notices stay in memory and disappear when the viewer closes. The watcher writes its daily log and `watcher-state.json`; a `bridge watch --pause` or `--resume` child writes `delegation-paused`; a readiness child writes `readiness.json`. If a hard kill leaves the terminal in raw mode, run `reset` to restore it.

The Bridge viewer is the only change viewer; see [ADR 0004](adr/0004-the-change-viewer-lives-in-the-bridge.md).
