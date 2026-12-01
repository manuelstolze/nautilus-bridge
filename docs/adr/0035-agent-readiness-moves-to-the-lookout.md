---
status: accepted
---

# Agent readiness moves to the Lookout

Supersedes ADR 0019. Agent readiness leaves the Bridge for its own module, the Lookout, with the `lookout` command and its own repository. The Lookout checks and shows the agent readiness of repositories in Charts, and the Bridge removes `bridge readiness`, its `lookout` station, the saved report, and the viewer's readiness screen in one change, without a forwarding command. We split it now for three reasons: a user can install readiness without the specification workflow, and the reverse (ADR 0023); the Bridge stays the specification workflow only; and readiness is planned to grow, with configurable checks, fix suggestions, and automatic fixes, which would widen the Bridge further. The Lookout keeps ADR 0019's way of reading repositories through temporary shallow clones.

## Considered options

- **Keep it as a Bridge station.** Rejected: every user of readiness would install the whole workflow, and the planned growth would land in the Bridge.
- **Split it at the monorepo move (ADR 0023).** Rejected: the planned growth would land in the Bridge until then.
- **Charts.** Rejected for the reasons in ADR 0019: Charts reads no other module's files, contacts no remotes, and does not take on this responsibility.
- **The Bridge viewer keeps the readiness screen.** Rejected: two screens of the same report would drift, and `lookout view` shows it.

## Consequences

- `bridge readiness` is gone, a breaking change, so the Bridge's version goes to 3.0.0.
- The Bridge's old `readiness.json` stays on users' machines and is no longer read.
