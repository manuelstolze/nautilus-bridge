---
name: bridge-specify
description: Use when the change owner wants to define and plan a change to a repository, in the Nautilus Logbook or as an unrecorded change.
model: sonnet
---

# Specify and plan a change

Draft an approved specification and plan with the change owner. Do not start implementation.

## Choose the path

1. Find `nautilus-logbook` with `NAUTILUS_LOGBOOK`, else `$NAUTILUS_HOME/nautilus-logbook`. When `NAUTILUS_HOME` is unset, use the default module home from `discoverModules` in `src/shared/modules.ts`.
2. Take the unrecorded path when the change owner asks for an unrecorded change, even when the Logbook is available.
3. When the Logbook is missing, tell the change owner where you looked and ask them to confirm an unrecorded change. Stop if they do not confirm.
4. Otherwise, take the recorded path. Never decide the path from the form of a change ID.

An unrecorded change is not recorded in the Logbook. It is identified as `<repository-id>/<slug>`, and its documents live in `${TMPDIR:-/tmp}/nautilus-bridge/<repository-id>/<slug>/`. They last only until the computer restarts and cannot be moved into the Logbook later.

## Find the repository

1. If Charts is available at `NAUTILUS_CHARTS`, else `$NAUTILUS_HOME/nautilus-charts`, search by the repository name or path, then read the matching entry:

   ```sh
   npm --prefix "$CHARTS" run -s charts -- find <text> --json
   npm --prefix "$CHARTS" run -s charts -- show <repository-id> --json
   ```

   Keep `resolved_ticket_key` from the Charts result for ticket checks. Use the ID in the Charts entry. Use `local_path` only when `local_path_status` is `ok`. Ask the change owner to choose when the result is unclear. If the path is missing or unusable, name the path and offer to set it through `bridge-charts`. Ask for the absolute local path for this change. On agreement, hand the path to `bridge-charts` without asking for another general confirmation. Continue with `local_path` only after `charts show <repository-id> --json` reports `local_path_status` `ok`. If the change owner declines or the update fails, use the given absolute path for this session only. The Logbook does not store it. When the change owner later asks to delegate, ask them to provide the path again with `--repo-path`.
2. For an unrecorded change, no repository key is needed. Skip key collection and key checks, even when the Charts entry has no key. For a recorded change, if Charts lists the repository with a `key`, use it. If the entry has no `key`, tell the change owner the key is missing and offer to add the key they provide through `bridge-charts`. On agreement, hand over the repository ID and key without asking for another general confirmation. Continue only after `charts show <repository-id> --json` lists that key. If the change owner declines or the handoff fails, stop specifying as today. Do not use a key the change owner gives you unless Charts lists it. The repository key must follow ADR 0003 and must not belong to another repository in Charts or the Logbook. Check the repository key with:

   ```sh
   npm --prefix "$CHARTS" run -s charts -- find <key> --json
   npm --prefix "$LOGBOOK" run -s logbook -- list --json
   ```

   Inspect the key fields in the results. Do not treat any text match as a key match.
3. If Charts does not list the repository, or Charts is not available, read "Repository not in Charts" in `rare-paths.md` in this skill's folder and follow it instead of this step.
4. For recorded changes, check for key drift in the `logbook list --json` result from the repository-key check; do not run it again. If it shows changes for this repository under a different key, show both keys, create nothing, and ask the change owner to resolve the mismatch. Skip this step for unrecorded changes.
5. For recorded changes, choose the Logbook volume that will hold the change. Skip this step for unrecorded changes. Every change of one repository lives in one volume:
   - When the `logbook list --json` result from the repository-key check shows changes of this repository, use their `volume` and ask nothing.
   - Otherwise list the registered volumes. The result is an array with one `{ "name": … }` object per volume:

     ```sh
     npm --prefix "$LOGBOOK" run -s logbook -- volumes --json
     ```

     With one volume, use it and ask nothing. With several, show their names and ask the change owner to choose one. With none, show the Logbook's setup hint, `logbook init <name>`, create nothing, and stop specifying.
