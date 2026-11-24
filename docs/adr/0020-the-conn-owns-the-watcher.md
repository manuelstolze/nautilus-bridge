---
status: accepted
---

# The Conn owns the watcher

Replaces ADR 0013, which put the watcher into the radio, and takes up ADR 0008's planned watch station under a ship's name.

A new station, the Conn, owns the watcher: the poll loop, `bridge watch --once`, queued delegation, and the decisions to mark a change done and to clean it up. The radio only finds merge requests and reports their status. The helm creates and removes worktrees. The Conn may depend on the helm and the radio, and neither depends on the Conn.

ADR 0013 put the poll loop and queued delegation into the radio only because stations may not import each other. That made the radio broader than the host's state that ADR 0008 gave it. The Conn orders the helm and listens to the radio, so the dependency runs one way, and the radio and the helm keep one job each. The name fits: on a ship, the officer who has the conn gives the helm its orders.

## Considered options

- **Keep ADR 0013.** Rejected: the radio keeps deciding what to delegate, mark done, and clean up, which is more than reporting the host's state, and a later Radio room module would have to take the delegation with it.
- **Plain folders without stations.** Rejected: the watcher is a job a person on a ship would name, which is the test ADR 0008 sets for a station.
- **Pilot, Quartermaster, Ship's bell, or Crow's nest.** Rejected: a pilot guides a ship through one passage, a quartermaster keeps stores or steers, a ship's bell only marks time, and a crow's nest only looks out. None of them gives the helm its orders.
- **Captain.** Rejected: the captain decides, and under [constitution rule I](../../CONSTITUTION.md#i-only-the-change-owner-approves) only the change owner decides. The watcher carries out what the change owner has queued and approved.

## Consequences

- The import rules (`tests/shared/import-rules.test.ts`) allow the Conn to import the helm and the radio, and nothing else to import the Conn.
- `scripts/bridge.ts` no longer passes the helm's delegation into the watcher.
- A later Radio room module, as ADR 0008 considers, only reports the host's state. This settles ADR 0013's open consequence about the watcher's delegation part.
- A follow-up change builds the Conn: it moves `watch.ts`, `queued.ts`, and the done and cleanup decisions into it, moves worktree removal to the helm, and updates `docs/structure.md`, `docs/watch.md`, and the glossary's *Station* example. NBR-0062 is its prerequisite.
