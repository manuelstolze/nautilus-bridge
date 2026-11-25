---
status: accepted
---

# The Bridge opens one review agent per review axis

`bridge review` runs a review that is separate from the implementation agent and advisory. For each review axis, Spec and Standards, the Bridge opens a new Herdr tab in the change's worktree and starts a fresh review agent there with that axis's prompt. It does not use a harness's sub-agents. Each review agent is read-only and writes only its own axis file into the review report in the temporary folder. ADR 0022 stays true: the change owner still reviews each merge request, and the Bridge never approves, marks ready, or merges one.

Three reasons led to this. Pi has no built-in sub-agents, so isolation that comes from the Bridge makes Pi and Claude behave the same, as ADR 0022 asks for the delegation. A fresh session per axis keeps each review independent of the implementation agent's context and of the other axis. And a tab per axis lets the change owner watch each review agent and answer it, like the implementation agent; a later axis is one more prompt section and one more file.

## Considered options

- **Harness sub-agents, such as Claude's Agent tool and a Pi extension.** Rejected: Pi would need an extension the Bridge does not control, and the two harness types would review differently.
- **One pane with headless `pi -p` or `claude -p` children.** Rejected: the change owner cannot see or answer the review agents, and the Bridge would have to manage their processes.
- **One session for both axes.** Rejected: one axis's findings would colour the other's, and a session that runs out of context loses both.
