---
name: bridge-specify
description: Use when the owner wants to define and plan a change to a repository, in the Nautilus Logbook or as an unrecorded change.
---

# Specify and plan a change

Draft an approved specification and plan with the owner. Do not start implementation.

## Choose the path

1. Find `nautilus-logbook` with `NAUTILUS_LOGBOOK`, else `$NAUTILUS_HOME/nautilus-logbook`. When `NAUTILUS_HOME` is unset, use the default module home from `discoverModules` in `src/shared/modules.ts`.
2. Take the unrecorded path when the owner asks for an unrecorded change, even when the Logbook is available.
3. When the Logbook is missing, tell the owner where you looked and ask them to confirm an unrecorded change. Stop if they do not confirm.
4. Otherwise, take the recorded path. Never decide the path from the form of a change ID.

An unrecorded change is not recorded in the Logbook. It is identified as `<repository-id>/<slug>`, and its documents live in `${TMPDIR:-/tmp}/nautilus-bridge/<repository-id>/<slug>/`. They last only until the computer restarts and cannot be moved into the Logbook later.

## Find the repository

1. If Charts is available at `NAUTILUS_CHARTS`, else `$NAUTILUS_HOME/nautilus-charts`, search by the repository name or path, then read the matching entry:

   ```sh
   npm --prefix "$CHARTS" run -s charts -- find <text> --json
   npm --prefix "$CHARTS" run -s charts -- show <repository-id> --json
   ```

   Use the ID in the Charts entry. Use `local_path` only when `local_path_status` is `ok`. Ask the owner to choose when the result is unclear. If the path is missing or unusable, name the missing path and ask the owner to add it with the Charts module's own `charts` skill in the Charts repository. Also ask for the absolute local path to use for this change. Do not change the Charts entry, read Charts files, or call `bridge-charts`. Continue with the owner-given path for this specifying session. The Logbook does not store it. When the owner later asks to delegate, ask them to provide the path again with `--repo-path`.
2. For an unrecorded change, no repository key is needed. Skip key collection and key checks, even when the Charts entry has no key. For a recorded change, if Charts lists the repository with a key, use it. If the entry has no key, tell the owner that the key is missing and ask them to add it with the Charts module's own `charts` skill in the Charts repository. Stop specifying until `charts show <repository-id> --json` lists a key. Do not use a key the owner gives you unless Charts lists it. Do not change the entry, read Charts files, or call `bridge-charts` for this case. The key must follow ADR 0003 and must not belong to another repository in Charts or the Logbook. Check it with:

   ```sh
   npm --prefix "$CHARTS" run -s charts -- find <key> --json
   npm --prefix "$LOGBOOK" run -s logbook -- list --json
   ```

   Inspect the key fields in the results. Do not treat any text match as a key match.
3. If Charts is available but does not list the repository, ask the owner to choose its repository ID. You may suggest the last folder in the local path, but do not use that ID until the owner confirms it. For a recorded change, ask the owner for a key and check it with the commands in step 2. For an unrecorded change, do not ask for or require a key. Ask for an optional local path that the owner wants included in a new Charts entry. Use it only when the owner provides or confirms it; otherwise leave the path out.
4. If Charts does not list the repository, offer to register the confirmed repository ID, key when needed, and optional owner-provided local path. Make no change unless the owner agrees. On agreement, hand those values to `bridge-charts` without asking for the same general confirmation again. Continue only if `bridge-charts` reports success. Then run `charts show <registered-id> --json` through the Charts npm script. Require the result to list the same ID that `bridge-charts` reported. For a recorded change, also require the same key. Use the ID and, for a recorded change, the key from this result for the rest of specifying. If `bridge-charts` stops, `charts add` fails, or `charts show` fails or returns a different required value, stop and do not create a Logbook change for that repository. If the owner declines, leave Charts unchanged and continue. For a recorded change, use the confirmed ID and key and say once that Charts does not list the repository or key. For an unrecorded change, use the confirmed ID without a key and say that Charts does not list the repository.
5. Without Charts, ask the owner to choose the repository ID and local path. You may suggest the last path folder as an ID, but use it only after the owner confirms it. For a recorded change, also ask for a key and check it against `logbook list --json`. For an unrecorded change, do not ask for or check a key. Do not offer Charts registration or call `bridge-charts`. Continue specifying without Charts registration.
6. For recorded changes, after you have the repository ID and key, check for key drift. Skip this step for unrecorded changes.

   ```sh
   npm --prefix "$LOGBOOK" run -s logbook -- list --repo <repository-id> --json
   ```

   If the Logbook shows changes for this repository under a different key, show both keys, create nothing, and ask the owner to resolve the mismatch.
