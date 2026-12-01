---
status: superseded by ADR 0035
---

# Agent readiness lives in the Bridge and reads repositories through shallow clones

Agent readiness belongs in the Bridge's `lookout` station, not in Charts, because Charts must not read other modules' files, contact remotes, or take on this responsibility. The Bridge reads each remote repository's default branch through a temporary shallow Git clone; when an entry has no remote, it reads the default-branch ref from a usable local checkout without changing it. The viewer may show the last result and start a check.

## Considered options

- **Charts.** Rejected because its rules II–IV forbid reading other modules' files, contacting remotes, and taking on this responsibility.
- **`gh` or `glab` APIs.** Rejected because they need separate code paths and tokens.
- **`git archive --remote`.** Rejected because GitHub does not support it.
- **Local checkouts for every repository.** Rejected because they can be stale or have a different branch checked out.
