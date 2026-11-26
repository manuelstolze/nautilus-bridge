---
status: partly superseded by ADR 0032
---

# Herdr is optional for herdr-core implementation

On 2026-11-26, the change owner reversed the NBR-0085 requirement that Herdr be available for herdr-core implementation delegation. When the `herdr` command is missing or its server is stopped, Bridge uses a Git worktree at the established path, reports that the worktree is not grouped, and continues. If Herdr answers but its version or workspace setup fails, delegation still stops before the claim. When Herdr is available, a later resume groups an ungrouped checkout under the repository workspace. Herdr TUI delegation and herdr-core review remain unchanged. This decision partly supersedes ADR 0029.
