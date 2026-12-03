---
status: accepted
---

# Change IDs use a repository key, not a ticket number

A recorded change is identified by a change ID such as `NBR-0001`: a repository key followed by a number that the Logbook counts per repository. The ID is unique across the Logbook, so it can stand alone in chat, commits, and branches. The change folder carries it as `<repository-id>/<change-id>-<slug>/`, so the Logbook resolves a change ID from its own data without asking Charts (ADR 0002). Charts records each repository's key; without Charts, the change owner chooses it.

A repository key has 3 to 5 characters: an uppercase letter followed by 2 to 4 uppercase letters or digits. Three characters are preferred; a key has 4 or 5 only when no fitting 3-character key is free. An agent may suggest a key built from the repository name, for example `NBR` for `nautilus-bridge`, and the suggestion is used only after the change owner confirms it. The Nautilus modules use `NBR` (Bridge), `NCH` (Charts), `NLO` (Logbook), `NLI` (Library), and `NSO` (Sonar). A ticket ID is only an optional reference on the change.

## Considered options

- **Two-letter module keys (NB, NC, NL, …).** Rejected: the Logbook and the Library both start with L, and only Nautilus modules would be covered.
- **The ticket ID as the change ID (for example `TKT-123`).** Rejected: work without a ticket shares `TKT-00`, so many changes would have the same ID; the number comes from outside the Logbook; and the Logbook would need a second numbering scheme.
- **The key only in Charts, with folders unchanged.** Rejected: the Logbook could not resolve a change ID without calling Charts.

## Consequences

- The existing change folders are renamed once to the new form. Old commit messages keep their old IDs.
- A repository that uses ticket IDs can record a change ID and a ticket ID, for example `NBR-0042` and `TKT-123`. Branches and commits follow the target repository's rules, so they can still carry the ticket.
- Unrecorded changes keep `<repository-id>/<slug>`.
- A key stays short and readable, and the change owner need not invent one: an agent suggests a free one from the repository name, but only the change owner's confirmation makes it usable. A key of 2 or 6 characters, such as an old Charts entry, is reported and must be replaced in Charts.
- The Logbook does not call a ticket tracker. It checks only the form of a ticket reference.
