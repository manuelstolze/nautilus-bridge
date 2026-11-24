# The viewer

This document describes the `view` command. The Bridge's design is in [docs/structure.md](structure.md).

## View

```bash
bridge view [--no-watch] [--interval <seconds>] [--max-agents <n>]
```

`bridge view` opens a read-only viewer of the changes. It needs an interactive terminal; when one is not available, it reports an external failure and exits with code 4. Unknown options and invalid values are `usage` errors with exit code 1. `--interval` and `--max-agents` use the same value rules as [`bridge watch`](watch.md#watch); `--no-watch` cannot be used with either option. `-h` and `--help` show the view options. Failed command messages and shared exit codes are in [Command errors](structure.md#command-errors).

### Startup checks

The viewer needs the Logbook and at least one volume. A failed `bridge view` prints its message on standard error. Before it draws the screen, it runs `logbook --version --json` and requires version `^1.0`. An old or unreadable version stops the viewer with `module-version-unsupported`, an external error with exit code 4, and says to run `git pull && npm ci` in the Logbook checkout.

- Without the Logbook command, found as in [Finding them](structure.md#finding-them), it returns `logbook-unavailable`, an external error with exit code 4. The message says that the command is not available on `PATH` or through `NAUTILUS_LOGBOOK`.
- It runs `logbook check --json` once. When a warning says no volume is registered, it returns `refused`, exit code 3, and prints ``The Logbook has no volume. Create one with `logbook init <name>`.``

Other warnings and errors in the Logbook's content do not stop it. If `check` cannot run, the viewer starts and the refresh shows any `list` errors. After these startup checks pass, the viewer starts `bridge watch` as a silent, detached child unless `--no-watch` is set or a live `watch.lock` already exists. The detached child does not receive the viewer terminal's SIGHUP. The viewer itself writes nothing to the Logbook, Charts, or a target repository. It does not stop a watcher that it did not start. If the watcher it starts cannot start or stops with an error, the viewer stays open and shows the reason on the log screen. The viewer does not restart a failed watcher by itself; press `w` on the log screen to start one again. On the readiness screen, it can start a separate `bridge readiness --json` child. That child saves the report; the viewer does not write it.

### Panels and layouts

The viewer draws its screens with Ink, without JSX or a build step ([ADR 0024](adr/0024-the-viewer-draws-with-ink.md)). It draws in bordered panels. A panel has a rounded border, a title in its top border, content clipped to its inside, and a focused state. The shared parts in `src/stations/viewer/ui/parts.ts`, a panel, a tab bar, a status badge, a stacked bar, a selected row, and the help and warning lines, know nothing about changes or readiness, so later changes can build screens from them. The viewer itself stays read-only.

Every screen shows a tab bar on its first row: `Changes`, `l Log`, and `r Readiness`, in this order. The list, the reader, and the split layout belong to `Changes`. The current screen's tab is in reverse video and bold, or in brackets, such as `[l Log]`, with `NO_COLOR`. The panels start on the row below the tab bar.

- **Split layout**, at 100 columns or more, laid out like lazygit:
  - the **changes panel**, top left;
  - the **details panel**, bottom left, which shows the selected change;
  - the **document panel**, on the right, which shows the selected change's document.

  The left column is a third of the width, rounded down, and at least 44 columns. The details panel fits its content. When the terminal is too short, the details panel shrinks first, and the changes panel keeps at least three rows. The last screen line is the help line.
- **Single layout**, below 100 columns: the list, reader, and watcher log are full-width screens, and the readiness screen shows its overview above its list; see [Readiness screen](#readiness-screen). `Enter` opens the reader. `l` opens today's watcher log. `r` opens the readiness screen from the list or reader, outside filter editing. `Esc` or `q` returns from the reader to the list. The log screen returns to the screen that opened it with `Esc` or `l`. The readiness screen returns with `r`, `Esc`, or `q`. `l` on the readiness screen opens the log, and `r` on the log opens the readiness screen; then `Esc` returns to the list or reader that opened the first of them. From 40 to 59 columns, a list row shows only the change ID and its markers. Below 40 columns, the list shows `Pane too narrow` until the terminal is resized.

The layout follows the width on every resize and keeps the selection.

### The changes panel

The changes panel shows the recorded changes from `logbook list --json`, grouped by repository and sorted by change ID. A repository header reads `<repository> · <volume>` when the Logbook gives the volume, with one header for each volume that holds the repository's changes. Below them, a section `Unrecorded` lists the [unrecorded changes](structure.md#unrecorded-changes) in `<temporary folder>/nautilus-bridge/`, sorted by repository ID and slug. An unrecorded row shows `<repository-id>/<slug>`, and its statuses come from the frontmatter of `spec.md`, `plan.md`, and `tasks.md`, or `missing` for an absent document. Like `delegate`, the viewer hides a whole unrecorded change when its folders or documents are unsafe: links, or entries of another user. Repository and `Unrecorded` headers are bold and dimmed, and the selected row is in reverse video.

A row shows one marker each for `spec`, `plan`, and `tasks`, in that order: `○` draft, `●` approved, `✓` done, `✗` abandoned, `·` missing, and `?` for any other status. With colour, draft is yellow, approved green, done blue, and abandoned and missing are dimmed.

The row rules follow the screen width. From 60 columns, a row shows the change ID, slug, ticket, and markers. A recorded row ends with `mr=<status>`, the merge request status from `logbook list --json`, or `mr=-` without one; unrecorded rows have no such badge. A recorded open change with blocking prerequisites shows `blocked` before `mr=<status>`. After `blocked`, a queued, unclaimed open change shows `queued`, and a claimed open change shows `@<machine>`. Done and abandoned changes and unrecorded changes have none of these badges. A recorded row ends with a [watcher failure](#watcher-failures) marker after `mr=<status>` when the watcher has one for it. A row that does not fit the changes panel of the split layout leaves out its slug and ticket and keeps its markers and badges. In the single layout, a row that does not fit puts its markers and badges on lines of their own. From 40 to 59 columns, a row shows only the change ID, its markers, and a short watcher failure marker.

The panel shows open changes by default: changes whose `spec.md` is not `done` or `abandoned`. Press `a` to show all changes. Press `/` to filter by change ID, slug, repository, ticket, or volume; for an unrecorded change, the filter matches its repository ID and slug. The filter ignores letter case. Press `Enter` to keep the filter or `Esc` to clear it. While the filter is edited, keys type into it. The title shows the mode and the number of visible changes, for example `Changes (open, 12)`, followed by ` /<filter>` while a filter is set.

### The details panel

The details panel shows the selected change, one fact per line, and leaves out facts that are not set:

- the change ID, or `<repository-id>/<slug>` for an unrecorded change, and the slug;
- the repository, the volume for a recorded change, and the ticket;
- the status of `spec`, `plan`, and `tasks` in words;
- for a recorded change, the merge request status, the merge request link, the branch, and the remote, from `merge_request_status`, `merge_request`, `branch`, and `remote` in `logbook list --json`;
- one `Blocked by <id> (<reason>)` line for each blocking prerequisite of an open recorded change, in order. The lines disappear after a refresh when no prerequisites block.
- below them, for an open recorded change, `Queued: branch <branch>, harness type <harness-type>` when it is queued and unclaimed, or `Claimed by <machine>, branch <branch>` when it is claimed.

Lines wrap to the panel width. With no selected change, the panel shows `No change selected`. In the single layout, the reader shows these lines above the document, inside its panel.

### The document panel

The document panel shows `spec.md`, `plan.md`, or `tasks.md` of the selected change. It renders Markdown headings, emphasis, inline code, code blocks, lists, task boxes, tables, blockquotes, rules, and links. Frontmatter stays raw and dimmed. A Mermaid fence is drawn as Unicode box art. A legend names nodes assigned to `classDef` classes; `new`, `changed`, and `removed` are colored when color is available. If a diagram type is unsupported, the source does not parse, or the renderer fails, the panel shows a short reason and the source as code. Other code blocks stay code. For a recorded change, it reads text with `logbook show <change-id> --document <kind> --json`. A document that `logbook list --json` lists as `missing` shows `<document>.md does not exist yet` without that read, like an unrecorded one; any other failed read appears as an error in the panel. For an unrecorded change, it reads the document from the temporary folder; a missing file shows `<document>.md does not exist yet`. Prose and tables wrap to the panel width; code and diagrams do not. In the split layout, all code and diagrams share one pan offset. The title names the three documents and marks the current one, for example `[spec] plan tasks`. In the single layout, the reader's title starts with the change, for example `demo/NBR-0001-first · [spec] plan tasks`.

In the split layout, the document follows the selection: moving the selection reads the newly selected change's document of the same kind, scrolled to the top. Reads are not cancelled, but only the latest selection's document is shown; a read that finishes after the selection has moved on is dropped. In the single layout, `Enter` opens `spec.md` first.

### Watcher failures

On each refresh, the viewer reads the watcher's [state file](watch.md#state-file), `watcher-state.json` in the state directory, only while `watch.lock` names a live watcher, so a file left by a killed watcher shows nothing. A missing or unreadable file shows no markers and no error. The viewer only reads the file. Times are local `HH:MM`:

- A change the watcher retries shows `retrying since HH:MM (<reason>)`.
- A change whose delegation failed after its claim shows `needs you: <reason>`.
- An open change on a failing host shows `retrying since HH:MM (<host>: <reason>)` with the host's reason.
- A failure of the whole poll, such as a failed `logbook list`, replaces `watcher on` in the help line with `watcher retrying since HH:MM (<reason>)`.

A marker that does not fit the row goes on a line of its own below it. From 40 to 59 columns and in the compact rows of the split layout, the marker is only `retrying` or `needs you`. The viewer does not restart a stopped watcher; see [ADR 0012](adr/0012-the-viewer-starts-and-stops-the-watcher.md).

### Watcher log screen

Press `l` outside filter editing in the list or reader to open this machine's log for the current UTC day. The screen reads `watch-YYYY-MM-DD.log` from the state directory, whether the viewer started the watcher or `--no-watch` is set. It uses the reader's panel, colors, help line, wrapping, and scroll keys. It shows `No watcher log for <date> yet.` when the file is absent. If the viewer's watcher stops on an error, the screen shows the reason above the log lines. Press `w` to stop a watcher that this viewer started and that is still running, or to start a watcher when none runs. A new watcher uses the viewer's interval and agent limit, or their defaults when none were given; this also works with `--no-watch`. If another process holds the live lock, `w` leaves that watcher running and shows a notice. The notice clears on the next key press or when the screen closes. While the viewer's watcher is stopping, `w` does nothing. The help line says `w watcher on/off`. While the view is at the end, refresh keeps it at the end when new lines arrive. When it is scrolled up, refresh keeps that position and clamps it if the file gets shorter. The screen switches to the new day's file after UTC midnight. Press `r` to switch to the readiness screen. Press `Esc` or `l` to return to the list or reader that opened the log, or that opened the readiness screen when the log was opened from there. This key partly replaces [ADR 0012](adr/0012-the-viewer-starts-and-stops-the-watcher.md), as [ADR 0015](adr/0015-the-change-owner-turns-the-watcher-on-and-off.md) records.

### Readiness screen

Press `r` outside filter editing in the list or reader to open the saved agent readiness report. The screen uses the viewer's visual language: status badges, a stacked bar, and a selected row in the 16 ANSI colours.

From 100 columns, the screen shows three panels. The overview panel spans the full width. Below it, the repository list is on the left and the detail of the selected repository is on the right. The left column follows the changes screen's width rule: a third of the width and at least 44 columns. Below 100 columns, the screen shows the overview and the list. Press `Enter` to open the selected repository's detail as a full screen. In that screen, the scroll keys scroll the detail, and `Esc` or `q` return to the list with the same selection.

The overview shows, from top to bottom:

- while a check runs, `Checking agent readiness… showing the last result.`; after a failed check, `Readiness check failed:` and the child's last error line;
- a badge per status with its count, in the order `ready`, `partly ready`, `not ready`, `check failed`, and `not checked`;
- `checked <age> ago · <checked_at>`, with the age as `<1m`, minutes, hours, or days;
- a stacked bar of the checked repositories: `ready` green, `partly ready` yellow, and `not ready` red;
- `Required:` and `Recommended:` lines that name each check with a short label and how many checked repositories pass it, such as `README 20/20` and `Agent skills 7/20`. The labels are `README`, `CONTRIBUTING`, `AGENTS/CLAUDE`, `Agent skills`, `GLOSSARY`, `ADRs`, and `CONSTITUTION`.

On a short screen, the overview drops its `Required:` and `Recommended:` lines first, so the list keeps at least eight rows. Without a stored report, the overview says that no result is stored and names `s`, and the list and detail panels are empty.

The list has two sections. `Checked` holds the checked repositories, sorted `not ready`, `partly ready`, then `ready`, and by ID within a status. `Not checked or failed` holds `check failed` and then `not checked` repositories, sorted by ID within a status. A section without repositories is left out. Each row starts with a status icon: `●` ready, `◐` partly ready, `○` not ready, `⚠` check failed, and `–` not checked. A checked repository's row then shows its ID and one mark per check in report order: the four required marks, a gap, and the three recommended marks, such as `●●●● ○○○`. `●` is a passed check and `○` a failed one. A row in the second section shows the icon and the ID only. An ID that does not fit is shortened with `…`. The list scrolls to keep the selected row in view.

For a checked repository, the detail shows its status badge, `Required <passed>/4 · Recommended <passed>/3`, and its checks under the headings `Required` and `Recommended`, each with `✓` or `✗`. Under each failed check, an indented, dim fix hint says what to add:

| Check | Fix hint |
| --- | --- |
| `README.md` | Add a non-empty README.md at the repository root. |
| `CONTRIBUTING.md` | Add a non-empty CONTRIBUTING.md at the repository root. |
| `AGENTS.md or CLAUDE.md` | Add a non-empty AGENTS.md or CLAUDE.md at the repository root. |
| `## Agent skills heading` | Add a line that is exactly `## Agent skills` to AGENTS.md or CLAUDE.md. |
| `GLOSSARY.md or GLOSSARY-MAP.md` | Add a non-empty GLOSSARY.md or GLOSSARY-MAP.md at the repository root. |
| `docs/adr/ contains a file` | Add at least one file to docs/adr/. |
| `CONSTITUTION.md` | Add a non-empty CONSTITUTION.md at the repository root. |

A check without a hint shows none. For a `check failed` or `not checked` repository, the detail shows the status badge and the report's reason instead of checks.

`↑`/`↓`, `k`/`j`, `PgUp`/`PgDn`, `g`, and `G` move the selection through the list, across both sections; `PgUp` and `PgDn` move by the visible list height. The selection keeps its repository ID across refreshes and new reports. When the ID is gone, the first row is selected. Press `l` to switch to the watcher log. On the list, press `r`, `Esc`, or `q` to return to the list or reader that opened the readiness screen, or that opened the log when the readiness screen was opened from there.

Press `s` to start `bridge readiness --json` as a child. While it runs, the overview shows `Checking agent readiness…` when no result is stored, or `Checking agent readiness… showing the last result.` above the stored result. The help line starts with `checking…`; another `s` does nothing. When it ends, the screen reads the saved report again. If the child fails, the overview shows its last error line. When the viewer closes, it sends SIGTERM to a running check child and waits for it to stop. The viewer itself writes no files.

With `NO_COLOR`, badges show their status in brackets, such as `[ready 5]`; the selected row starts with `>`; and the stacked bar uses `█` for ready, `▓` for partly ready, and `░` for not ready. The status icons and the check marks keep their different shapes.

### Focus and keys

In the split layout, the changes panel has focus when the viewer starts. The focused panel's border is green and bold, and the help line shows the keys for the focused panel.

| Keys | Where | Action |
| --- | --- | --- |
| `↑`/`↓`, `k`/`j` | Changes panel, list | Move the selection, also across the `Unrecorded` section |
| `a`, `/` | Changes panel, list | Toggle open and all changes; edit the filter |
| `s` | Changes panel, list; document panel, reader | Force the next Logbook list read to sync now |
| `Tab`, `Enter` | Split layout, changes panel | Focus the document panel |
| `l` | List or reader, outside filter editing | Open today's watcher log |
| `r` | List or reader, outside filter editing | Open the readiness screen |
| `Enter` | Single layout, list | Open the reader |
| `Shift-Tab`, `h`, `Esc`, `q` | Split layout, document panel | Focus the changes panel |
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
| `w` | Watcher log | Stop this viewer's watcher or start one; leave another process's watcher running |
| `q` | Watcher log | Quit the viewer |
| `q` | Changes panel, list | Quit |
| `1`, `2`, `3` | Both panels in the split layout; the reader | Show `spec.md`, `plan.md`, or `tasks.md` |
| `[`, `]` | Both panels in the split layout; the reader | Cycle through spec, plan, and tasks |
| `↑`/`↓`, `k`/`j`, `PgUp`/`PgDn`, `g`, `G` | Document panel, reader | Scroll |
| `←`, `→` | Document panel, reader | Pan code blocks and diagrams by about half the panel width |
| `m` | Document panel, reader | Switch between the rendered view and the raw Markdown view |

### Refresh and colour

The viewer refreshes every 2 seconds without blocking the keys. It reads `logbook list --json` and `logbook volumes --json` on each refresh. While the readiness screen is open, it also reads `readiness.json` from the state directory. It also reads the watcher's state file for the [watcher failures](#watcher-failures). It keeps the selection by change ID, re-reads the shown document, and keeps the document's scroll position and pan offset when its text does not change. The help line always shows the watcher state: `watcher on` means a live watcher runs on this machine, or `watcher retrying since HH:MM (<reason>)` while it [retries a whole poll](#watcher-failures); `watcher off` means none runs; `watcher stopped on error` means the viewer's watcher failed or stopped unexpectedly; and `stopping watcher…` means the viewer waits for its watcher to exit. On `q`, Ctrl-C, SIGTERM, or SIGHUP, the viewer sends SIGTERM to children it started, shows `stopping watcher…` while it waits for its watcher, and restores the terminal after its children exit: it leaves the alternate screen, shows the cursor, and turns raw mode off. An error while a screen is drawn stops the children and restores the terminal the same way before the error is reported. It ignores more quit keys and signals while it waits. The pan offset resets when the viewer switches to another document or change. When `logbook list` fails or returns invalid JSON, the viewer keeps the last recorded changes, shows the error, and tries again on the next refresh. Unrecorded changes are still shown.

The right side of the help line shows sync status for each volume whose state is not `none`, in Logbook order. It shows synced volumes as `private ✓ <1m`, ahead volumes as `work ↑1`, behind volumes as `work ↓2`, diverged volumes as `work ⚠ diverged`, and disabled sync as `work off`. The age since the last fetch reads `<1m`, whole minutes, or whole hours. Colour marks synced green, ahead and behind yellow, and diverged red. With `NO_COLOR`, it uses words, such as `private synced <1m` and `work ahead 1`. When the line is short, it shortens or drops sync items before it shortens key help. While a forced sync runs, the help line shows `syncing…`.

Warnings from Logbook `list`, `show`, and `volumes` reads appear on a separate line above the help line. The line starts with `⚠`, or `warning:` with `NO_COLOR`, and ends at the screen width. It clears after a refresh with no warnings. If `volumes` fails or returns invalid JSON, the viewer keeps its last sync items, shows the error on this line, and retries on the next refresh. Press `s` in the changes panel or document panel, outside filter editing, to force the next `list` read to sync every volume now. This key forces a read; the viewer still writes nothing. The keys remain active while the read runs, and another `s` has no effect until it ends.

The viewer writes only the 16 ANSI colours, reverse video, bold, and dim, so it follows the terminal's theme; panels keep the terminal background. `NO_COLOR` disables colours and text styles. The rendered view still shows its indents, bullets, task boxes, tables, diagrams, blockquote bars, and class legend. Borders and markers stay, and the focused panel shows `*` before its title. The raw/rendered view choice stays set across documents and changes until `m` is pressed again. The viewer itself writes no files; the watcher writes its daily log and `watcher-state.json`, and a readiness child writes `readiness.json`. If a hard kill leaves the terminal in raw mode, run `reset` to restore it.

The Bridge viewer is the only change viewer; see [ADR 0004](adr/0004-the-change-viewer-lives-in-the-bridge.md).
