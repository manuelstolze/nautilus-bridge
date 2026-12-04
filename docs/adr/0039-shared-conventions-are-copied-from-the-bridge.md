---
status: accepted
---

# Shared conventions are copied from the Bridge

The implementation standards that every Nautilus module follows, namely the toolchain, repository files, checks and testing, skill layout, and the command-line contract, live in one document, [docs/conventions.md](../conventions.md), in the Bridge. Each other module copies it unchanged in its own change, and a change to it starts in the Bridge. The modules copy it instead of linking to it, because a reader, person or agent, may have access to only one repository, and [ADR 0023](0023-the-module-boundary-serves-encapsulation-partial-installs-and-tokens.md) allows partial installs: a module must carry its own rules. Each module's constitution binds every change to its copy by reference, so the details change without a constitution change in five modules.

Branch, commit, and version rules stay in each module's `CONTRIBUTING.md`, aligned to the same rules across the modules: how to branch, commit, and release is part of contributing to a repository, while how to build and test is an implementation standard.

Drift between the copies, and between the aligned `CONTRIBUTING.md` rules, is checked by hand at each Bridge change to them; no automated check compares them.

## Considered options

- **Copy the implementation standards from the Bridge (chosen).** Every module has its rules on its own; the cost is drift, checked by hand.
- **Link from each module to the Bridge.** Rejected: a broken or unreachable link leaves a module without its rules.
- **Keep everything in each module's `CONTRIBUTING.md`.** Rejected: the copies already differ in check order, test glob, and repository files.
- **Put branch, commit, and version rules into `docs/conventions.md` too.** Rejected by the change owner: they belong to contributing to a repository, not to building it. The first version of this change did this.
- **Put the conventions into each constitution.** Rejected: every toolchain or contract change would need `update-constitution` in five modules.
- **A CI check for drift.** Rejected for now: the copies change rarely, and the check would reach across repositories.
