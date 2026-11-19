---
status: accepted
---

# A pushed Logbook commit claims a change

The change owner runs a watcher on each of their machines, and every watcher can delegate the same queued change. Before a watcher starts an implementation agent, it claims the change: it records its machine's name and the branch in `spec.md` through the Logbook's commands, and pushes `changes/`. It starts the agent only when that push succeeds. When the push is rejected because another machine's claim got there first, or when the remote cannot be reached, it starts nothing and logs why. The Logbook's remote is the one place every machine already shares, so it decides which machine gets the change, and no new service or host feature is needed. `bridge delegate`, the fallback for delegating by hand, claims a change the same way.

## Considered options

- **One watcher for all machines.** Rejected: delegation needs a local Herdr worktree on the machine that runs the agent, and the change owner works on several machines.
- **A lock on the target repository's host, such as a pushed branch or a label.** Rejected: the claim is a fact about the change, which the Logbook records, and it would tie claiming to `gh` and `glab` and to each host's behaviour (ADR 0005).
- **The `remote` and `branch` fields alone.** Rejected: two machines write the same values, so Git sees two identical edits, the rebase succeeds, and both machines start an agent. The machine's name makes the two claims conflict.
- **A claim committed locally and pushed later.** Rejected: until the push, no other machine can see the claim, so two agents can run the same change.
- **Claims that expire.** Rejected: a slow agent on a live machine would lose its change to a second agent on the same branch. Only the change owner releases a claim, and the watcher logs claims that stay without a merge request for long.

## Consequences

- The Logbook gets a claim field and a way for the change owner to release a claim.
- Watchers write `spec.md` only through the Logbook's commands, which pull before they write and push after they commit. The current direct writes by `delegate` and `merge-request` never push, and they move to those commands.
- A watcher without access to the Logbook's remote cannot delegate. It still follows merge requests and cleans up its own worktrees.
- A machine that claims a change and never comes back leaves the claim in place until the change owner releases it.
- A Logbook without a remote has no other machines, so a local commit is the claim.
