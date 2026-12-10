# Working with a change

This document describes what the change owner sees while the Bridge prepares, specifies, plans, and sets up a change: command errors, unrecorded changes, approval, `bridge prepare`, the specify and tasks skills, specify sessions, and the deck. Commands that delegate, review, watch, and view have their own documents.

## Command errors

A failed command with `--json` returns an error object, for example `{"error":{"code":"change-not-found","message":"Change not found: NBR-0006","details":{"change":"NBR-0006"}}}`. Without `--json`, it writes the message to standard error. Exit codes are 1 for usage errors, 2 for not found, 3 for refusals, and 4 for external failures. `unauthenticated`, an external failure with exit code 4, means a tool's login is missing or was rejected, such as `gh` exiting with code 4 or a known login message from `glab` or `git`; the watcher stops on it ([Errors](watch.md#errors)). `bridge describe --json` lists the error codes and each command's usage, options, output, and error codes; this table gives every code it lists. A code passed through from the Logbook keeps the Logbook's meaning and exit code.

| Code | Exit code | Meaning |
| --- | --- | --- |
| `usage` | 1 | The command, an argument, or an option is invalid |
| `worktree-missing` | 1 | The change has no worktree on this machine |
| `review-missing` | 1 | The change has no complete review report |
| `not-a-repository` | 1 | The path is not in a Git repository |
| `not-found` | 2 | The requested item does not exist |
| `volume-not-found` | 2 | No volume with this name is registered; passed through from the Logbook |
| `entry-not-found` | 2 | No entry has this repository ID |
| `unknown-repository` | 2 | Charts lists no repository with this ID |
| `change-not-found` | 2 | No change has this change ID |
| `unrecorded-change-not-found` | 2 | The unrecorded change does not exist |
| `refused` | 3 | A rule refuses the command |
| `not-approved` | 3 | A required document is not approved |
| `prerequisites-open` | 3 | One or more prerequisites are not done |
| `branch-mismatch` | 3 | The recorded branch does not match |
| `worktree-exists` | 3 | A worktree already exists for the branch |
| `ticket-mismatch` | 3 | The ticket does not match the repository |
| `claim-held` | 3 | Another machine holds the change claim |
| `claim-raced` | 3 | The remote changed during the claim |
| `push-rejected` | 3 | The remote rejected the claim push |
| `invalid-document` | 3 | A document fails validation; passed through from the Logbook |
| `approval-order` | 3 | A document must be approved first; passed through from the Logbook |
| `deck-missing` | 3 | No deck is set up, or its folder is missing |
| `deck-conflict` | 3 | The deck has an entry that `bridge deck init` does not replace |
| `external` | 4 | An external command or resource failed |
| `logbook-unavailable` | 4 | The Logbook command is not available |
| `module-version-unsupported` | 4 | A required module version is not supported |
| `repository-unavailable` | 4 | The target repository is not available |
| `not-in-herdr` | 4 | The command is not running inside Herdr TUI or herdr-core |
| `unsupported-runtime` | 4 | The Node.js runtime is not supported |
| `remote-unreachable` | 4 | The change volume remote cannot be reached |
| `unauthenticated` | 4 | A tool's login is missing or was rejected |

The Bridge adds and updates repository entries in Charts only through `bridge-charts`, which uses `charts add --catalog <name>` and `charts set --catalog <name>` and never touches a repository key, which the Logbook records. A new entry the change owner asks for starts in [`bridge-charts-onboard`](../.agents/skills/bridge-charts-onboard/SKILL.md): it proposes field values from sibling entries and the repository, may clone the repository to a confirmed local path, which stays as the entry's local path, confirms all values in one round, and hands repositories to `bridge-charts` and systems and externals to Charts' own `charts` skill. [`bridge-specify`](../.agents/skills/bridge-specify/SKILL.md) acts on the `needs_owner` items of `bridge prepare` for a missing repository, a missing key record, or a missing local path, as its [`rare-paths.md`](../.agents/skills/bridge-specify/rare-paths.md) says.

## Unrecorded changes

An unrecorded change is a change that is not recorded in the Logbook. The skills take this path only when the change owner asks for an unrecorded change, or confirms one when the Logbook is missing. They never decide it from the form of a change ID. The change owner can ask for one even when the Logbook is available.

