# Rare paths for bridge-tasks

Read only the section that `SKILL.md` names. Each section replaces the matching step there.

## Check the change

For an unrecorded change `<repository-id>/<slug>`, use the folder `${TMPDIR:-/tmp}/nautilus-bridge/<repository-id>/<slug>/`. Stop if it is missing; unrecorded changes do not survive a restart. Read `status` from the frontmatter of `spec.md` and `plan.md` there, and stop unless both are `approved`.

## Draft the task list

For an unrecorded change, do not copy a template or run `logbook check`. Write `tasks.md` in the change folder, starting with `status: draft` frontmatter like `spec.md`, titled `# Tasks: <title>`, with the sections `Task list` and `Verification`. They match the Logbook template. Start each task with `- [ ] **T<nn>** — <outcome>`, numbered from `T01`. Write the outcome and the `Covers:`, `Plan:`, `Files:`, and `Check:` lines as "Draft and review tasks" in `SKILL.md` says, and run its coverage check. Then ask for approval as "Ask for approval" in `SKILL.md` says.

## Record approval

Only after the change owner clearly approves `tasks.md` in this session, set its status to `approved` and add the current `approved: YYYY-MM-DD` date in its frontmatter. Do not run `logbook check` or commit.

## Changes after approval

If an approved unrecorded `tasks.md` needs a change that changes its meaning, stop and ask the change owner before editing it. Then set it back to `status: draft`, remove its `approved` date, and ask for approval again as "Ask for approval" in `SKILL.md` says.
