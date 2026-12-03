# Rare paths for bridge-specify

Read only the section that `SKILL.md` names. Each section replaces the matching step there.

## Needs owner

Use this for the `needs_owner` items of "Prepare" in `SKILL.md`. [Prepare](../../../docs/structure.md#prepare) lists the codes and what each means; this table gives only your action for each. Ask about all items in one batch, then act on each by its `code`. Each item has a `message` to show and `details` with the values named below. After a `bridge-charts` or `bridge-charts-onboard` handoff, run `prepare` again and continue only when its result shows the handed-over value. When either skill stops or fails, stop and create no Logbook change for that repository. On agreement, hand values to `bridge-charts` without asking for another general confirmation.

| Code | Action |
| --- | --- |
| `choose-repository` | Show `details.candidates` and ask the change owner to choose one repository ID. Run `prepare` again with that ID. |
| `not-in-charts` | Ask the change owner to choose the repository ID. You may suggest `details.suggested_id`, but use it only after the change owner confirms it. For a recorded change, also ask for a key; when the change owner gives none, suggest one through [Suggest a repository key](../bridge-charts/SKILL.md#suggest-a-repository-key) and use it only after the change owner confirms it. Ask for an optional local path for a new Charts entry, and use it only when the change owner provides or confirms it. Offer to register the repository through `bridge-charts-onboard` with these values, and make no change unless the change owner agrees. On agreement, hand them over; `bridge-charts-onboard` proposes the other fields and confirms them with the change owner in its one round. Then run `prepare` again with the registered ID and require the same ID and, for a recorded change, the same key. When the change owner declines, leave Charts unchanged, say once that Charts does not list the repository or key, and follow "Without Charts" below. |
| `charts-unavailable` | Show the message. When `repository` is null, ask the change owner for the repository ID and absolute local path, and for a recorded change a key. When they give no key, suggest one through [Suggest a repository key](../bridge-charts/SKILL.md#suggest-a-repository-key), which then checks only the Logbook, and use it only after the change owner confirms it. You may suggest the last path folder as the ID, but use it only after the change owner confirms it. Do not offer Charts registration or call `bridge-charts`; follow "Without Charts" below. When `repository` is set, the key check failed: run `prepare` again once the change owner has fixed Charts, and stop otherwise. |
| `local-path-unusable` | Name the paths in `details.tried` and ask for the absolute local path for this change. Offer to set it in Charts through `bridge-charts`; on agreement, continue only when `prepare` reports `local_path_status` `ok`. When the change owner declines or the update fails, run `prepare` again with `--repo-path <path>` and use the path for this session only. The Logbook does not store it; when the change owner later asks to delegate, ask for it again with `--repo-path`. |
| `key-missing` | Tell the change owner the key is missing and offer to add the key they provide through `bridge-charts`, with the repository ID. When they give none, suggest one through [Suggest a repository key](../bridge-charts/SKILL.md#suggest-a-repository-key) and hand it over only after the change owner confirms it. The key must follow ADR 0003. Continue only when `prepare` lists that key in `repository.key`. When the change owner declines or the handoff fails, stop specifying. Never use a key that Charts does not list. |
| `key-invalid` | Show `details.key` and the rule from ADR 0003: an uppercase letter followed by 2 to 4 uppercase letters or digits, 3 characters preferred. Create nothing. Ask the change owner to replace the key in Charts through Charts' own skill at `nautilus-charts/.agents/skills/charts/SKILL.md`, which runs `charts set` with `--replace-key`. Do not hand the replacement to `bridge-charts`: the Bridge never replaces a key. Run `prepare` again once the change owner has replaced it, and stop otherwise. |
| `key-conflict` | Show `details.key` and `details.repositories`. The key must not belong to another repository in Charts or the Logbook. Create nothing and ask the change owner to resolve the conflict, then run `prepare` again. |
| `key-drift` | Show `details.charts_key` and `details.logbook_key`, create nothing, and ask the change owner to resolve the mismatch. Then run `prepare` again. |
| `choose-volume` | Show `details.volumes` and ask the change owner to choose the volume that holds the change. Use it as `volume`. |
| `no-volume` | Show the Logbook's setup hint `details.hint`, such as `logbook init <name>`, create nothing, and stop specifying. |
| `logbook-unavailable` | Tell the change owner where you looked and ask them to confirm an unrecorded change. On confirmation, run `prepare` again with `--unrecorded`; otherwise stop. |

### Without Charts

`prepare` does not check a key or choose a volume for a repository that Charts does not resolve. For an unrecorded change, skip this. For a recorded change:

1. When the change owner gave no key, suggest one through [Suggest a repository key](../bridge-charts/SKILL.md#suggest-a-repository-key) and use it only after the change owner confirms it. Check that a key they gave follows ADR 0003 and belongs to no other repository. Inspect the key fields; do not treat any text match as a key match. When Charts is available, run `charts catalog list --json`, then search once in each catalog; when it is not, check only the Logbook and tell the change owner that the Charts check could not run:

   ```sh
   charts find <key> --catalog <name> --json
   logbook list --json
   ```

2. When the `logbook list` result shows changes for this repository under a different key, show both keys, create nothing, and ask the change owner to resolve the mismatch.
3. When it shows changes of this repository, use their `volume`. Otherwise run `logbook volumes --json`, which returns one `{ "name": … }` object per volume. With one volume, use it. With several, ask the change owner to choose. With none, show `logbook init <name>`, create nothing, and stop specifying.

## Unrecorded change

### Draft the documents

There is no template to copy, and you do not run `logbook next` or `logbook check`.

1. Show the change owner the change ID `<repository-id>/<slug>` and ask them to confirm it before you create anything. The slug becomes the folder name and cannot change later. Refuse a slug of four digits only.
2. Use the folder `${TMPDIR:-/tmp}/nautilus-bridge/<repository-id>/<slug>/`. If it already exists, show the change owner the `status` of each document in it and ask how to continue. Never overwrite its documents.
3. Create the folder and write `spec.md` and `plan.md`, each starting with this frontmatter:

   ```yaml
   ---
   status: draft
   ---
   ```

4. Draft both documents together with these sections in this order. They match the Logbook templates:
   - `spec.md`, titled `# Specification: <title>`: Problem and outcome; Scope; Requirements; Acceptance criteria; Context and constraints; Open questions.
   - `plan.md`, titled `# Plan: <title>`: Context and evidence; Decisions; Approach; Verification; Risks and open points.

   For `spec.md`, give each requirement an `**R<n>** —` ID and each acceptance criterion an `**AC<n>** —` ID that lists the requirement IDs it shows in parentheses. In `plan.md`, give each decision a `**D<n>** —` ID with `Why:` and `Rejected:`, or write `None`. Keep IDs after approval; when an item is removed, leave a gap rather than renumbering later IDs.

   The specification states what and why. The plan states how, affected areas, checks, risks, and assumptions.
5. Keep both documents at `status: draft`. Do not add approval dates.
6. Show the change ID, every open question that needs the change owner's answer (or `None`), and ask for approval. Do not print the document bodies. If you rewrite a document for feedback, show only a short list of what changed, then ask for approval again. Do not approve the documents yourself.

### Record approval

Only after the change owner clearly approves both documents in this session, set both document statuses to `approved` and add the same current `approved: YYYY-MM-DD` date in their frontmatter. Do not run `logbook check` or commit. Then continue with "After approval" in `SKILL.md`.

### Changes after approval

Set the document to `status: draft`, remove its `approved` date, and ask the change owner to approve it again.
