---
status: accepted
---

# The monorepo move waits for 1.0.0

On 2026-12-09, the module repositories became public while the modules remained at 0.x; this decision partly supersedes ADR 0023. The modules will move into one monorepo with 1.0.0, Nautilus's public release; until then, they remain separate repositories and keep their version checks, `requires`, and the tap's compatibility check. We reject the alternative to move now, at the first public repository, because the modules remain at 0.x and the move is set for the public 1.0.0 release.