7. Read the target repository's instructions, its `CONSTITUTION.md` when it has one, and only the files needed to understand the request.
8. Look up related knowledge in the Library:
   1. Find `nautilus-library` with `NAUTILUS_LIBRARY`, else `$NAUTILUS_HOME/nautilus-library`. When `NAUTILUS_HOME` is unset, use the default module home from `discoverModules` in `src/shared/modules.ts`. Reach it only through `npm --prefix "$LIBRARY" run -s library -- …` and never read or write a shelf path.
   2. Run `npm --prefix "$LIBRARY" run -s library -- shelves --json`. A shelf is usable when its `status` is `ok`. When `shelves` is empty or no shelf is usable, the Library has no shelves.

      When the Library folder is missing, its commands fail, or it has no shelves, show the matching alert from sub-step 5, skip sub-steps 3 and 4 and "Offer knowledge to the Library" below, and continue specifying.
   3. Search all shelves. `find` matches its text as one phrase against an entry's ID, title, and summary, and every filter must match too. So use short keywords, one per search, and run a separate search with `--repo <repository-id>` alone for entries about the target repository. Add `--type <type>` only to narrow a long result. Always give text, a filter, or both. Never run `find` without them, because that returns every entry:

      ```sh
      npm --prefix "$LIBRARY" run -s library -- find <keyword> --json
      npm --prefix "$LIBRARY" run -s library -- find --repo <repository-id> --json
      ```

   4. From the results, read only the sections you need, with `shelf` and `id` from the search result. Never read a whole entry unless the owner asks. An entry with `status: draft` is not reviewed yet; when you rely on one, tell the owner it is a draft:

      ```sh
      npm --prefix "$LIBRARY" run -s library -- show <shelf>/<id> --section <section-name> --json
      ```

   5. Show the owner one info alert about the lookup:
      - With matches: `> ℹ️ **Library lookup:** searched all shelves for <topic and filters>; <n> matches; read <shelf/id (section)>, …`
      - Without matches: `> ℹ️ **Library lookup:** no entries match <topic and filters>.`
      - When the Library folder is missing or its commands fail: `> ℹ️ **Library not available.** Looked at <paths>; continuing without knowledge lookup.`
      - When it has no shelves: `> ℹ️ **Library has no shelves.** Continuing without knowledge lookup.`

## Clarify the change

1. Load and follow `.agents/skills/engineering/grilling/SKILL.md`. Ask the owner about any decision that affects scope, acceptance, or risk.
2. Continue until the problem, outcome, scope, requirements, acceptance criteria, constraints, and non-goals are clear. Keep open questions that do not block approval in the documents.
3. Check the change against the target repository's constitution. When it conflicts, show the conflicting rule, stop drafting, and ask the owner to resolve the conflict. Do not change that constitution as a side effect of this change.
4. Confirm the repository ID and a short lowercase kebab-case change slug. For an unrecorded change, the slug must not be four digits only.
5. For a recorded change, ask once whether it has a ticket, such as `TKT-123`. Do not contact a ticket tracker.

## Draft the documents

1. Check the Logbook's `changes/` repository as described in "Check the changes repository" below.
2. Get the next change ID and its folder for the confirmed key, repository ID, and slug. The command writes nothing and returns `key`, `next`, and `path`:

   ```sh
   npm --prefix "$LOGBOOK" run -s logbook -- --json next <key> --repo <repository-id> --slug <slug>
   ```
3. Create `$LOGBOOK/<path>`, with `path` from step 2. It is relative to the Logbook root and starts with `changes/`. Copy `spec.md` and `plan.md` from `$LOGBOOK/templates/`.
4. Draft both documents together. Keep the template section names and order. The specification states what and why. The plan states how, affected areas, checks, risks, and assumptions.
5. Add `ticket: <ID>` to `spec.md` frontmatter only when the owner names a ticket. Do not contact a ticket tracker.
6. Keep both documents at `status: draft`. Do not add approval dates.
7. Run `npm --prefix "$LOGBOOK" run -s logbook -- check`. Resolve errors that relate to this change.
8. Show the owner both complete documents and ask for approval. Do not approve them yourself.

For an unrecorded change, follow these steps instead of steps 1 to 6 above. There is no template to copy, and you do not run `logbook next` or `logbook check`.

