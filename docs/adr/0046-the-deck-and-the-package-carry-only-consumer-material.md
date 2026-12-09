---
status: accepted
---

# The deck and the package carry only consumer material

The deck of ADR 0043 linked `docs`, `CONSTITUTION.md`, `src`, and every Bridge skill, so a change owner's agent sessions read decision records, development rules, source code, and development skills they never use. The package, which Homebrew installs from every file of the release, carried the same material. Now the deck is the consumer workspace: it links `guide/`, `templates/`, and only the `bridge-*` skills with `grilling` and `domain-modeling`, and holds a copy of `RULES.md`. The package lists in `package.json` only what the installed Bridge runs and the deck links: `bin/`, `src/`, `templates/`, `guide/`, `RULES.md`, the deck's skills, and the two scripts the Bridge runs. `npm run lint:package` and `npm run lint:links` keep both true. This partly supersedes ADR 0043, for the deck's links.

The session rules moved from `CONSTITUTION.md` into `RULES.md`: only the change owner approves, delegate only on direct request, and the target repository's constitution comes first. They govern every session wherever it starts, not the development of the Bridge, so the deck needs them and the constitution's other rules do not. `RULES.md` is their only source, so a copy cannot drift. The deck's copy has a Bridge block between two marker lines, which `bridge deck init` replaces, and a section below it for the change owner's own rules, which it keeps. Both files change only through `update-constitution`, and the constitution's version covers both.

## Considered options

- **A separate starter repository or template for the deck.** Rejected: it would have its own versions to keep in step with the Bridge.
- **A copy of the session rules in `RULES.md`, or one derived from marked constitution sections.** Rejected: a copy drifts, and a generator for three rules costs more than it saves.
- **A separate version for `RULES.md`.** Rejected: two numbers to keep in step.
- **Linking the whole `engineering` skill folder.** Rejected: in a checkout it holds the development skills too, so the deck makes a real folder with two links.
