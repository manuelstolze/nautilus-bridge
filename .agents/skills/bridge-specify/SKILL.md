---
name: bridge-specify
description: Draft a change's specification and plan with the change owner and record their approval, as a Nautilus Logbook change or an unrecorded change, then hand over to bridge-tasks. Use when the change owner wants to define, specify, or plan a change to a repository, or to make a repository agent-ready (a readiness request). Never implements.
---

# Specify and plan a change

Draft an approved specification and plan with the change owner. Do not implement. Files named below are in this skill's folder.

## Choose the path

Find `logbook` on `PATH`, or `node "$NAUTILUS_LOGBOOK/bin/logbook.js"` when that is set. Go unrecorded when the change owner asks. When `logbook` is missing, say where you looked and ask to confirm going unrecorded, or stop. Else go recorded. Never infer the path from a change ID.

An unrecorded change is `<repository-id>/<slug>` in `${TMPDIR:-/tmp}/nautilus-bridge/<repository-id>/<slug>/`. It lasts until restart and never moves into the Logbook.

A **readiness request** asks to make a repository agent-ready: it comes from `bridge specify <repository> --readiness`, as `(readiness request)` in the first message, or the change owner asks for it in their own words. Any other request is not one.

## Prepare

1. Run `bridge prepare <repository> [--unrecorded] [--repo-path <path>] --json`; `--unrecorded` on that path. On an error, show `error.message` and stop.
2. Ask about all `needs_owner` items in one batch, act on each `code` as [Needs owner](rare-paths.md#needs-owner) says, and run `prepare` again after a `bridge-charts` or `bridge-charts-onboard` handoff or a `logbook key add`.
3. Keep `repository`, `volume`, and `logbook_check.warnings`; show the warnings. Read only the files in `instructions` and files the request needs.

## Look up readiness

Only for a readiness request; for any other request, never run `lookout`. Find `lookout` on `PATH`, or `node "$NAUTILUS_LOOKOUT/bin/lookout.js"` when that is set. Run `lookout --version --json`; it is available only when its version is `^2.0 || ^0.1`. Then run:

```sh
lookout suggest <repository-id> --json
```

Keep `status`, `passed`, `total`, `profile`, `guidance_tokens`, each `missing` item's `check`, `kind`, and `hint`, and `facts`. Show one alert:

- `> ℹ️ **Lookout:** <status> <passed>/<total>, profile <profile>, <guidance_tokens> guidance tokens; missing <check>, …; read facts`
- `> ℹ️ **Lookout not available.** <why: command missing, version <v> outside ^2.0 || ^0.1, or error message>; continuing without readiness data.`

After the second, continue without readiness data. Otherwise, in "Clarify the change", propose the scope from the missing checks, required first, and ask about the facts instead of rereading what they give; in "Draft the documents", make each missing check a requirement with its hint as a starting point, unless the change owner leaves it out. For a missing `guidance-budget` or `guidance-ceiling`, that requirement brings the startup guidance within the budget or ceiling: start from the token split in `facts.tokens`, and move detail into linked files rather than delete it.

## Look up knowledge

Use only `library` commands, never a shelf path. Find `library` on `PATH`, or `node "$NAUTILUS_LIBRARY/bin/library.js"` when that is set. Run `library --version --json`; it is available only when its version is `^2.0 || ^0.1`. Run `library shelf list --json`; a shelf with `status` `ok` is usable; keep their names for the offer. Search with one short keyword each, and once with `--repo <repository-id>` alone; add `--type` only to narrow; never `find` without text or a filter. Read only needed sections; flag `status: draft` entries you rely on:

```sh
library find <keyword> --json
library find --repo <repository-id> --json
library show <shelf>/<id> --section <section-name> --json
```

Keep only entry IDs and needed section excerpts. Show one alert:

- `> ℹ️ **Library lookup:** searched all shelves for <topic and filters>; <n> matches; read <shelf/id (section)>, …`
- `> ℹ️ **Library lookup:** no entries match <topic and filters>.`
- `> ℹ️ **Library not available.** <why: command missing, version <v> outside ^2.0 || ^0.1, or error message>; continuing without knowledge lookup.`
- `> ℹ️ **Library has no shelves.** Continuing without knowledge lookup.`

After the last two, skip the searches and the offer.

## Clarify the change

1. Load and follow `.agents/skills/engineering/grilling/SKILL.md` and `.agents/skills/engineering/domain-modeling/SKILL.md`. Override: write no repository files; glossary term changes become acceptance criteria; ADRs become tasks; decisions become `D<n>` entries with `Why:` and `Rejected:` in the plan's `Decisions`.
2. Clarify problem, outcome, scope, requirements, acceptance criteria, constraints, and non-goals. Keep non-blocking questions in the documents.
3. Check the target's constitution. On a conflict, show the rule and stop for the change owner; never change it.
4. Confirm the repository ID and a kebab-case slug, not four digits only.
5. Recorded: ask once for a ticket. With a `resolved_ticket_key` from `prepare`, accept only `<key>-<number>`, default `<key>-0`; on a mismatch show `ticket <ticket> does not match ticket key <key>; expected <key>-<number>` and stop. See [Ticket scope](../../../docs/delegate.md#ticket-scope). Never contact a ticket tracker.
6. Major version: when the change raises a Nautilus module's major version, list each consumer row with that module as provider in the range table of [Compatibility](../../../docs/overview.md#compatibility), and propose a range change for each consumer in the same series, before drafting.

## Explore the code

Once scope is settled, start a background subagent to explore read-only when the harness offers one, then keep clarifying; else explore inline. Skip for docs-only changes. It returns a digest of at most about 300 words: Affected, Patterns to follow, Tests to extend, Unknowns, with `file:line` references and no file contents.

## Draft the documents

Unrecorded: follow [Unrecorded change](rare-paths.md#unrecorded-change) instead of this and "Record approval".

1. Run `logbook new <key> --repo <repository-id> --slug <slug> --title <title> [--ticket <ID>] --volume <volume> --json`. `<key>` is `repository.key`, which `prepare` reads from the Logbook key record. Report its `id` and volume. On a Logbook error, show it and stop.
2. Read the sections with `logbook show <id> --document <spec|plan> --json`.
3. Draft both: `**R<n>** —`, `**AC<n>** —` (with R IDs), `**D<n>** —`; keep IDs, leave gaps. Spec: what and why. Plan: how. Each plan approach item cites a digest path.
4. Send each body, without frontmatter, on stdin to `logbook write <id> <spec|plan> --json`; fix refusals. Do not run `logbook check` or read back.
5. After a successful write, [ask for approval](#ask-for-approval).

## Ask for approval

Show the change ID and every open question that needs the change owner's answer (or `None`), and ask for approval. Do not print the document bodies. After a rewrite for feedback, show only a short list of what changed, then ask again. Never approve a document yourself.

## Record approval

Only on the change owner's clear approval in this session, run `logbook approve <change-id> spec plan --json`; report statuses and sync warnings.

## After approval

1. Offer knowledge per [library-offer.md](library-offer.md).
2. When the harness offers subagents, start one with fresh context: it loads `.agents/skills/bridge-tasks/SKILL.md` for this change, skips "Choose the path", drafts and writes the task list, and returns whether the write succeeded, the task count, and the acceptance-criterion coverage result (all covered or the uncovered IDs). After a resume with feedback, it also returns a short list of what changed. It never returns the task-list body, approves, or queues. Then [ask for approval](#ask-for-approval) of the task list. For edits, resume that subagent with the feedback. Without subagents, follow `bridge-tasks` inline.
3. Record approval and queue in this session, per `bridge-tasks`.
4. For changes after approval, read [after-approval.md](after-approval.md) for a recorded change, or [Changes after approval](rare-paths.md#changes-after-approval) for an unrecorded one.
