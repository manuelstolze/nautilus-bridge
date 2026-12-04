---
status: partly superseded by ADR 0040
---

# Shared conventions are copied from the Bridge

The conventions that the Nautilus modules rely on from each other, the skill layout and the command-line contract, live in one document, [docs/conventions.md](../conventions.md), in the Bridge. Each other module copies it unchanged in its own change, and a change to it starts in the Bridge. The modules copy it instead of linking to it, because a reader, person or agent, may have access to only one repository, and [ADR 0023](0023-the-module-boundary-serves-encapsulation-partial-installs-and-tokens.md) allows partial installs: a module must carry its own rules. Each module's constitution binds every change to its copy by reference, so the details change without a constitution change in five modules.

All other contributing rules, namely branches, commits, versions, the toolchain link, repository files, and checks and testing, stay in each module's `CONTRIBUTING.md`, aligned to the same rules across the modules. How to contribute to and check a repository belongs to its `CONTRIBUTING.md`; the shared document keeps only what the modules rely on from each other. The toolchain table stays in the Bridge's [overview](../overview.md#toolchain), where the modules already link.

Drift between the copies of `docs/conventions.md`, and between the aligned `CONTRIBUTING.md` rules, is checked by hand at each Bridge change to them; no automated check compares them.

## Considered options

- **Copy the contract and skill layout from the Bridge (chosen).** Every module has them on its own; the cost is drift, checked by hand.
- **Link from each module to the Bridge.** Rejected: a broken or unreachable link leaves a module without its rules.
- **All shared rules in `docs/conventions.md`, branches, commits, and versions included.** Rejected by the change owner: they belong to contributing to a repository. The first version of this change did this.
- **All implementation standards in `docs/conventions.md`: the toolchain, repository files, and checks and testing as well.** Rejected by the change owner: how a repository is built and checked also belongs to its `CONTRIBUTING.md`. The second version of this change did this.
- **Put the conventions into each constitution.** Rejected: every contract change would need `update-constitution` in five modules.
- **A CI check for drift.** Rejected for now: the copies change rarely, and the check would reach across repositories.
