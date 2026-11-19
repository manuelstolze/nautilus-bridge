---
status: accepted
---

# Merge requests link the approved documents

A merge request that a delegation opens for a recorded change ends with a `## Nautilus` section that names the change ID and links its specification, plan, and task list on the Logbook volume's remote. The links are permalinks to the volume commit after the claim (ADR 0009), so a reviewer sees the documents exactly as they were approved, even after later edits. The Bridge builds the links at delegation from `remote_location` in `logbook show --json`, which keeps the Logbook reached only through its commands (ADR 0006); the agent pastes them unchanged. A change without a volume remote, or a Logbook without the field, gets no section, and a volume remote of unknown form gets a warning instead.

## Considered options

- **The document text in the body.** Rejected: the documents are long, the body would repeat the Logbook, and the copy could drift from the approved version without anyone noticing.
- **Links to the volume's default branch.** Rejected: the documents can change or move after the merge request opens, so the links would no longer show what was approved or might break.
- **Links built by the agent.** Rejected: the agent would have to read the Logbook's storage layout and the volume's remote, which crosses the module boundary (ADR 0006) and gives links that differ from agent to agent.