6. Read the target repository's instructions, its `CONSTITUTION.md` when it has one, and only the files needed to understand the request.
7. Look up related knowledge in the Library:
   1. Find `nautilus-library` with `NAUTILUS_LIBRARY`, else `$NAUTILUS_HOME/nautilus-library`. When `NAUTILUS_HOME` is unset, use the default module home from `discoverModules` in `src/shared/modules.ts`. Reach it only through `npm --prefix "$LIBRARY" run -s library -- …` and never read or write a shelf path.
   2. Run `npm --prefix "$LIBRARY" run -s library -- shelves --json`. A shelf is usable when its `status` is `ok`. When `shelves` is empty or no shelf is usable, the Library has no shelves.

      When the Library folder is missing, its commands fail, or it has no shelves, show the matching alert from sub-step 5, skip sub-steps 3 and 4 and "Offer knowledge to the Library" below, and continue specifying.
   3. Search all shelves. `find` matches its text as one phrase against an entry's ID, title, and summary, and every filter must match too. So use short keywords, one per search, and run a separate search with `--repo <repository-id>` alone for entries about the target repository. Add `--type <type>` only to narrow a long result. Always give text, a filter, or both. Never run `find` without them, because that returns every entry:

      ```sh
      npm --prefix "$LIBRARY" run -s library -- find <keyword> --json
      npm --prefix "$LIBRARY" run -s library -- find --repo <repository-id> --json
      ```

   4. From the results, read only the sections you need, with `shelf` and `id` from the search result. Never read a whole entry unless the change owner asks. An entry with `status: draft` is not reviewed yet; when you rely on one, tell the change owner it is a draft:

      ```sh
      npm --prefix "$LIBRARY" run -s library -- show <shelf>/<id> --section <section-name> --json
      ```

   5. Show the change owner one info alert about the lookup:
      - With matches: `> ℹ️ **Library lookup:** searched all shelves for <topic and filters>; <n> matches; read <shelf/id (section)>, …`
      - Without matches: `> ℹ️ **Library lookup:** no entries match <topic and filters>.`
      - When the Library folder is missing or its commands fail: `> ℹ️ **Library not available.** Looked at <paths>; continuing without knowledge lookup.`
      - When it has no shelves: `> ℹ️ **Library has no shelves.** Continuing without knowledge lookup.`

## Clarify the change

