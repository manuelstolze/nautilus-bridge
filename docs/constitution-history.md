# Constitution history

This file holds the earlier Sync Impact Reports of [CONSTITUTION.md](../CONSTITUTION.md), newest first. The constitution keeps only its newest report. The `update-constitution` skill moves the previous report here when it adds a new one.

Each open follow-up ends with `(open)`, or with `(closed: <change or document>)` naming what closed it. A report with no follow-up has no marker. A later change that resolves an open follow-up marks it closed.

```text
10.0.0 (2026-12-09)
- Version: 9.5.0 → 10.0.0
- Changed rules: I (only the change owner approves), II (delegate only
  on direct request), and V (the target repository's constitution comes
  first) move unchanged in meaning to RULES.md as session rules I–III
  (ADR 0046). The remaining rules renumber I–IV in their current order
  (III→I, IV→II, VI→III, VII→IV). Rule II's deck bullet names the
  session rules, guide, templates, and workflow skills. Governance says
  the Bridge's rules live in CONSTITUTION.md and RULES.md, both change
  only through update-constitution, and one version covers both. Major
  because rules are removed. Module-owner approval came through the
  change owner's approval of the NBR-0143 specification.
- Affected guidance: RULES.md, docs/constitution-history.md,
  docs/adr/0046-the-deck-and-the-package-carry-only-consumer-material.md,
  docs/adr/README.md, docs/overview.md, docs/structure.md, README.md,
  CONTRIBUTING.md, AGENTS.md, GLOSSARY.md, the skills bridge-tasks,
  bridge-charts-onboard, bridge-delegate, and package.json.
- Open follow-up: the homebrew-nautilus formula installs only the
  package's files (a follow-up change with NBR-0143 as prerequisite).
  (open)

9.5.0 (2026-12-08)
- Version: 9.4.0 → 9.5.0
- Changed rules: IV. The Bridge's responsibilities add setting up the
  deck, the folder where Nautilus agent sessions start (ADR 0043). No
  other rule changes. Module-owner approval came through the change
  owner's approval of the NBR-0134 specification.
- Affected guidance: docs/constitution-history.md,
  docs/adr/0042-the-bridge-records-claude-repository-trust-in-claudes-file.md,
  docs/adr/0043-agent-sessions-start-on-a-deck.md, docs/adr/README.md,
  docs/overview.md, docs/structure.md, docs/operations.md,
  docs/herdr-setup.md, README.md, CONTRIBUTING.md, GLOSSARY.md, and
  package.json.
- Open follow-up: none.

9.4.0 (2026-12-04)
- Version: 9.3.0 → 9.4.0
- Changed rules: VII added. The Bridge's documentation never mentions
  another Nautilus module's documentation and restates what it needs
  (ADR 0040). VI now says each module owns its copy of
  docs/conventions.md: a departure changes the Bridge's copy, and the
  same change follows in every other module's copy, starting in any
  module (ADR 0040 partly supersedes ADR 0039). IV describes the
  sections that `logbook new` creates instead of naming the Logbook's
  documents. Module-owner approval came through the change owner's
  approval of the NBR-0124 specification.
- Affected guidance: docs/constitution-history.md, docs/conventions.md,
  docs/adr/0039-shared-conventions-are-copied-from-the-bridge.md,
  docs/adr/0040-module-documentation-is-self-contained.md,
  docs/adr/README.md, docs/overview.md, docs/structure.md, AGENTS.md,
  CONTRIBUTING.md, GLOSSARY.md, the skill bridge-charts-onboard, and
  package.json.
- Open follow-up: Charts, the Library, the Logbook, and the Lookout add
  the same rule to their own constitutions, own their copies of
  docs/conventions.md, and restate what they now cite from Bridge
  documents, in their own changes (NCH, NLI, NLK, and NLO follow-ups
  of NBR-0124). (open)

9.3.0 (2026-12-04)
- Version: 9.2.0 → 9.3.0
- Changed rules: VI added. Every change follows docs/conventions.md, the
  shared skill layout and command-line contract, and a change that
  departs from it changes that document first, in the Bridge (ADR 0039).
  The preamble keeps CONTRIBUTING.md for the other conventions, such as
  branch names, commit messages, and checks, and points to rule VI for
  the shared conventions. No other rule changes. Module-owner approval
  came through the change owner's approval of the NBR-0122
  specification.
- Affected guidance: docs/constitution-history.md, docs/conventions.md,
  docs/adr/0039-shared-conventions-are-copied-from-the-bridge.md,
  docs/adr/README.md, AGENTS.md, CONTRIBUTING.md, GLOSSARY.md, and
  package.json.
- Open follow-up: Charts, the Library, the Logbook, and the Lookout copy
  docs/conventions.md and add the same rule to their own constitutions in
  their own changes. (open)

9.2.0 (2026-12-03)
- Version: 9.1.1 → 9.2.0
- Changed rules: IV. The Bridge's responsibilities add moving data between
  modules through their commands when a responsibility moves from one
  module to another, such as the repository-key migration (NBR-0113).
  No other rule changes. Module-owner approval came through the change
  owner's approval of the NBR-0113 specification.
- Affected guidance: docs/constitution-history.md,
  docs/adr/0003-change-ids-use-a-repository-key.md, GLOSSARY.md, README.md,
  docs/overview.md, docs/structure.md, docs/delegate.md, the skills
  bridge-specify, bridge-charts, bridge-charts-onboard, and bridge-delegate,
  scripts/migrate-repository-keys.ts, and package.json.
- Open follow-up: none.

9.1.1 (2026-12-02)
- Version: 9.1.0 → 9.1.1
- Changed rules: none. Governance now names the module owner as the
  person whose explicit approval a rule change needs. The glossary keeps
  the former term for the Charts field, and the person who approves stays
  the same (NBR-0109).
- Affected guidance: docs/constitution-history.md, GLOSSARY.md,
  .agents/skills/engineering/update-constitution/SKILL.md, and
  package.json.
- Open follow-up: the other modules' copies of the update-constitution
  skill keep the former term until each module's audit change copies the
  skill again (NLO-0028, NCH-0022, NLI-0014, NLK-0006, NSO-0001). (open)

9.1.0 (2026-12-02)
- Version: 9.0.0 → 9.1.0
- Changed rules: III. The Lookout joins the modules the Bridge works without.
  IV. The Bridge may open an agent session that specifies a change, when the
  change owner asks for it directly or through the Lookout view; the session
  only clarifies and drafts, and approval stays with the change owner
  (ADR 0036).
- Affected guidance: docs/constitution-history.md, docs/adr/README.md,
  docs/adr/0036-the-bridge-and-the-lookout-call-each-other-through-their-commands.md,
  .agents/skills/bridge-specify/SKILL.md, GLOSSARY.md, README.md,
  docs/overview.md, docs/structure.md, and package.json.
- Open follow-up: none.

9.0.0 (2026-12-01)
- Version: 8.1.0 → 9.0.0
- Changed rules: IV. Checking the agent readiness of repositories in Charts
  leaves the Bridge's responsibilities and joins the list of things it is
  not responsible for: the Lookout does this (ADR 0035). The viewer no longer
  shows the last readiness result or starts a readiness check, and ADR 0019
  leaves its references.
- Affected guidance: docs/constitution-history.md, docs/adr/README.md,
  docs/adr/0019-agent-readiness-lives-in-the-bridge.md,
  docs/adr/0035-agent-readiness-moves-to-the-lookout.md, GLOSSARY.md,
  README.md, AGENTS.md, docs/view.md, docs/structure.md, the deleted agent
  readiness guide, and package.json.
- Open follow-up: none.

8.1.0 (2026-12-01)
- Version: 8.0.0 → 8.1.0
- Changed rules: IV. The Bridge may clone a target repository to a local
  path that the change owner confirmed while onboarding it into Charts, and
  keep that clone. Readiness checks still use only temporary shallow clones
  (ADR 0019, ADR 0033).
- Affected guidance: docs/constitution-history.md, docs/adr/README.md,
  docs/adr/0033-the-onboard-skill-owns-cloning.md,
  .agents/skills/bridge-charts-onboard/SKILL.md,
  .agents/skills/bridge-charts/SKILL.md,
  .agents/skills/bridge-specify/rare-paths.md, docs/structure.md,
  docs/overview.md, README.md, CONTRIBUTING.md, AGENTS.md, and package.json.
- Open follow-up: none.

8.0.0 (2026-11-25)
- Version: 7.1.0 → 8.0.0
- Changed rules: IV. "Reviewing code" leaves the list of things the Bridge is
  not responsible for. The Bridge starts an advisory, local review of a
  delegated change when the change owner asks for it, with read-only review
  agents, and never approves, marks ready, or merges a merge request
  (ADR 0027). The change owner still checks every merge request (ADR 0022).
- Affected guidance: docs/constitution-history.md, docs/adr/README.md,
  docs/adr/0027-the-bridge-opens-one-review-agent-per-axis.md, GLOSSARY.md,
  docs/review.md, docs/structure.md, docs/overview.md, docs/view.md,
  CONTRIBUTING.md, and package.json.
- Open follow-up: none.

7.1.0 (2026-11-24)
- Version: 7.0.0 → 7.1.0
- Changed rules: IV. The viewer may pause and resume the watcher's delegation
  on its machine. It still writes nothing itself (ADR 0012, ADR 0019, ADR 0026).
- Affected guidance: docs/constitution-history.md, docs/adr/README.md,
  GLOSSARY.md, docs/watch.md, docs/view.md, docs/structure.md, and package.json.
- Open follow-up: none.

7.0.0 (2026-11-24)
- Version: 6.3.0 → 7.0.0
- Changed rules: IV. The implementation agent opens its draft merge request once
  its checks pass; the condition that no code review finding is open is removed.
  No implementation agent reviews its own branch, so "Reviewing code" no
  longer names one (ADR 0022).
- Affected guidance: src/stations/helm/delegate-prompt.md, docs/overview.md,
  docs/structure.md, docs/delegate.md, GLOSSARY.md, CONTRIBUTING.md,
  .agents/skills/bridge-delegate/SKILL.md, docs/adr/README.md,
  docs/adr/0010-the-watcher-tracks-merge-requests-and-marks-changes-done.md,
  and docs/adr/0022-review-is-a-separate-step.md.
- Open follow-up: none.

6.3.0 (2026-11-23)
- Version: 6.2.0 → 6.3.0
- Changed rules: IV. The Bridge checks agent readiness of repositories in Charts
  on their default branches through temporary shallow clones or usable local
  checkouts, without writing to them. The viewer may show the last readiness
  result and start a readiness check (ADR 0019).
- Affected guidance: README.md, GLOSSARY.md, docs/overview.md, docs/structure.md,
  docs/view.md, docs/readiness.md, docs/adr/README.md, and docs/adr/0019-agent-readiness-lives-in-the-bridge.md.
- Open follow-up: none.

6.2.0 (2026-11-20)
- Version: 6.1.1 → 6.2.0
- Changed rules: III. Each module's command runs from `PATH`, and the Bridge checks
  a module's version before it relies on it (ADR 0006, ADR 0017).
- Affected guidance: .agents/skills/bridge-*, README.md, CONTRIBUTING.md,
  docs/overview.md, docs/delegate.md, docs/watch.md, docs/view.md, docs/structure.md,
  docs/herdr-setup.md, and docs/adr/0017-module-commands-are-versioned-commands-on-path.md.
- Open follow-up: none.

6.1.1 (2026-11-19)
- Version: 6.1.0 → 6.1.1
- Changed rules: I. An approval of a recorded change is committed in the change's
  Logbook volume instead of the Logbook's `changes/` repository. The Logbook now keeps
  recorded changes in volumes (NLO-0015); the rule's meaning stays the same (NBR-0036).
- Affected guidance: docs/overview.md, docs/structure.md, README.md, and GLOSSARY.md.
- Open follow-up: none. ADR 0006 and ADR 0009 keep `changes/` as records of their time.

6.1.0 (2026-11-19)
- Version: 6.0.0 → 6.1.0
- Changed rules: IV. The read-only viewer may start and stop the watcher on its
  machine and show its log, but writes nothing itself (ADR 0012).
- Affected guidance: none yet. The change that implements ADR 0012 updates README.md
  and docs/structure.md, which still describe a viewer without a watcher.
- Open follow-up: specify and implement ADR 0012. (closed: NBR-0039)

6.0.0 (2026-11-18)
- Version: 5.0.0 → 6.0.0
- Changed rules: II. The Bridge also delegates a change the change owner has queued;
  queuing is the change owner's direct request. Before delegating or resuming, the
  Bridge claims the change for its machine (ADR 0009). V. A conflict with the target
  repository's constitution no longer stops the work: the implementation agent adapts
  within the plan deviation limits, or else the work waits for the change owner
  (NBR-0025).
- Affected guidance: .agents/skills/bridge-tasks/SKILL.md,
  .agents/skills/bridge-delegate/SKILL.md, src/stations/helm/delegate-prompt.md,
  docs/structure.md, docs/overview.md, and README.md.
- Open follow-up: none.

5.0.0 (2026-11-18)
- Version: 4.1.0 → 5.0.0
- Changed rules: IV. The Bridge marks a recorded change done when its merge request is
  merged and its plan and task list are approved, without a command from the change
  owner. `bridge watch` does this; `bridge merge-request` stays as the one-shot fallback.
  The reference moves from ADR 0005 to ADR 0010, which supersedes it (NBR-0024).
- Affected guidance: docs/structure.md, docs/overview.md, README.md, CONTRIBUTING.md,
  src/stations/helm/delegate-prompt.md, docs/adr/0005-the-agent-opens-the-merge-request.md,
  and docs/adr/0010-the-watcher-tracks-merge-requests-and-marks-changes-done.md.
- Open follow-up: the second watcher change adds queued delegation and claims. ADR 0010
  already says the watcher refreshes claimed changes; until claims exist, every watcher
  refreshes every approved change that records a branch. (closed: NBR-0025)

4.1.0 (2026-11-18)
- Version: 4.0.0 → 4.1.0
- Changed rules: II. Delegation and resume also require every prerequisite to be done.
- Affected guidance: .agents/skills/bridge-delegate/SKILL.md,
  docs/structure.md, and docs/overview.md.
- Open follow-up: none.

4.0.0 (2026-11-18)
- Version: 3.1.0 → 4.0.0
- Changed rules: III. Removed the temporary Logbook exceptions. The Bridge reaches
  recorded changes only through Logbook commands. Unrecorded changes remain in the
  temporary folder.
- Affected guidance: .agents/skills/bridge-specify/SKILL.md,
  .agents/skills/bridge-tasks/SKILL.md, .agents/skills/bridge-delegate/SKILL.md,
  src/stations/helm/delegate-prompt.md, docs/overview.md, and docs/structure.md.
- Open follow-up: NBR-0022 updates the skills, prompt, and documentation to use the
  Logbook commands. (closed: NBR-0022) A later Logbook change may report uncommitted edits through
  `logbook show --json`. (open: no Logbook change tracks it yet; the Logbook owns it)

3.1.0 (2026-11-12)
- Version: 3.0.0 → 3.1.0
- Changed rules: III. The temporary Logbook exceptions now end when the Bridge change
  that switches to the Logbook's commands lands, not when each command lands. The
  Logbook adds its commands first and keeps document paths in its output, so the old
  wording would have ended the exceptions while the Bridge still relied on them.
- Affected guidance: docs/overview.md, docs/structure.md.
- Open follow-up: the Logbook change for the commands (NLO), then the Bridge change
  that uses them. (closed: NLO-0007, NBR-0022)

3.0.0 (2026-11-12)
- Version: 2.1.0 → 3.0.0
- Changed rules: III. The Bridge reaches another module only through its commands, with
  text in and out and no path into the other module's store (ADR 0006). The three Logbook
  file exceptions from 2.1.0 become temporary and end as the Logbook's commands land.
  Reading another module's source as a target repository stays allowed.
- Affected guidance: docs/overview.md, docs/structure.md.
- Open follow-up: a Logbook change that adds the commands and `logbook sync` (closed: NLO-0007); a Bridge
  change that uses them and copies the approved documents into the worktree (closed: NBR-0022); Charts and
  Library changes that remove any store path from their output (closed: NCH-0013, NLI-0011). NBR-0014 restructures
  docs/overview.md and docs/structure.md and must keep these edits. (closed: NBR-0014)

2.1.0 (2026-11-12)
- Version: 2.0.0 → 2.1.0
- Changed rules: III. The exceptions to "reads no other module's files" now cover what the
  Bridge already does: its skills write and approve change documents in the folder that
  `logbook next` returns, the viewer and `delegate` read change documents at the paths that
  `logbook list` and `logbook show` return (ADR 0004), and `delegate` and `merge-request` set
  only the implementation fields and `status` in `spec.md` (ADR 0005). Rule III also names
  writes now. No behavior changes.
- Affected guidance: none in this change. docs/structure.md already describes these
  exceptions.
- Open follow-up: docs/structure.md announces "four exceptions" and lists five. NBR-0014
  fixes it. (closed: NBR-0014)

2.0.0 (2026-11-12)
- Version: 1.0.1 → 2.0.0
- Changed rules: IV. The Bridge now records a recorded change's remote, branch, and
  merge request in the Logbook, and marks the change done when the change owner runs
  `bridge merge-request` after the merge. It contacts the target repository's host only
  through `gh` or `glab`. The implementation agent pushes its branch and opens a draft
  merge request. "Marking a change done" leaves the list of what the Bridge is not
  responsible for; merging, approving, or marking a merge request ready joins it
  (ADR 0005, NBR-0013).
- Affected guidance: docs/structure.md, docs/overview.md,
  .agents/skills/bridge-delegate/SKILL.md, templates/delegate-prompt.md, README.md.
- Open follow-up: none new.

1.0.1 (2026-11-12)
- Version: 1.0.0 → 1.0.1
- Changed rules: none.
- Correction: the 1.0.0 follow-up said autonomy will relax rules I, II, and V.
  The change owner keeps approving, so it relaxes rules II and V only. See docs/overview.md.
- Affected guidance: none.
- Open follow-up: none.

1.0.0 (2026-11-12)
- Version: unversioned → 1.0.0
- Changed rules: added rules I to V. Rules I to IV move existing rules here from CONTRIBUTING.md,
  README.md, and docs/structure.md without changing their meaning. Rule V is new: the Bridge
  follows the target repository's constitution.
- Affected guidance: README.md, CONTRIBUTING.md, GLOSSARY.md, docs/structure.md,
  docs/overview.md, .agents/skills/bridge-specify/SKILL.md, templates/delegate-prompt.md.
- Open follow-up: docs/adr/README.md, which the update-constitution skill names, does not exist. (closed: docs/adr/README.md)
  Charts, the Logbook, the Library, and Sonar have no constitution yet. (closed: each module's CONSTITUTION.md)
  The goal is an autonomous workflow, which will relax rules I, II, and V. See the limitations
  in docs/overview.md. (open: rule I stays; 6.0.0 relaxed rules II and V in NBR-0025)
```
