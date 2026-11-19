---
status: accepted
---

# The Bridge applies the shared style at its boundaries

Charts, the Library, and the Logbook adopted lean hexagonal architecture in their ADR 0001 ([Charts](https://github.com/manuelstolze/nautilus-charts/blob/main/docs/adr/0001-hexagonal-architecture.md), [the Library](https://github.com/manuelstolze/nautilus-library/blob/main/docs/adr/0001-hexagonal-architecture.md), [the Logbook](https://github.com/manuelstolze/nautilus-logbook/blob/main/docs/adr/0001-hexagonal-architecture.md)): the core does no I/O, ports exist only at real boundaries, code is organised per command, and each script has one composition root. Those ADRs expected the Bridge to follow, but it never did.

The Bridge applies the style at its boundaries to other modules and tools. Each boundary is one interface that the code depends on, with an in-memory fake in the tests:

- the one Logbook interface, `Logbook` in `src/shared/logbook.ts`, with `tests/shared/in-memory-logbook.ts`;
- the command `Runner` in `src/shared/types.ts`, which runs `git`, `gh`, `glab`, `herdr`, and the other modules' commands, with fake runners in the tests;
- the `AgentPane` in `src/stations/helm/agent-pane.ts`, the only helm code that runs `herdr`, with `tests/stations/helm/in-memory-herdr.ts` and a fake agent pane;
- injected dependencies such as `WatchDependencies` in `src/stations/radio/watch.ts` and `QueueDependencies` in `src/stations/helm/queue.ts`.

Stations ([ADR 0008](0008-the-bridge-is-organized-in-stations.md)) take the place of the `domain`, `commands`, and `adapters` folders, and `scripts/bridge.ts` wires each command. The Bridge has no rule that its core does no I/O. Whether the Bridge is restructured into the full style stays open for a later decision.

This ADR replaces the working paper `architecture-styles.md`, which decided the style for every module outside any repository.

## Considered options

- **Full adoption now.** Rejected: it would restructure every station into `domain`, `commands`, and `adapters` folders and add a no-I/O rule, with no change in behavior. The boundaries that the style is for, testing workflows that interleave I/O, already have interfaces and fakes.
- **An exemption for workflow modules.** Rejected: it would leave the boundaries undecided, so new code could call other modules and tools directly again, and the shared rules that cross modules would have no shape in the Bridge.

## Consequences

- New code that reaches another module or tool goes through one of these interfaces, or a new one with its own in-memory fake.
- Charts, the Library, and the Logbook point their ADR 0001 to this ADR in their own changes.
- A later decision on a full restructure gets its own ADR and partly supersedes this one.
