---
status: superseded by ADR 0010
---

Superseded by ADR 0010

# The agent opens the merge request, and the Bridge tracks it

The implementation agent pushes its branch and opens a draft merge request as its last step, once every check passes and no code review finding is open. `bridge delegate` records the target repository's `origin` remote and the branch in `spec.md`. `bridge merge-request` finds the merge request on the host by that branch, with `gh` for `github.com` and `glab` for every other host, and stores a snapshot of its link and status in the Logbook. When the change owner runs it after the merge, it marks the change `done`. The Logbook stays storage only and contacts no host (ADR 0002).

## Considered options

- **A draft merge request at delegation.** Rejected: the merge request would exist before any commit, and a delegation that stops early would leave an empty one behind.
- **The agent reports the link to a Bridge command.** Rejected: the agent would need to call the Bridge, and a lost or wrong report would leave the Logbook wrong. The branch recorded at delegation finds the merge request without the agent.
- **Live status only.** Rejected: the viewer and `logbook list` would need the host for every row, and the Logbook would hold no record of the merge.
- **An automatic refresh, for example from the viewer or a schedule.** Rejected: running the refresh is the change owner's confirmation that the change is `done`, and the viewer stays read-only.

## Consequences

- The agent pushes, a new outward-facing action. The gate and the draft state limit it, but CI on the host may run on every push.
- `gh` and `glab` must be installed and logged in for the agent and for the change owner. GitHub Enterprise and other hosts are not supported.
- A change delegated before this decision has no recorded branch, so `bridge merge-request` skips it until the change owner delegates it again or records `remote` and `branch` by hand.
- A closed merge request is only recorded. It does not set a change to `abandoned`.
- Constitution rule IV names this decision.