1. Show the owner the change ID `<repository-id>/<slug>` and ask them to confirm it before you create anything. The slug becomes the folder name and cannot change later. Refuse a slug of four digits only.
2. Use the folder `${TMPDIR:-/tmp}/nautilus-bridge/<repository-id>/<slug>/`. If it already exists, show the owner the `status` of each document in it and ask how to continue. Never overwrite its documents.
3. Create the folder and write `spec.md` and `plan.md`, each starting with this frontmatter:

   ```yaml
   ---
   status: draft
   ---
   ```

4. Draft both documents together with these sections in this order. They match the Logbook templates:
   - `spec.md`, titled `# Specification: <title>`: Problem and outcome; Scope; Requirements; Acceptance criteria; Context and constraints; Open questions.
   - `plan.md`, titled `# Plan: <title>`: Context and evidence; Approach; Verification; Risks and open points.

   The specification states what and why. The plan states how, affected areas, checks, risks, and assumptions.
5. Keep both documents at `status: draft`. Do not add approval dates.

Then continue with step 8.

## Record approval

Only after the owner clearly approves both documents in this session:

1. Set both statuses to `approved` and add the same current `approved: YYYY-MM-DD` date.
2. Run `npm --prefix "$LOGBOOK" run -s logbook -- check` and confirm it passes.
3. Check the `changes/` repository as described in "Check the changes repository" below.
4. Review the changes with `git -C "$LOGBOOK/changes" status` and `git -C "$LOGBOOK/changes" diff`. New files show only in the status. Stage only `spec.md` and `plan.md` for this change, with paths relative to `changes/`. `<folder>` is the change `path` without its leading `changes/`:

   ```sh
   git -C "$LOGBOOK/changes" add <folder>/spec.md <folder>/plan.md
   ```
5. Commit in the `changes/` repository with this exact message:

   ```sh
   git -C "$LOGBOOK/changes" commit -m "📝 docs(logbook): approve <change-id> spec and plan"
   ```

For an unrecorded change, do only step 1. Do not run `logbook check` and do not commit.

## Offer knowledge to the Library

Run this only after the owner has approved the specification and plan and you have recorded the approval: for a recorded change after the approval commit, for an unrecorded change after the frontmatter approval. Skip it when step 8 of "Find the repository" found no Library or no shelves.

1. List a handful of candidate items of lasting knowledge found while clarifying the change, such as facts about the target repository or answers from the owner. Give each a proposed type, lowercase kebab-case ID, and usable shelf from `npm --prefix "$LIBRARY" run -s library -- shelves --json`.
2. Leave out items that live only in the change documents and items that a Library entry already covers. Check the second against the results of step 8 first, and search again with `npm --prefix "$LIBRARY" run -s library -- find <keyword> --json` only for topics it did not cover, never without text or a filter.
3. Ask the owner which items to keep and to confirm the shelf for each. When the owner picks nothing, write nothing, show no alert, and stop here.
4. Draft each picked item. Choose its type and sections yourself. Give it frontmatter with a one-line `summary`, and `repositories: <repository-id>` with the ID from step 1 to 5 of "Find the repository" when it is about the target repository. Pass the whole entry on stdin. Do not write a temporary file into the target repository:

   ```sh
   npm --prefix "$LIBRARY" run -s library -- add <type> <id> --shelf <shelf> --json <<'EOF'
   <whole entry>
   EOF
   ```

   When `library add` refuses the entry because a section is missing or unknown for its type, fix the sections as its error names them and run it once more. When it still exits non-zero, show its error to the owner, skip that item, and continue with the rest. When the error says the entry was written but not committed, tell the owner that the draft is on the shelf without a commit and leave the fix to them.
5. Show the owner the drafts that succeeded, and no alert when none did:

   `> ℹ️ **Drafted for the Library:** <shelf/id>, … — waiting in the Library's review queue.`

Never approve an entry. Only the owner approves it, in the Library's review.

## Check the changes repository

The Logbook keeps change folders in `changes/`, a separate Git repository that the Logbook ignores. Run:

```sh
npm --prefix "$LOGBOOK" run -s logbook -- check --json
```

If a warning starts with `changes/ not found` or `changes/ is not a Git repository`, stop before creating or committing anything. Show the warning and tell the owner to set the repository up with the absolute path:

```sh
git init "$LOGBOOK/changes"
```

Show other warnings and continue.

If an approved document needs a change that changes its meaning, stop and ask the owner before editing it. Follow the Logbook's rules for renewed approval. For an unrecorded change, set the document back to `status: draft`, remove its `approved` date, and ask the owner to approve it again.
