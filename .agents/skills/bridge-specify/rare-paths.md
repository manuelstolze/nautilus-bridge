# Rare paths for bridge-specify

Read only the section that `SKILL.md` names. Each section replaces the matching step there.

## Repository not in Charts

A missing `charts` command means Charts is unavailable.

Use this instead of step 3 of "Find the repository" in `SKILL.md`, then continue with its step 4.

1. If Charts is available but does not list the repository, ask the change owner to choose its repository ID. You may suggest the last folder in the local path, but do not use that ID until the change owner confirms it. For a recorded change, ask the change owner for a key and check it with the commands in step 2 of `SKILL.md`. For an unrecorded change, do not ask for or require a key. Ask for an optional local path that the change owner wants included in a new Charts entry. Use it only when the change owner provides or confirms it; otherwise leave the path out.
2. If Charts does not list the repository, offer to register the confirmed repository ID, key when needed, and optional local path that the change owner provides. Make no change unless the change owner agrees. On agreement, hand those values to `bridge-charts` without asking for the same general confirmation again. Continue only if `bridge-charts` reports success. Then run `charts show <registered-id> --json`. Require the result to list the same ID that `bridge-charts` reported. For a recorded change, also require the same key. Use the ID and, for a recorded change, the key from this result for the rest of specifying. If `bridge-charts` stops, `charts add` fails, or `charts show` fails or returns a different required value, stop and do not create a Logbook change for that repository. If the change owner declines, leave Charts unchanged and continue. For a recorded change, use the confirmed ID and key and say once that Charts does not list the repository or key. For an unrecorded change, use the confirmed ID without a key and say that Charts does not list the repository.
3. Without Charts, ask the change owner to choose the repository ID and local path. You may suggest the last path folder as an ID, but use it only after the change owner confirms it. For a recorded change, also ask for a key and check it against `logbook list --json`, and keep that result for choosing the volume in step 5 of "Find the repository" in `SKILL.md`. For an unrecorded change, do not ask for or check a key. Do not offer Charts registration or call `bridge-charts`. Continue specifying without Charts registration.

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
   - `plan.md`, titled `# Plan: <title>`: Context and evidence; Approach; Verification; Risks and open points.

   For `spec.md`, give each requirement an `**R<n>** —` ID and each acceptance criterion an `**AC<n>** —` ID that lists the requirement IDs it shows in parentheses. Keep IDs after approval; when an item is removed, leave a gap rather than renumbering later IDs.

   The specification states what and why. The plan states how, affected areas, checks, risks, and assumptions.
5. Keep both documents at `status: draft`. Do not add approval dates.
6. Show both documents to the change owner and ask for approval. Do not approve them yourself.

### Record approval

Only after the change owner clearly approves both documents in this session, set both document statuses to `approved` and add the same current `approved: YYYY-MM-DD` date in their frontmatter. Do not run `logbook check` or commit. Then continue with "Offer knowledge to the Library" in `SKILL.md`, followed by "Continue with tasks".

### Changes after approval

Set the document to `status: draft`, remove its `approved` date, and ask the change owner to approve it again.
