---
name: bridge-specify
description: Use when the change owner wants to define and plan a change to a repository, in the Nautilus Logbook or as an unrecorded change.
model: sonnet
---

# Specify and plan a change

Draft an approved specification and plan with the change owner. Do not start implementation.

## Choose the path

1. Find the `logbook` command on `PATH`. When `NAUTILUS_LOGBOOK` names a checkout, use `node "$NAUTILUS_LOGBOOK/bin/logbook.js"` instead. A missing command means the Logbook is unavailable.
2. Take the unrecorded path when the change owner asks for an unrecorded change, even when the Logbook is available.
3. When the Logbook is missing, tell the change owner where you looked and ask them to confirm an unrecorded change. Stop if they do not confirm.
4. Otherwise, take the recorded path. Never decide the path from the form of a change ID.

An unrecorded change is not recorded in the Logbook. It is identified as `<repository-id>/<slug>`, and its documents live in `${TMPDIR:-/tmp}/nautilus-bridge/<repository-id>/<slug>/`. They last only until the computer restarts and cannot be moved into the Logbook later.

## Prepare

1. Run `bridge prepare` with the repository name, ID, or absolute path the change owner gave. Add `--unrecorded` on the unrecorded path and `--repo-path <path>` when the change owner gave a local path:

   ```sh
   bridge prepare <repository> [--unrecorded] [--repo-path <path>] --json
   ```

   If it fails, show `error.message` and stop.
2. When `needs_owner` is not empty, ask the change owner about all its items in one batch. Then act on each item by its `code` as "Needs owner" in `rare-paths.md` in this skill's folder says. After a `bridge-charts` handoff or a changed answer, run `prepare` again.
3. Keep `repository` (`id`, `key`, `local_path`, `resolved_ticket_key`), `volume`, and `logbook_check.warnings` from the result, and show the warnings. Read only the instruction files that `instructions` names, and only the files needed to understand the request.

## Look up knowledge

Find `library` on `PATH`; use only `library …` commands, never a shelf path. Run `library shelves --json`; a shelf is usable when its `status` is `ok`. Search all shelves with short keywords, one per search, and once with `--repo <repository-id>` alone. Add `--type <type>` only to narrow a long result. Never run `find` without text or a filter. Read only the sections you need, never a whole entry unless asked, and say so when you rely on a `status: draft` entry:

```sh
library find <keyword> --json
library find --repo <repository-id> --json
library show <shelf>/<id> --section <section-name> --json
```

Keep only entry IDs and the needed section excerpts in the conversation. Show one alert:

- `> ℹ️ **Library lookup:** searched all shelves for <topic and filters>; <n> matches; read <shelf/id (section)>, …`
- `> ℹ️ **Library lookup:** no entries match <topic and filters>.`
- Missing or failing command: `> ℹ️ **Library not available.** Its command is missing or failed; continuing without knowledge lookup.`
- No usable shelf: `> ℹ️ **Library has no shelves.** Continuing without knowledge lookup.` In these two cases, skip the searches and the Library offer.

## Clarify the change

