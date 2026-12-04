---
status: accepted
---

# Module documentation is self-contained

A reader, person or agent, may have access to only one Nautilus repository, and [ADR 0023](0023-the-module-boundary-serves-encapsulation-partial-installs-and-tokens.md) allows partial installs, so a module must carry everything its documentation needs. The Bridge's documentation therefore never mentions another Nautilus module's documentation: no link to it, no file path into another module, source paths included, no plain-text ADR citation such as "Logbook ADR 0004", and no pointer to another module's README, glossary, skills, or other documents. The Bridge restates in its own words what it needs. It may name another module, its commands, and its skills, because commands are the module interface and a skill name is how an agent loads a skill, and it may link to a repository's root. The constitution makes this a rule, and each module adopts the same rule in its own change.

This partly supersedes [ADR 0039](0039-shared-conventions-are-copied-from-the-bridge.md). The modules still copy `docs/conventions.md` and `.agents/skills/engineering/` instead of linking to them, but the Bridge is no longer their source: each module owns its copy, a shared change may start in any module, and the same change follows in every other module in that module's own change. A "change it in the Bridge first" line would itself name another module's document.

The rule applies from now on. Existing ADRs and constitution history entries are records and stay as written, and Logbook change documents are out of its scope, because they describe a target repository and name its files by necessity. No automated check enforces the rule; review does, and copies that drift are fixed by hand.

## Considered options

- **Forbid any mention of another module's documentation, and restate instead (chosen).** Every module stands alone; the cost is restated text that can drift.
- **Forbid only links and paths.** Rejected: a plain-text citation still sends the reader to a document they may not have.
- **Verbatim copies with a source line.** Rejected: the source line names another module's document, and a copy kept verbatim cannot fit the module's own words.
- **An automated check for links, paths, and phrases.** Rejected by the change owner: the rule is checked in review, and a phrase check would be brittle.
