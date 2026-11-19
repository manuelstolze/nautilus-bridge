<!--
Sync Impact Report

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
- Open follow-up: specify and implement ADR 0012.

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
  refreshes every approved change that records a branch.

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
  Logbook commands. A later Logbook change may report uncommitted edits through
  `logbook show --json`.

3.1.0 (2026-11-12)
- Version: 3.0.0 → 3.1.0
- Changed rules: III. The temporary Logbook exceptions now end when the Bridge change
  that switches to the Logbook's commands lands, not when each command lands. The
  Logbook adds its commands first and keeps document paths in its output, so the old
  wording would have ended the exceptions while the Bridge still relied on them.
- Affected guidance: docs/overview.md, docs/structure.md.
- Open follow-up: the Logbook change for the commands (NLO), then the Bridge change
  that uses them.

3.0.0 (2026-11-12)
- Version: 2.1.0 → 3.0.0
- Changed rules: III. The Bridge reaches another module only through its commands, with
  text in and out and no path into the other module's store (ADR 0006). The three Logbook
  file exceptions from 2.1.0 become temporary and end as the Logbook's commands land.
  Reading another module's source as a target repository stays allowed.
- Affected guidance: docs/overview.md, docs/structure.md.
- Open follow-up: a Logbook change that adds the commands and `logbook sync`; a Bridge
  change that uses them and copies the approved documents into the worktree; Charts and
  Library changes that remove any store path from their output. NBR-0014 restructures
  docs/overview.md and docs/structure.md and must keep these edits.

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
  fixes it.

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
- Open follow-up: docs/adr/README.md, which the update-constitution skill names, does not exist.
  Charts, the Logbook, the Library, and Sonar have no constitution yet.
  The goal is an autonomous workflow, which will relax rules I, II, and V. See the limitations
  in docs/overview.md.
-->

# nautilus-bridge Constitution

Version 6.1.1

These are the mandatory rules for the Bridge. They bind every change to this repository and every agent that runs its skills. Other guidance in this repository links to these rules instead of repeating them. Conventions, such as branch names, commit messages, and checks, are in [CONTRIBUTING.md](CONTRIBUTING.md).

## Rules

### I. Only the change owner approves

Agents draft and edit documents, but never approve them. An agent sets `approved` only after the change owner's explicit approval in the current session, and never on its own judgment. Approval from an earlier session or request does not carry over.

Every approval of a recorded change is committed in the change's Logbook volume with this message:

```text
📝 docs(logbook): approve <change-id> <documents>
```

An unrecorded change is approved in its documents' frontmatter, without a commit (ADR 0001).

### II. Delegate only on direct request

The Bridge delegates or resumes a change only when the change owner directly asks for it in the current session, or when the change owner has queued it. Queuing is the change owner's direct request. In both cases, `spec.md`, `plan.md`, and `tasks.md` must be approved, every prerequisite must be done, and the Bridge must have claimed the change for its machine first (ADR 0009). It never infers the request from an earlier one.

### III. Other modules stay optional

The Bridge works without the Logbook, Charts, and the Library. Without the Logbook, it offers an unrecorded change (ADR 0001).

It reaches another module only through that module's commands, with text in and out: arguments, standard input, and `--json`. No file path into another module's store crosses between them. Today the commands run as npm scripts with `-s`; the transport may change, the contract does not (ADR 0006). It reads and writes no other module's files and makes no commits in another module's repositories.

This binds the workflow, not development. When another module is the target repository of a change, the Bridge agent reads its source like that of any target repository.

As a workflow module, it resolves IDs through Charts when it writes them (ADR 0002).

### IV. The Bridge stays within its responsibilities

The Bridge is responsible for:

- Clarifying a change with the change owner and drafting its specification, plan, and task list.
- Recording the change owner's approvals in the Logbook, or in the frontmatter of an unrecorded change.
- Delegating an approved change to an implementation agent, and resuming it. The implementation agent pushes its branch and opens a draft merge request once its checks pass and no code review finding is open.
- Recording a recorded change's remote, branch, and merge request in the Logbook, and marking it done when its merge request is merged and its plan and task list are approved, without a command from the change owner. `bridge watch` does this. To find the merge request, it contacts the target repository's host only through `gh` or `glab` (ADR 0010).
- Showing recorded and unrecorded changes in a read-only viewer, which may start and stop the watcher on its machine and show its log, but writes nothing itself (ADR 0012).
- Keeping the overview of all Nautilus modules.

The Bridge is not responsible for:

- Storing specifications, plans, and task lists, or defining their format. The Logbook does both. The Bridge keeps unrecorded changes only in the temporary folder, and their section lists follow the Logbook's templates.
- The system catalog, which is Charts, or storing knowledge, which is the Library.
- Contacting a ticket tracker. A ticket is only an optional reference on a change (ADR 0003).
- Reviewing code. The implementation agent reviews its own branch.
- Merging, approving, or marking a merge request ready. The change owner does this on the host.

Work that belongs to another module goes to that module.

### V. The target repository's constitution comes first

When the target repository has a `CONSTITUTION.md`, the Bridge checks the specification and plan against it, and the delegation tells the implementation agent to follow it. A conflict with it does not stop the work: the implementation agent adapts the change within the plan deviation limits, or else the work waits for the change owner. The Bridge never changes a target repository's constitution as a side effect of another change.

## Governance

- This file is the only source of the Bridge's mandatory rules. Other documents and skills link to a rule instead of copying it.
- A rule that comes from an architecture decision names its ADR. The ADR keeps the reasons and the rejected options.
- Change these rules only through the `update-constitution` skill and with the repository owner's explicit approval. That skill sets the version and adds a Sync Impact Report at the top of this file.