1. Load and follow `.agents/skills/engineering/grilling/SKILL.md` and `.agents/skills/engineering/domain-modeling/SKILL.md`, with this override: write no repository files while specifying. A glossary term change becomes an acceptance criterion, an ADR becomes a task, and a decision becomes a `D<n>` entry with `Why:` and `Rejected:` in the plan's `Decisions` section.
2. Ask about every decision that affects scope, acceptance, or risk, until the problem, outcome, scope, requirements, acceptance criteria, constraints, and non-goals are clear. Keep open questions that do not block approval in the documents.
3. Check the change against the target repository's constitution. On a conflict, show the rule, stop drafting, and ask the change owner. Never change that constitution as a side effect.
4. Confirm the repository ID and a lowercase kebab-case slug, not four digits only.
5. For a recorded change, ask once for a ticket. When `resolved_ticket_key` from `prepare` is a non-empty string, accept only `<key>-<number>` and use `<key>-0` when none is named; on a mismatch, show `ticket <ticket> does not match ticket key <key>; expected <key>-<number>` and stop before `logbook new`. Otherwise the ticket is optional. See [Ticket scope](../../../docs/delegate.md#ticket-scope). Never contact a ticket tracker.

## Explore the code

Once scope is settled while clarifying, start a background subagent that explores the target repository read-only when the harness offers subagents, and keep clarifying. Otherwise explore inline. Skip exploration for a docs-only change. The result is an evidence digest of at most about 300 words, grouped as Affected, Patterns to follow, Tests to extend, and Unknowns, with `file:line` references and no file contents.

## Draft the documents

For an unrecorded change, follow "Unrecorded change" in `rare-paths.md` instead of this section and "Record approval".

1. `prepare` already ran the Logbook check. If a Logbook command fails, show its error and stop. Create the change with the `volume` from `prepare`; add `--ticket` with the named ticket, or `<key>-0` when a key applies and none was named:

   ```sh
   logbook new <key> --repo <repository-id> --slug <slug> --title <title> [--ticket <ID>] --volume <volume> --json
   ```

   Report its `id` with the volume, such as `NBR-0036 in volume work`. Use no path from its output.
2. Read the template sections with `logbook show <id> --document <spec|plan> --json` and keep their order.
3. Draft both together. Number requirements `**R<n>** —`, acceptance criteria `**AC<n>** —` with their requirement IDs in parentheses, and decisions `**D<n>** —`. Keep IDs after approval; leave gaps instead of renumbering. The specification states what and why; the plan states how, decisions, affected areas, checks, risks, and assumptions. Every plan approach item cites a path from the digest.
4. Write each complete body, from its title heading, on standard input, without frontmatter and without editing a file. `write` refuses a body that adds errors; fix it and write again. Do not run `logbook check` or read the documents back:

   ```sh
   logbook write <id> spec --json
   logbook write <id> plan --json
   ```

5. Show the bodies and ask for approval. Do not approve them yourself.

## Record approval

Only after the change owner clearly approves both documents in this session:

1. Record the approval through the Logbook command:

   ```sh
   logbook approve <change-id> spec plan --json
   ```
2. `approve` runs the check, commits, and syncs the approval. Report the statuses and any sync warnings from its result. Do not run `logbook check` or read the documents back.

## Offer knowledge to the Library

Run this only after the change owner has approved the specification and plan and `logbook approve` succeeds for a recorded change, or after the frontmatter approval for an unrecorded change. Skip the offer when "Look up knowledge" found no Library or no shelves, then continue with "Continue with tasks" below.

1. Ask the change owner once, in one line, whether to draft Library entries from this change. When they decline, write nothing and show no alert; continue with "Continue with tasks" below.
2. List every candidate item of lasting knowledge found while clarifying the change, such as facts about the target repository or answers from the change owner. Give each a proposed type and lowercase kebab-case ID.
3. Leave out items that live only in the change documents and items that a Library entry already covers. Check the second against the results of "Look up knowledge" first, and search again with `library find <keyword> --json` only for topics it did not cover, never without text or a filter.
4. Draft every remaining candidate on the shelf whose `default` field is `true` in the result of `library shelves --json`. Do not ask which candidates to keep or which shelf to use. Choose each entry's type and sections. Give it frontmatter with a one-line `summary`, and `repositories: <repository-id>` with the repository ID from "Prepare" when it is about the target repository. Pass the whole entry on stdin. Do not write a temporary file into the target repository:

   ```sh
   library add <type> <id> --shelf <default-shelf> --json <<'EOF'
   <whole entry>
   EOF
   ```

   When `library add` refuses the entry because a section is missing or unknown for its type, fix the sections as its error names them and run it once more. When it still exits non-zero, show its error to the change owner, skip that item, and continue with the rest. When the error says the entry was written but not committed, tell the change owner that the draft is on the shelf without a commit and leave the fix to them.
5. Show the change owner the drafts that succeeded, and no alert when none did:

   `> ℹ️ **Drafted for the Library:** <shelf/id>, … — waiting in the Library's review queue.`

Never approve an entry. Only the owner approves it, in the Library's review.

## Continue with tasks

After the Library offer is done or skipped, draft the task list for the same change. Do not ask the change owner to start another skill.

1. When the harness offers subagents, start one with fresh context. Give it the change ID or unrecorded change and its path, and tell it to load `.agents/skills/bridge-tasks/SKILL.md`, skip "Choose the path", draft and write the task list, and return its body. It never approves or queues.
2. Show the returned body and ask for approval. For edits, resume the same subagent with the change owner's feedback.
3. Approval and queuing stay in this session: follow "Record approval" and "Queue the change" in `bridge-tasks/SKILL.md`.

Without subagents, load and follow `bridge-tasks/SKILL.md` inline and skip its "Choose the path".

## Changes after approval

For a recorded change, use `logbook write <change-id> <spec|plan> --fix "<what>"` for a small fix. It keeps every status and approval date. For a change that affects meaning, stop and ask the change owner. After the change owner agrees, write the new body with `logbook write` without `--fix`. The Logbook resets the specification, plan, and any task list to `draft`. Read the documents with `logbook show --document`, show them to the change owner, and ask for approval again. Then run `logbook approve <change-id> spec plan`. After the change owner approves the new documents, load and follow `.agents/skills/bridge-tasks/SKILL.md` for the same change; skip "Choose the path" because the path is already known. For an unrecorded change, read "Changes after approval" in `rare-paths.md` in this skill's folder instead.
