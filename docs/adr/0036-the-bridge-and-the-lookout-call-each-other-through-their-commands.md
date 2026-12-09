---
status: accepted
---

# The Bridge and the Lookout call each other through their commands

The Bridge and the Lookout depend on each other in both directions, each only through the other's command and each optionally. The Lookout view's fix key runs `bridge specify <repo> --readiness`, which opens a specify session (constitution rule II), and `bridge-specify` runs `lookout suggest <repo> --json` for readiness requests, to read the failed checks, fix hints, and repository facts. Fixing a repository the Lookout flags otherwise means starting an agent by hand and retyping what the Lookout already knows. The change owner accepted the two-way dependency on 2026-11-27. Each side stays optional: the Bridge finds `lookout` on `PATH` or through `NAUTILUS_LOOKOUT`, checks `^1.2`, and continues with a "Lookout not available" alert when it is missing or too old (constitution rule I); the Lookout's fix key loses only itself without `bridge`.

## Considered options

- **The Lookout only copies a prompt for the change owner to paste.** Rejected: the change owner still starts an agent by hand in the right place, which this change removes.
- **The Bridge never calls the Lookout; the Lookout puts its findings into the request.** Rejected: the request becomes long and the Lookout must know how `bridge-specify` reads it, while `lookout suggest` already gives the findings as JSON.
- **A shared library or package that both modules import.** Rejected: modules reach each other only through their commands (ADR 0006, ADR 0023), and a shared package would couple their releases.
- **A Bridge-only readiness fix flow.** Rejected: readiness left the Bridge for the Lookout (ADR 0035), and a Bridge flow would check readiness again.

## Consequences

- `bridge specify` and `lookout suggest` are contracts between the two modules; a breaking change in either needs a major version increase and a change in the other.
- If either module removes its command, the other loses only this feature, through its version check and "not available" alert.
- The Bridge itself never runs `lookout`; only the `bridge-specify` skill does, for readiness requests.

## Notes

- **2026-12-03:** Since NBR-0111, the Bridge checks Lookout `^2.0` instead of the range above, because Lookout 2.0 changed `lookout suggest`. The decision above is unchanged.
