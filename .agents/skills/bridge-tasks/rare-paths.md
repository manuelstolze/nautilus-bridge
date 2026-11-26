# Rare paths for bridge-tasks

Read only the section that `SKILL.md` names. Each section replaces the matching step there.

## Check the change

For an unrecorded change `<repository-id>/<slug>`, use the folder `${TMPDIR:-/tmp}/nautilus-bridge/<repository-id>/<slug>/`. Stop if it is missing; unrecorded changes do not survive a restart. Read `status` from the frontmatter of `spec.md` and `plan.md` there, and stop unless both are `approved`.

## Draft the task list

For an unrecorded change, do not copy a template or run `logbook check`. Write `tasks.md` in the change folder, starting with `status: draft` frontmatter like `spec.md`, titled `# Tasks: <title>`, with the sections `Task list` and `Verification`. They match the Logbook template. Start each task with `- [ ] **T<nn>** — <outcome>`, numbered from `T01`, where the outcome is the observable result in one or two sentences, as in "Draft and review tasks" in `SKILL.md`. Give each task a `Covers:` line with the requirement and acceptance criterion IDs it covers, a `Plan:` line with the plan section, affected area, or `D<n>` decision IDs it follows, a `Files:` line with the paths or globs from the plan's affected files, or `None`, and a `Check:` line. Put them in the order `Covers:`, `Plan:`, `Files:`, `Check:`.

## Record approval

Only after the change owner clearly approves `tasks.md` in this session, set its status to `approved` and add the current `approved: YYYY-MM-DD` date in its frontmatter. Do not run `logbook check` or commit.

## Changes after approval

If an approved unrecorded `tasks.md` needs a change that changes its meaning, stop and ask the change owner before editing it. Then set it back to `status: draft`, remove its `approved` date, and ask the change owner to approve it again.
