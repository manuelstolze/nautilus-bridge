<!--
Sync Impact Report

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
-->

# nautilus-bridge Constitution

Version 10.0.0

These are the mandatory rules for the Bridge, together with the session rules in [RULES.md](RULES.md). They bind every change to this repository and every agent that runs its skills. Other guidance in this repository links to these rules instead of repeating them. Other conventions, such as branch names, commit messages, and checks, are in [CONTRIBUTING.md](CONTRIBUTING.md). The shared skill layout and command-line contract are in the shared conventions that [rule III](#iii-every-change-follows-the-shared-conventions) binds every change to.

## Rules

### I. Other modules stay optional

The Bridge works without the Logbook, Charts, the Library, and the Lookout. Without the Logbook, it offers an unrecorded change (ADR 0001).

It reaches another module only through that module's commands, with text in and out: arguments, standard input, and `--json`. No file path into another module's store crosses between them. Each module's command runs from `PATH`, and the Bridge checks a module's version before it relies on it (ADR 0006, ADR 0017). It reads and writes no other module's files and makes no commits in another module's repositories.

This binds the workflow, not development. When another module is the target repository of a change, the Bridge agent reads its source like that of any target repository.

As a workflow module, it resolves IDs through Charts when it writes them (ADR 0002).

### II. The Bridge stays within its responsibilities

The Bridge is responsible for:

- Clarifying a change with the change owner and drafting its specification, plan, and task list.
- Opening an agent session that specifies a change, when the change owner asks for it directly or through the Lookout view. The session only clarifies and drafts; approval stays with the change owner (session rule I).
- Recording the change owner's approvals in the Logbook, or in the frontmatter of an unrecorded change.
- Delegating an approved change to an implementation agent, and resuming it. The implementation agent pushes its branch and opens a draft merge request once its checks pass.
- Recording a recorded change's remote, branch, and merge request in the Logbook, and marking it done when its merge request is merged and its plan and task list are approved, without a command from the change owner. `bridge watch` does this. To find the merge request, it contacts the target repository's host only through `gh` or `glab` (ADR 0010).
- Showing recorded and unrecorded changes in a read-only viewer, which may start and stop the watcher on its machine, show its log, and pause and resume the watcher's delegation on its machine, but writes nothing itself (ADR 0012, ADR 0026).
- Cloning a target repository to a local path that the change owner confirmed, while onboarding it into Charts, and keeping that clone (ADR 0033).
- Starting an advisory, local review of a delegated change when the change owner asks for it, with read-only review agents. The review never approves, marks ready, or merges a merge request, and the change owner still checks every merge request (ADR 0022, ADR 0027).
- Setting up the deck, the folder where Nautilus agent sessions start, with the session rules, the guide, the templates, and the workflow skills, when the change owner asks for it (ADR 0043, ADR 0046).
- Keeping the overview of all Nautilus modules.
- Moving data between modules through their commands when a responsibility moves from one module to another, such as the repository-key migration.

The Bridge is not responsible for:

- Storing specifications, plans, and task lists, or defining their format. The Logbook does both. The Bridge keeps unrecorded changes only in the temporary folder, and their documents have the same sections that `logbook new` creates.
- The system catalog, which is Charts, or storing knowledge, which is the Library.
- Contacting a ticket tracker. A ticket is only an optional reference on a change (ADR 0003).
- Merging, approving, or marking a merge request ready. The change owner does this on the host.
- Checking repositories' agent readiness. The Lookout does this (ADR 0035).

Work that belongs to another module goes to that module.

### III. Every change follows the shared conventions

Every change to this repository follows the [shared Nautilus conventions](docs/conventions.md): the skill layout and the command-line contract. Each module owns its copy of `docs/conventions.md`. A change that departs from them changes this module's own `docs/conventions.md`, and the same change follows in every other module's copy in that module's own change; such a change may start in any module (ADR 0039, ADR 0040). The conventions' content stays in that document; this rule holds only the obligation.

### IV. The documentation is self-contained

The Bridge's documentation never mentions another Nautilus module's documentation. This covers links, file paths into another module, source paths included, plain-text citations of another module's ADRs by name or number, and pointers to another module's README, glossary, skills, or other documents. The Bridge restates in its own words what it needs. It may name another module, its commands, and its skills, and may link to a repository's root (ADR 0040).

Existing ADRs and the entries in `docs/constitution-history.md` stay as written. Logbook change documents are not covered.

## Governance

- The Bridge's mandatory rules live in two files: this constitution, for development, and [RULES.md](RULES.md), the session rules that every agent session follows. Development follows both. Both change only through the `update-constitution` skill and with the module owner's explicit approval, and this file's version covers both.
- Each rule is written once. Other documents and skills link to a rule instead of copying it.
- A rule that comes from an architecture decision names its ADR. The ADR keeps the reasons and the rejected options.
- That skill sets the version and adds a Sync Impact Report at the top of this file.