1. Load and follow `.agents/skills/engineering/grilling/SKILL.md`. Ask the change owner about any decision that affects scope, acceptance, or risk.
2. Continue until the problem, outcome, scope, requirements, acceptance criteria, constraints, and non-goals are clear. Keep open questions that do not block approval in the documents.
3. Check the change against the target repository's constitution. When it conflicts, show the conflicting rule, stop drafting, and ask the change owner to resolve the conflict. Do not change that constitution as a side effect of this change.
4. Confirm the repository ID and a short lowercase kebab-case change slug. For an unrecorded change, the slug must not be four digits only.
5. For a recorded change, ask once whether it has a ticket. Use the `resolved_ticket_key` kept from Charts when it is a non-empty string. When it is missing or null, no ticket key applies and the ticket stays optional. When a ticket key applies, accept only `<ticket key>-<number>` and use `<ticket key>-0` when the change owner names no ticket. If a named ticket does not match, show `ticket <ticket> does not match ticket key <key>; expected <key>-<number>` and stop before creating the Logbook record. For how a ticket sets branch and commit scope, see [Ticket scope](../../../docs/delegate.md#ticket-scope). Do not contact a ticket tracker.

## Draft the documents

For a recorded change:

1. Run `logbook check --json` through the Logbook npm script and show its warnings. Let the change owner handle any data-store setup. If a Logbook command fails, show its error and stop.
2. Create the change with the confirmed key, repository ID, slug, title, and the volume from step 5 of "Find the repository". Add `--ticket <ID>` for a named ticket, or `--ticket <ticket key>-0` when a key applies and no ticket was named. Without a key and a named ticket, omit `--ticket`. Do not contact a ticket tracker:

   ```sh
   npm --prefix "$LOGBOOK" run -s logbook -- new <key> --repo <repository-id> --slug <slug> --title <title> [--ticket <ID>] --volume <volume> --json
   ```

   Read the new change ID from the command's `id` result. Do not use a path from its output. Report the new change ID with its volume, for example `NBR-0036 in volume work`.
3. Read the new specification and plan with `logbook show <id> --document <spec|plan> --json`. Use the template sections and order that these documents contain.
4. Draft both documents together. Give each requirement an `**R<n>** —` ID. Give each acceptance criterion an `**AC<n>** —` ID and list the requirement IDs it shows in parentheses. Keep IDs after approval; when an item is removed, leave a gap rather than renumbering later IDs. The specification states what and why. The plan states how, affected areas, checks, risks, and assumptions. Write each document body through the matching `logbook write` command. Send the complete body, starting with its title heading, on standard input. Do not send frontmatter or edit a file:

   ```sh
   npm --prefix "$LOGBOOK" run -s logbook -- write <id> spec --json
   npm --prefix "$LOGBOOK" run -s logbook -- write <id> plan --json
   ```
5. Keep both documents at `status: draft`. The Logbook creates and manages their frontmatter.
6. `write` runs the Logbook check itself and refuses a body that adds errors; fix the body and write it again. Do not run `logbook check` or read the documents back. Show the change owner the bodies you wrote and ask for approval. Do not approve them yourself.

For an unrecorded change, read "Unrecorded change" in `rare-paths.md` and follow it instead of the recorded steps above and in "Record approval" and "Changes after approval" below.

## Record approval

Only after the change owner clearly approves both documents in this session:

1. Record the approval through the Logbook command:

   ```sh
   npm --prefix "$LOGBOOK" run -s logbook -- approve <change-id> spec plan --json
   ```
2. `approve` runs the check, commits, and syncs the approval. Report the statuses and any sync warnings from its result. Do not run `logbook check` or read the documents back.

## Offer knowledge to the Library

Run this only after the change owner has approved the specification and plan and `logbook approve` succeeds for a recorded change, or after the frontmatter approval for an unrecorded change. Skip the offer when step 7 of "Find the repository" found no Library or no shelves, then continue with "Continue with tasks" below.

1. Ask the change owner once, in one line, whether to draft Library entries from this change. When they decline, write nothing and show no alert; continue with "Continue with tasks" below.
2. List every candidate item of lasting knowledge found while clarifying the change, such as facts about the target repository or answers from the change owner. Give each a proposed type and lowercase kebab-case ID.
3. Leave out items that live only in the change documents and items that a Library entry already covers. Check the second against the results of step 7 of "Find the repository" first, and search again with `npm --prefix "$LIBRARY" run -s library -- find <keyword> --json` only for topics it did not cover, never without text or a filter.
4. Draft every remaining candidate on the shelf whose `default` field is `true` in the result of `npm --prefix "$LIBRARY" run -s library -- shelves --json`. Do not ask which candidates to keep or which shelf to use. Choose each entry's type and sections. Give it frontmatter with a one-line `summary`, and `repositories: <repository-id>` with the ID from steps 1 to 3 of "Find the repository" when it is about the target repository. Pass the whole entry on stdin. Do not write a temporary file into the target repository:

   ```sh
   npm --prefix "$LIBRARY" run -s library -- add <type> <id> --shelf <default-shelf> --json <<'EOF'
   <whole entry>
   EOF
   ```

   When `library add` refuses the entry because a section is missing or unknown for its type, fix the sections as its error names them and run it once more. When it still exits non-zero, show its error to the change owner, skip that item, and continue with the rest. When the error says the entry was written but not committed, tell the change owner that the draft is on the shelf without a commit and leave the fix to them.
5. Show the change owner the drafts that succeeded, and no alert when none did:

   `> ℹ️ **Drafted for the Library:** <shelf/id>, … — waiting in the Library's review queue.`

Never approve an entry. Only the owner approves it, in the Library's review.

## Continue with tasks

After the Library offer is done or skipped, load and follow `.agents/skills/bridge-tasks/SKILL.md` for the same recorded change ID or unrecorded change. Skip its "Choose the path" section because the path is already known. Do not ask the change owner to start another skill. The task list needs its own approval from the change owner in this session. For an unrecorded change, follow the unrecorded steps named in `bridge-tasks/SKILL.md`.

## Changes after approval

For a recorded change, use `logbook write <change-id> <spec|plan> --fix "<what>"` for a small fix. It keeps every status and approval date. For a change that affects meaning, stop and ask the change owner. After the change owner agrees, write the new body with `logbook write` without `--fix`. The Logbook resets the specification, plan, and any task list to `draft`. Read the documents with `logbook show --document`, show them to the change owner, and ask for approval again. Then run `logbook approve <change-id> spec plan`. After the change owner approves the new documents, load and follow `.agents/skills/bridge-tasks/SKILL.md` for the same change; skip "Choose the path" because the path is already known. For an unrecorded change, read "Changes after approval" in `rare-paths.md` in this skill's folder instead.
