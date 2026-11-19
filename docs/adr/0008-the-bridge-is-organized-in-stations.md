---
status: partly superseded by ADR 0013
---

# The Bridge is organized in stations

Partly superseded: `bridge merge-request` is replaced by `bridge watch --once` (NBR-0042).

The Bridge stays one workflow module. Delegation, the watcher, and merge request tracking stay in it, because giving orders and keeping watch are the bridge's job, and the watcher delegates queued changes itself. Inside, the Bridge is split into stations, each with its own folder and named after a station on a ship's bridge:

| Station | Responsible for |
| --- | --- |
| Chart table | Clarifying a change, drafting its specification, plan, and task list, and recording approvals |
| Helm | Delegating an approved change and resuming it |
| Watch | Queued changes, their prerequisites, and delegating them when they are ready |
| Radio | The target repository's host: finding merge requests, their status, and marking a change done |
| Viewer | Showing recorded and unrecorded changes |

The chart table never calls the helm or the watch. They meet only at an approved change in the Logbook, or at an unrecorded change's folder. This keeps the change owner's approvals apart from the parts that will run on their own, so relaxing rules II and V for the target workflow does not touch how approvals work.

Record modules (Charts, the Logbook, and the Library) have no stations. Each has one job, keeping its own data, so each is split into layers instead: domain, adapters, and commands. A part gets a station name only when it is a job a person on a ship would name; when no good name fits, it is a folder.

## Considered options

- **Split delegation, the watcher, and merge request tracking into a second workflow module, the Helm.** Rejected: the helm is a station on the bridge, not a separate part of the ship, so the name says it belongs inside the Bridge.
- **The same split, named the Engine room.** Rejected: delegation is giving orders, which is the bridge's job, not the engine room's. Without delegation and the watcher, only merge request tracking would be left, which is too small for a module.
- **Stations in every module.** Rejected: record modules have one job each, and naming their layers after the ship would put the metaphor ahead of the design.
- **No inner structure in the Bridge.** Rejected: the watcher and the target workflow would grow the Bridge's delegation side, and nothing would keep it apart from the approval side.

## Consequences

- The Bridge's commands keep their names (`bridge delegate`, `bridge watch`, `bridge merge-request`), and change IDs keep the `NBR` repository key.
- The watcher, when it is built, goes into the watch station.
- The radio is the first candidate for a module of its own, a Radio room, if host support grows, for example for CI status or review comments. It would report the host's state and decide nothing.
- A future Sonar is a workflow module and gets its own stations.
- A follow-up Bridge change moves the existing code into station folders. `docs/structure.md` and the overview describe the stations once it lands.
