<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="../brand/nautilus/lockup-dark.svg">
    <img src="../brand/nautilus/lockup.svg" alt="Nautilus" height="120">
  </picture>
</p>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="../brand/modules/charts/logo-dark.svg">
    <img src="../brand/modules/charts/logo.svg" alt="Nautilus charts" height="64">
  </picture>
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="../brand/modules/logbook/logo-dark.svg">
    <img src="../brand/modules/logbook/logo.svg" alt="Nautilus logbook" height="64">
  </picture>
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="../brand/modules/library/logo-dark.svg">
    <img src="../brand/modules/library/logo.svg" alt="Nautilus library" height="64">
  </picture>
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="../brand/modules/lookout/logo-dark.svg">
    <img src="../brand/modules/lookout/logo.svg" alt="Nautilus lookout" height="64">
  </picture>
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="../brand/logo-dark.svg">
    <img src="../brand/logo.svg" alt="Nautilus bridge" height="64">
  </picture>
</p>

# Overview for developers

The overview of all Nautilus modules, how they connect, and how a change moves through them is in [the guide's overview](../guide/overview.md). This document holds the principles and the toolchain that every module follows.

## Principles

- **The change owner approves.** Only the change owner approves documents, and each approval is committed with a fixed message, as [session rule I](../RULES.md#i-only-the-change-owner-approves) sets out.
- **Git is the record.** Documents and entries are plain files in Git. History replaces fingerprints, copies, and run records.
- **Save tokens.** One small file per entry, a one-line summary for every Library entry, compact one-line script output, `--json` for scripts, and `show --section` to read only what is needed.
- **Fixed vocabularies.** IDs are lowercase kebab-case and equal to the file name. Tags and statuses come from fixed lists that the checks enforce.
- **Small fixes, explicit changes.** Typos, wording that keeps the meaning, formatting, and broken links can be fixed without a new approval. Any other change to an approved document or entry sets it back to `draft`.
- **Agent-neutral.** Skills live in `.agents/skills/` and work with any coding agent.
- **One stack.** All tooling is TypeScript that Node 26 or later runs directly, checked with `tsc --noEmit` and `erasableSyntaxOnly`, and tested with `node:test`, with as few runtime dependencies as possible. See [Toolchain](#toolchain) for the shared versions.

## Toolchain

| Tool | Version |
| --- | --- |
| Node | `>=26` |
| `typescript` | `^7.0.2` |
| `@types/node` | `^26.6.6` |

Every Nautilus module with a `package.json` declares these versions. A toolchain change may start in any module, and the same change follows in every other module, as [ADR 0007](adr/0007-modules-stay-in-separate-repositories.md) requires.
