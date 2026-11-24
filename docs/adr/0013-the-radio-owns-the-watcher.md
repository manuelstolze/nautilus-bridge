---
status: superseded by ADR 0020
---

# The radio owns the watcher

Partly supersedes ADR 0008, which gave queued changes and their delegation to a watch station that would be built with the watcher.

The watcher, including queued delegation, belongs to the radio station. The Bridge has four stations: chart table, helm, radio, and viewer. There is no watch station.

The watcher is one poll loop in `src/stations/radio/watch.ts`. Each poll runs the merge request refresh, the cleanup, and the queued delegation, in that order, and the later steps use what the earlier ones found: a change marked done by the refresh is cleaned up in the same poll and no longer counts toward the changes this machine holds when queued changes are delegated. Stations do not import each other (`tests/shared/import-rules.test.ts`), so a watch station could not share the loop with the radio. `src/stations/radio/queued.ts` therefore holds the queued delegation next to the loop, and `scripts/bridge.ts` passes the helm's delegation into the watcher as a dependency.

## Considered options

- **Move `queued.ts` into a watch station.** Rejected: the poll loop would then span two stations, which may not import each other, and the order of refresh, cleanup, and delegation within one poll would have to be wired through `scripts/bridge.ts`.

## Consequences

- `docs/structure.md` lists four stations, with the radio holding `watch`, `watch --once`, cleanup, and queued delegation.
- The radio station is broader than the host's state that ADR 0008 described. If the radio becomes a module of its own, as ADR 0008 considers, the watcher's delegation part needs its own decision.
