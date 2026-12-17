# Architecture decisions

This folder holds the Bridge's architecture decision records (ADRs). An ADR records that a decision was made and why. [CONSTITUTION.md](../../CONSTITUTION.md) holds the mandatory rules; a rule that comes from an ADR names it.

## When to write one

Write an ADR only when a decision is hard to reverse, would surprise a reader without context, and was a real trade-off between alternatives. Skip it when any of the three is missing.

## Format and numbering

Follow [the ADR format](../../.agents/skills/engineering/domain-modeling/ADR-FORMAT.md). Name the file `NNNN-<slug>.md`, with the next free four-digit number.

## Changing a decision

Do not rewrite an accepted ADR. Record a changed decision in a new ADR that names the one it replaces. In the same change, set the old ADR's `status:` to `superseded by ADR NNNN`, or to `partly superseded by ADR NNNN` when the new ADR replaces only part of it, and update its status in [Records](#records). The status is metadata, so it may change in an accepted ADR. Fixing typos and broken links is allowed.

When a changed decision affects a constitution rule, change the rule through the `update-constitution` skill and update its ADR reference in the same change.

## Records

Each ADR with its status, as its frontmatter holds it:

- [ADR 0001: Unrecorded changes live in $TMPDIR behind an explicit flag](0001-unrecorded-changes-in-tmpdir.md) (accepted)
- [ADR 0002: Only workflow modules call other modules](0002-only-workflow-modules-call-other-modules.md) (accepted)
- [ADR 0003: Change IDs use a repository key, not a ticket number](0003-change-ids-use-a-repository-key.md) (accepted)
- [ADR 0004: The change viewer lives in the Bridge](0004-the-change-viewer-lives-in-the-bridge.md) (partly superseded by ADR 0006)
- [ADR 0005: The agent opens the merge request, and the Bridge tracks it](0005-the-agent-opens-the-merge-request.md) (superseded by ADR 0010)
- [ADR 0006: Modules reach each other only through their commands](0006-modules-reach-each-other-only-through-their-commands.md) (partly superseded by ADR 0017 and ADR 0023)
- [ADR 0007: Nautilus modules stay in separate repositories](0007-modules-stay-in-separate-repositories.md) (partly superseded by ADR 0023)
- [ADR 0008: The Bridge is organized in stations](0008-the-bridge-is-organized-in-stations.md) (partly superseded by ADR 0013 and ADR 0020)
- [ADR 0009: A pushed Logbook commit claims a change](0009-a-pushed-logbook-commit-claims-a-change.md) (accepted)
- [ADR 0010: The watcher tracks merge requests and marks changes done](0010-the-watcher-tracks-merge-requests-and-marks-changes-done.md) (partly superseded by ADR 0012 and ADR 0022)
- [ADR 0011: The viewer renders Markdown and Mermaid with two dependencies](0011-the-viewer-renders-markdown-and-mermaid-with-two-dependencies.md) (partly superseded by ADR 0024)
- [ADR 0012: The viewer starts and stops the watcher](0012-the-viewer-starts-and-stops-the-watcher.md) (partly superseded by ADR 0015 and ADR 0021)
- [ADR 0013: The radio owns the watcher](0013-the-radio-owns-the-watcher.md) (superseded by ADR 0020)
- [ADR 0014: The Bridge applies the shared style at its boundaries](0014-the-bridge-applies-the-shared-style-at-its-boundaries.md) (accepted)
- [ADR 0015: The change owner turns the watcher on and off](0015-the-change-owner-turns-the-watcher-on-and-off.md) (partly superseded by ADR 0034)
- [ADR 0016: Commits and branches use the ticket as their scope](0016-commits-and-branches-use-the-ticket-as-their-scope.md) (accepted)
- [ADR 0017: Module commands are versioned commands on PATH](0017-module-commands-are-versioned-commands-on-path.md) (partly superseded by ADR 0023)
- [ADR 0018: Merge requests link the approved documents](0018-merge-requests-link-the-approved-documents.md) (accepted)
- [ADR 0019: Agent readiness lives in the Bridge and reads repositories through shallow clones](0019-agent-readiness-lives-in-the-bridge.md) (superseded by ADR 0035)
- [ADR 0020: The Conn owns the watcher](0020-the-conn-owns-the-watcher.md) (accepted)
- [ADR 0021: The watcher retries temporary errors](0021-the-watcher-retries-temporary-errors.md) (accepted)
- [ADR 0022: Review is a separate step, not the implementation agent's](0022-review-is-a-separate-step.md) (accepted)
- [ADR 0023: The module boundary serves encapsulation, partial installs, and tokens](0023-the-module-boundary-serves-encapsulation-partial-installs-and-tokens.md) (partly superseded by ADR 0045)
- [ADR 0024: The viewer draws with Ink](0024-the-viewer-draws-with-ink.md) (partly superseded by ADR 0025)
- [ADR 0025: The viewer uses its own palette](0025-the-viewer-uses-its-own-palette.md) (accepted)
- [ADR 0026: The change owner pauses the watcher's delegation](0026-the-change-owner-pauses-the-watchers-delegation.md) (accepted)
- [ADR 0027: The Bridge opens one review agent per review axis](0027-the-bridge-opens-one-review-agent-per-axis.md) (accepted)
- [ADR 0028: Specifying keeps its main context small](0028-specifying-keeps-its-main-context-small.md) (accepted)
- [ADR 0029: On herdr-core the Bridge creates its own worktrees](0029-on-herdr-core-the-bridge-creates-its-own-worktrees.md) (partly superseded by ADR 0031 and ADR 0032)
- [ADR 0030: On herdr-core each change gets its own herdr-app space](0030-on-herdr-core-each-change-gets-its-own-herdr-app-space.md) (accepted)
- [ADR 0031: Herdr is optional for herdr-core implementation](0031-herdr-is-optional-for-herdr-core-implementation.md) (superseded by ADR 0032)
- [ADR 0032: On herdr-core the Bridge opens a herdr-app repository space and never calls Herdr](0032-on-herdr-core-the-bridge-opens-a-herdr-app-repository-space-and-never-calls-herdr.md) (accepted)
- [ADR 0033: The onboard skill owns cloning a repository it brings into Charts](0033-the-onboard-skill-owns-cloning.md) (accepted)
- [ADR 0034: A stop command stops this machine's watcher](0034-a-stop-command-stops-this-machines-watcher.md) (accepted)
- [ADR 0035: Agent readiness moves to the Lookout](0035-agent-readiness-moves-to-the-lookout.md) (accepted)
- [ADR 0036: The Bridge and the Lookout call each other through their commands](0036-the-bridge-and-the-lookout-call-each-other-through-their-commands.md) (accepted)
- [ADR 0037: The watcher log follows the OpenTelemetry logs data model](0037-the-watcher-log-follows-the-opentelemetry-logs-data-model.md) (accepted)
- [ADR 0038: One-shot commands record failed module calls in a command log](0038-one-shot-commands-record-failed-module-calls.md) (accepted)
- [ADR 0039: Shared conventions are copied from the Bridge](0039-shared-conventions-are-copied-from-the-bridge.md) (partly superseded by ADR 0040)
- [ADR 0040: Module documentation is self-contained](0040-module-documentation-is-self-contained.md) (accepted)
- [ADR 0041: Oxlint's type-aware linting replaces ESLint](0041-oxlint-type-aware-linting-replaces-eslint.md) (accepted)
- [ADR 0042: The Bridge records Claude's repository trust in Claude's file](0042-the-bridge-records-claude-repository-trust-in-claudes-file.md) (partly superseded by ADR 0043)
- [ADR 0043: Agent sessions start on a deck](0043-agent-sessions-start-on-a-deck.md) (partly superseded by ADR 0046)
- [ADR 0044: Watcher settings are per-machine and live](0044-watcher-settings-are-per-machine-and-live.md) (accepted)
- [ADR 0045: The monorepo move waits for 1.0.0](0045-the-monorepo-move-waits-for-1-0-0.md) (accepted)
- [ADR 0046: The deck and the package carry only consumer material](0046-the-deck-and-the-package-carry-only-consumer-material.md) (accepted)
- [ADR 0047: The viewer changes watcher settings through the settings command](0047-the-viewer-changes-watcher-settings-through-the-settings-command.md) (accepted)
- [ADR 0048: A queued change targets the queuing machine](0048-a-queued-change-targets-the-queuing-machine.md) (accepted)
- [ADR 0049: The Bridge records Copilot's folder trust and starts implementation agents with all tools allowed](0049-the-bridge-records-copilot-trust-and-starts-implementation-agents-with-all-tools-allowed.md) (accepted)

## Follow-up tasks

- **ADR 0030** — Clarify that repository workspaces group worktree workspaces, while `herdr.space` remains a per-change terminal label. No change tracks this yet.
