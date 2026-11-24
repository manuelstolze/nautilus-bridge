<!--
Sync Impact Report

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
-->

# nautilus-bridge Constitution

Version 7.0.0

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

It reaches another module only through that module's commands, with text in and out: arguments, standard input, and `--json`. No file path into another module's store crosses between them. Each module's command runs from `PATH`, and the Bridge checks a module's version before it relies on it (ADR 0006, ADR 0017). It reads and writes no other module's files and makes no commits in another module's repositories.

This binds the workflow, not development. When another module is the target repository of a change, the Bridge agent reads its source like that of any target repository.

As a workflow module, it resolves IDs through Charts when it writes them (ADR 0002).

### IV. The Bridge stays within its responsibilities

The Bridge is responsible for:

- Clarifying a change with the change owner and drafting its specification, plan, and task list.
- Recording the change owner's approvals in the Logbook, or in the frontmatter of an unrecorded change.
- Delegating an approved change to an implementation agent, and resuming it. The implementation agent pushes its branch and opens a draft merge request once its checks pass.
- Recording a recorded change's remote, branch, and merge request in the Logbook, and marking it done when its merge request is merged and its plan and task list are approved, without a command from the change owner. `bridge watch` does this. To find the merge request, it contacts the target repository's host only through `gh` or `glab` (ADR 0010).
- Showing recorded and unrecorded changes in a read-only viewer, which may start and stop the watcher on its machine, show its log, and show the last readiness result and start a readiness check, but writes nothing itself (ADR 0012, ADR 0019).
- Checking the agent readiness of every repository in Charts on its default branch, through a temporary shallow clone or a usable local checkout, without writing to it (ADR 0019).
- Keeping the overview of all Nautilus modules.

The Bridge is not responsible for:

- Storing specifications, plans, and task lists, or defining their format. The Logbook does both. The Bridge keeps unrecorded changes only in the temporary folder, and their section lists follow the Logbook's templates.
- The system catalog, which is Charts, or storing knowledge, which is the Library.
- Contacting a ticket tracker. A ticket is only an optional reference on a change (ADR 0003).
- Reviewing code.
- Merging, approving, or marking a merge request ready. The change owner does this on the host.

Work that belongs to another module goes to that module.

### V. The target repository's constitution comes first

When the target repository has a `CONSTITUTION.md`, the Bridge checks the specification and plan against it, and the delegation tells the implementation agent to follow it. A conflict with it does not stop the work: the implementation agent adapts the change within the plan deviation limits, or else the work waits for the change owner. The Bridge never changes a target repository's constitution as a side effect of another change.

## Governance

- This file is the only source of the Bridge's mandatory rules. Other documents and skills link to a rule instead of copying it.
- A rule that comes from an architecture decision names its ADR. The ADR keeps the reasons and the rejected options.
- Change these rules only through the `update-constitution` skill and with the repository owner's explicit approval. That skill sets the version and adds a Sync Impact Report at the top of this file.
