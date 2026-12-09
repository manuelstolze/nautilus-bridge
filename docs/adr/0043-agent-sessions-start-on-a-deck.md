---
status: partly superseded by ADR 0046
---

# Agent sessions start on a deck

Every Nautilus agent session started in the Bridge checkout, because that is where a harness finds the Bridge's `AGENTS.md`, its workflow skills, and the documents they link to. A packaged install, such as through Homebrew, has no checkout, and its folder changes with every version. So `bridge deck init [path]` sets up a **deck**, `~/nautilus` by default, and `bridge specify` starts its sessions there. The deck is not called a workspace, because Herdr has workspaces, nor Nautilus home, which clashes with `NAUTILUS_HOME`.

The deck mirrors the Bridge's layout, so every relative path in the workflow skills works without changing their text:

- `docs`, `CONSTITUTION.md`, and `src` are each one link into the Bridge.
- `.agents/skills/` and `.claude/skills/` are real folders with one link per top-level entry of the Bridge's folder of the same name. Other modules' skills may be linked next to them. `bridge deck init` never changes an entry there that does not point into a Bridge folder.
- `AGENTS.md`, `CLAUDE.md`, and `.claude/settings.json` come from templates and are the change owner's to edit; only `--force` replaces them.

The links point at `NAUTILUS_BRIDGE_ROOT` when it names an existing absolute folder, and otherwise at the running Bridge's real folder. A package sets the variable to its stable path, so the links survive upgrades.

`bridge deck init` records Claude's trust for the deck's own real path, whatever the `trustRepository` setting, because the change owner asked for a place where sessions start; with the setting on, `bridge specify` records it again before Claude starts. This replaces the parts of [ADR 0042](0042-the-bridge-records-claude-repository-trust-in-claudes-file.md) that allow a write without the setting only for `bridge trust` and only for a main checkout.

## Considered options

- **Whole links for the skill folders.** Rejected: nothing else could be added to them, and a packaged install folder is read-only.
- **Rewrite the skills to be self-contained.** Rejected: a large rewrite, and the copies would drift.
- **Start sessions in the installed Bridge folder.** Rejected: the rules for developing the Bridge would apply, and nothing there is the change owner's own.
- **Always link the running Bridge's real folder.** Rejected: every upgrade would break the links.
- **Fall back to the Bridge folder when no deck is set.** Rejected: the change owner wants one place for sessions, so `bridge specify` refuses with `deck-missing`.
