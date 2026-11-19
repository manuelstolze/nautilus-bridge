---
status: accepted
---

# Only workflow modules call other modules

Record modules (Charts, the Logbook, and the Library) keep only their own data and know no other module. Only workflow modules (the Bridge, and later Sonar) call other modules. The Logbook and the Library therefore stop reading Charts to check IDs. Their `check` commands validate an ID's form only, and the Bridge resolves IDs through Charts when it writes them.

## Considered options

- **Keep the optional Charts checks in the Logbook and the Library.** Rejected: both modules depended on Charts' folder layout, repeated the same lookup, and gave different results depending on whether Charts was on the machine. `logbook check` also rejected repository IDs that the change owner chose when Charts had none.
- **Only the Bridge calls other modules.** Rejected: Sonar must store spike results in the Library. Routing that through the Bridge would decide part of Sonar's design too early.
- **A cross-module `bridge check`.** Not done now: IDs written by the Bridge are already resolved. Add it if hand-edited entries drift.

## Consequences

- An entry edited by hand can name an ID that Charts does not list. Nothing reports it.
- A misspelled ID in a Library entry only makes a search miss that entry.
- The overview's module diagram and dependency table must drop the links from the Logbook to Charts and from the Library to Charts.