```mermaid
flowchart TD
    Ask([Change owner asks for a change]) --> Requested{Change owner asked for an<br/>unrecorded change?}
    Requested -->|yes| Unrecorded[Unrecorded change<br/>temporary folder]
    Requested -->|no| Found{Logbook found?}
    Found -->|yes| Recorded[Recorded change<br/>Logbook]
    Found -->|no| Confirm{Change owner confirms an<br/>unrecorded change?}
    Confirm -->|yes| Unrecorded
    Confirm -->|no| Stop([Stop])
```

- **ID**: `<repository-id>/<slug>`. The repository ID is found as for a recorded change. The slug is lowercase kebab-case and is not four digits only.
- **Folder**: `spec.md`, `plan.md`, and `tasks.md` in `<temporary folder>/nautilus-bridge/<repository-id>/<slug>/`. The temporary folder is `$TMPDIR`, or `/tmp` when `$TMPDIR` is unset.
- **Format**: without the Logbook, the skills name each document's sections. They are the same sections that `logbook new` creates.
- **Limits**: the documents last only until the computer restarts; macOS also removes files in `$TMPDIR` that are not used for about three days. An unrecorded change cannot be resumed after a restart and cannot be moved into the Logbook later.

## Approval

Only the change owner approves, as [session rule I](../RULES.md#i-only-the-change-owner-approves) sets out.

For a recorded change, the skills use `logbook approve` after the change owner approves. The Logbook commits the approval with the fixed message from session rule I. For example: `📝 docs(logbook): approve NBR-0012 spec and plan`. Small fixes and changes after approval follow the rules in the Logbook's `docs/structure.md`.

`bridge-tasks` runs `logbook check --json`, and `bridge-specify` gets the same check from `bridge prepare`; both show its warnings.

For an unrecorded change, approval sets `status: approved` and `approved: YYYY-MM-DD` in the document's frontmatter. Nothing is committed.

## Prepare

`bridge prepare <repository> [--unrecorded] [--repo-path <path>] [--json]` (chart table, `src/stations/chart-table/prepare.ts`) resolves the repository facts that `bridge-specify` needs before it clarifies a change. It only reads Charts, the Logbook, and the target repository, and writes nothing. With `--unrecorded`, it skips the repository-key and Logbook checks. Its JSON output has these fields:

| Field | Holds |
| --- | --- |
| `repository` | The resolved repository ID, name, key from its Logbook key record, local path, and ticket key, or `null` |
| `candidates` | Repository IDs and names to choose from |
| `volume` | The selected Logbook volume, or `null`; left out for an unrecorded change |
| `instructions` | Paths to the target repository's instruction files, with `null` for an absent file |
| `logbook_check` | Logbook warnings; left out for an unrecorded change or without the Logbook |
| `needs_owner` | Decisions for the change owner, each with a `code`, a `message`, and `details` |

The `needs_owner` codes:

| Code | Meaning |
| --- | --- |
| `choose-repository` | Several repositories match; the change owner chooses one by repository ID. |
| `not-in-charts` | Charts lists no matching repository. |
| `charts-unavailable` | Charts is missing, too old, or failed. |
| `local-path-unusable` | Neither the Charts local path nor `--repo-path` is a usable Git checkout. |
| `key-missing` | The Logbook has no key record for the repository of a recorded change. `prepare` reads the key only from `logbook key list --repo <id> --json`, never from Charts. |
| `choose-volume` | The repository's changes, or the registered volumes, are in several Logbook volumes; the change owner chooses one. |
| `no-volume` | No Logbook volume is registered. |
| `logbook-unavailable` | The Logbook is missing, so recorded-change checks cannot run. |

[`bridge-specify`](../.agents/skills/bridge-specify/SKILL.md) acts on each code as its [`rare-paths.md`](../.agents/skills/bridge-specify/rare-paths.md#needs-owner) says.

The Logbook enforces a key's form and uniqueness, so `prepare` does not check either.

## Specify and plan

The `bridge-specify` skill:

It keeps the main session's context small, and the approved documents are the implementation agent's complete handoff. Its `SKILL.md` holds the common steps; `rare-paths.md`, `library-offer.md`, and `after-approval.md` in its folder hold the rest and are read only when needed.

1. Runs `bridge prepare` for the target repository's ID, key, local path, ticket key, volume, instruction files, and Logbook warnings. It asks the change owner about all `needs_owner` items in one batch, acts on each code as `rare-paths.md` says, and runs `prepare` again after a `bridge-charts` or `bridge-charts-onboard` handoff. For a readiness request only, from `bridge specify --readiness` or the change owner's words, it then runs `lookout suggest` when the Lookout is available at `^0.1`, shows one Lookout alert, and uses the missing checks and facts while clarifying and drafting.
2. Reads only the instruction files that `prepare` reports, such as `AGENTS.md` and `CONSTITUTION.md`, and the files needed to understand the change. It checks the specification and plan against the target repository's constitution and stops on a conflict until the change owner resolves it.
3. Looks up related knowledge on all shelves when the Library is available. It runs `library --version --json` and uses the Library only when its version is within `^0.1`, then reads the shelves with `library shelf list --json`. It searches with `library find` by a topic, a filter such as `--repo` or `--type`, or both, never without them, and reads only the sections it needs with `library show <shelf>/<id> --section`. It keeps only entry IDs and the needed excerpts, and shows the change owner one info alert about what it searched and read, or that the Library or its shelves are missing, with the reason the Library is not available.
4. Clarifies the change with the change owner with the `grilling` and `domain-modeling` skills, loaded by path, until scope, requirements, acceptance criteria, and non-goals are clear. It writes no repository files while specifying: glossary term changes become acceptance criteria, ADRs become tasks, and decisions become `D<n>` entries in the plan's `Decisions` section. It asks once whether the change has a ticket; see [Ticket scope](delegate.md#ticket-scope).
5. Once scope is settled, starts a background subagent that explores the code when the harness offers subagents, and explores inline otherwise. The subagent returns an evidence digest of at most about 300 words with `file:line` references, grouped as Affected, Patterns to follow, Tests to extend, and Unknowns. Docs-only changes skip it. Every plan approach item cites a path from the digest.
6. For a recorded change, creates the draft with `logbook new` in the volume from `prepare`, reads its templates with `logbook show --document`, and drafts the specification and plan with `logbook write`. It passes an optional ticket to `new` when the change owner names one.
7. After writing the documents, shows the change ID, every open question that needs the change owner's answer (or `None`), and asks for approval. It does not print the document bodies. After a rewrite for feedback, it shows only a short list of what changed, then asks for approval again. On approval, it records the approval with `logbook approve <change-id> spec plan`.
8. After approval, offers lasting knowledge found while clarifying the change, as `library-offer.md` says. It asks one question: with two or more usable shelves, the choices are `yes on <shelf>` for each and `no`; with one, it asks yes or no. If the change owner says yes, it drafts every candidate that passes its filters on the chosen shelf with `library add … --shelf <shelf>`. It does not ask which candidates to keep. It shows an info alert with successful drafts, and never approves them; they wait in the Library's review queue. It skips the offer when the change owner says no, or when the Library or its shelves are missing.
9. After the Library offer is done or skipped, starts a fresh-context subagent that follows `bridge-tasks` for the same change, when the harness offers subagents. It returns whether the write succeeded, the task count, and the acceptance-criterion coverage result (all covered or the uncovered IDs), not the task-list body. After a resume with feedback, it also returns a short list of what changed. The main session shows the change ID, every open question that needs the change owner's answer (or `None`), and asks for approval without printing the body; edits resume the same subagent. Approval and queuing stay in the main session. Without subagents, the main session follows `bridge-tasks` inline. For an unrecorded change, the skill follows the steps in its `rare-paths.md`.

For an unrecorded change, it first decides the path as described in [Unrecorded changes](#unrecorded-changes). It writes `spec.md` and `plan.md` with `status: draft` frontmatter to the change's temporary folder. If the folder already exists, it shows the documents' statuses and asks the change owner; it never overwrites them. On approval, it sets the frontmatter and does not commit. Step 8 then runs as for a recorded change.

### Specify sessions

`bridge specify <repository-id> --readiness` (helm, `src/stations/helm/specify.ts`) opens a specify session, an agent session for the change owner to clarify and draft one change, for a readiness request, so the change owner or the Lookout view need not start an agent by hand. It needs Charts to list the repository with a usable local path, and runs the harness check for `--harness-type`, Claude by default, before anything opens. On herdr-core it starts one hc terminal labelled `nautilus.role=specify` in the repository space, with no change label; on Herdr TUI it opens one tab in the repository workspace and answers the harness picker. The session's working directory is [the deck](#the-deck), so the harness loads the Bridge's skills; without a deck, or when its folder is gone, the command stops with `deck-missing`. With `trustRepository` on, it records Claude's trust for the deck before Claude starts. It never creates a worktree. The session gets the one-line request from `templates/specify-readiness.txt`, and `bridge-specify` then runs `lookout suggest` as its "Look up readiness" step. Only readiness requests are supported, so `--readiness` is required.

## The deck

The deck is the folder where Nautilus agent sessions start. It holds only what a session needs: the guide, the session rules, the prompt templates, and the workflow skills. `bridge deck init [path] [--force] [--json]` (`src/shared/deck.ts`) sets it up at `path`, or at `~/nautilus`, saves its path as `deck` in the Bridge settings, and records Claude's trust for it.

| In the deck | Is |
| --- | --- |
| `AGENTS.md`, `.claude/settings.json` | Files from `templates/deck-*`. The settings allow `bridge`, `logbook`, `charts`, `library`, and `lookout`. |
| `CLAUDE.md` | A link to `AGENTS.md`. |
| `RULES.md` | A copy of the Bridge's session rules: a Bridge block between two marker lines, and below it `## Your rules` for the rules you add. The Bridge block includes the deck's rule on domain documents: glossary entries and ADRs go into the target repository, never into the deck. |
| `guide`, `templates` | Links to the same folders of the Bridge root. |
| `.agents/skills/`, `.claude/skills/` | Real folders with links to the `bridge-*` skills, `grilling`, `domain-modeling`, and the change owner's shortcuts `grill-me` and `grill-with-docs`. `.agents/skills/engineering/` is a real folder that holds the links to the last four, because `bridge-specify` names `grilling` and `domain-modeling` at that path. The `.claude/skills/` links point at the same skill folders. |

The deck has no link to the Bridge's `docs`, `src`, or `CONSTITUTION.md`, and none to its development skills.

The Bridge root is `NAUTILUS_BRIDGE_ROOT` when it names an existing absolute folder, otherwise the folder of the running command, found through symlinks; the output names it as `bridge_root`.

Running `init` again is safe. It adds missing links, repairs links that point elsewhere, and keeps `AGENTS.md`, `CLAUDE.md`, and `.claude/settings.json` that differ from the templates unless `--force` is set. It replaces only the Bridge block of `RULES.md` and keeps everything else, so your own rules stay. A `RULES.md` without the two marker lines stops the run with `deck-conflict`, unless `--force` is set, which writes the whole file anew. It removes links in the deck's root, and skill links, that point into a Bridge folder but are no longer part of the deck, such as `docs`, `src`, `CONSTITUTION.md`, and development skills; this migrates a deck that an earlier version set up. It never removes a real file or folder, or a link that does not point into a Bridge folder, so your own entries and other modules' skill links stay, with a warning when one takes the name of a Bridge skill. A real file or folder where a link belongs, or a linked `.agents` or `.claude` folder, stops the run with `deck-conflict` before anything changes.

## Tasks

The `bridge-tasks` skill can start alone, inline, or `bridge-specify` can start it after the change owner approves the specification and plan, in a subagent that drafts and writes the task list. The subagent returns whether the write succeeded, the task count, and the acceptance-criterion coverage result (all covered or the uncovered IDs), not the task-list body; after a resume with feedback, it also returns a short list of what changed. Every task has the lines `Covers:`, `Plan:`, which may name `D<n>` decisions, `Files:`, with paths or globs from the plan's affected files or `None`, and `Check:`, in that order. For a recorded change, it runs `logbook check` before drafting. `logbook write` checks the task list and refuses a body that adds errors. After a successful write, the skill shows the change ID, every open question that needs the change owner's answer (or `None`), and asks for approval without printing the task-list body. After a rewrite for feedback, it shows only a short list of what changed, then asks for approval again. `logbook approve` checks and records that approval. The skill runs no extra checks and does not read the task list back after `write` or `approve`.

For an unrecorded change, `bridge-tasks` follows the named sections in its `rare-paths.md`. It stops when the temporary folder is missing or when `spec.md` and `plan.md` are not both `approved`. It writes `tasks.md` there and, on approval, sets its frontmatter without a commit.

After the task list is approved, `bridge-tasks` proposes queuing in one line: `Queue <change-id> on <branch> with <harness-type>, model <model>, review <yes|no>? (yes / change / no)`. `yes` queues the change; `change` lets the change owner edit the branch, harness type, model, or review request and asks again; `no` or no answer queues nothing. The change owner can ask for `bridge-delegate` directly as a fallback. Unrecorded changes are never offered the queue.
