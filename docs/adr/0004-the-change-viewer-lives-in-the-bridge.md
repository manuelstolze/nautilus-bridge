---
status: partly superseded by ADR 0006
---

# The change viewer lives in the Bridge

There is one change viewer: `npm run bridge -- view`, in the Bridge. The Logbook is storage only: it gives other modules its data through `list`, `show`, `next`, and `check`, and has no viewer. The viewer lives in the Bridge because it shows unrecorded changes and will later start work, such as a specification or a delegation; ADR 0002 says only a workflow module may do this.

## Considered options

- **A Logbook viewer extended by the Bridge.** The Bridge would add `--include` and `--label`, then pass actions in or let the viewer pick an action and exit. Rejected: actions with status rules would need a protocol between the modules, and the logic would be split.
- **Two viewers, one in each module.** Rejected: this creates two tools, and fixes can drift apart.
- **A Logbook viewer for recorded changes only.** Rejected: unrecorded changes would be invisible, and the viewer could not start work.

## Consequences

- A machine with the Logbook but no Bridge has no viewer; `logbook list` and `show` remain.
- The viewer depends on the `logbook list --json` contract.
- The Herdr project `nautilus-bridge` (`HCF-0002`) opens the viewer.
- `NLO-0005` removes `logbook view`.
