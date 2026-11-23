# Agent readiness

`bridge readiness [--json]` checks the agent readiness of each repository listed by Charts. Agent readiness is a status and count that show whether a repository has the agreed files and guidance for agent work. The command needs Charts and Git.

## Checks

The command checks these files at each repository's root. The `docs/adr/` check looks for at least one file in that folder.

| Check | Kind |
| --- | --- |
| `README.md` exists and is not empty | Required |
| `CONTRIBUTING.md` exists and is not empty | Required |
| `AGENTS.md` or `CLAUDE.md` exists and is not empty | Required |
| `AGENTS.md` or `CLAUDE.md` has a line that is exactly `## Agent skills` | Required |
| `GLOSSARY.md` or `GLOSSARY-MAP.md` exists and is not empty | Recommended |
| `docs/adr/` contains at least one file | Recommended |
| `CONSTITUTION.md` exists and is not empty | Recommended |

The heading check reads `AGENTS.md` and `CLAUDE.md` as they are. It does not follow imports. It ignores spaces at the end of the heading line.

A checked repository is `ready` when all four required checks pass, `partly ready` when some but not all required checks pass, and `not ready` when no required checks pass. The three recommended checks affect the passed count but not the status. Each row shows the passed count out of seven.

A repository is `check failed` when the Bridge cannot read it. It is `not checked` when Charts does not give the local path or default branch needed to read a local repository. These statuses are separate from the three readiness statuses.

## How the command reads repositories

The Bridge gets the repository list from `charts find --json`. It gets each repository's local path with `charts show <id> --json`.

For an entry with a remote, the Bridge reads the default branch through a temporary, shallow Git clone. A shallow clone has limited history. Git downloads only the checked file contents that it needs. The Bridge does not read or change the local checkout, even when Charts lists one. It removes the temporary clone after the read. The clone does not wait for a password prompt.

For an entry without a remote, the Bridge reads the default-branch ref from the local checkout when Charts reports a usable local path and a default branch. A ref is Git's stored name for a branch. It does not fetch or check out a branch. Without a usable path or default branch, the result is `not checked` with a reason.

A read error, such as a failed clone, gives `check failed` and the error reason. The command does not reuse an earlier result for that repository.

## Output and stored result

Without `--json`, the command prints one row per repository. Each row shows the repository ID, status, passed count, and one pass or fail mark for each check. It then prints totals for all five statuses. With `NO_COLOR`, it uses `yes` and `no` marks.

With `--json`, the command prints only the report as JSON. The report has `checked_at`, totals, and one row per repository. Each row has its ID, status, passed count, total, checks, and, when needed, a reason. `check_failed` and `not_checked` are separate total fields.

The command saves the latest report as `readiness.json` on this machine. It uses `$XDG_STATE_HOME/nautilus-bridge/` when `XDG_STATE_HOME` is set. Otherwise, it uses `~/.local/state/nautilus-bridge/`. A completed run exits with code 0 for any repository status. If Charts is not available, it prints that fact and exits with code 1.

The readiness screen in [`view`](view.md#readiness-screen) shows the saved report and can start a new check.
