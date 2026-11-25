---
status: accepted
---

# Specifying keeps its main context small

`bridge-specify` keeps the change owner's main session small, because the approved specification, plan, and task list are the only context the implementation agent gets. Setup is one deterministic `bridge prepare` call instead of several Charts and Logbook commands with their JSON output. Grilling with domain modeling happens once, inside specifying. Code exploration and task drafting run in subagents when the harness offers them, and inline in the main session otherwise. The documents are the complete handoff: the plan records decisions as `D<n>` entries, tasks name their files, and the delegation prompt tells the implementation agent to read narrowly, task by task.

ADR 0027 rejected harness subagents for `bridge review`, because Pi has no built-in subagents and the two harness types would review differently. That concern does not apply here. The change owner reads and approves every document the subagents help produce, and approval and queuing stay in the main session, so a different route to the same approved documents is acceptable. The inline fallback keeps the skill working where no subagents exist.

## Considered options

- **Setup in a subagent instead of a command.** Rejected: Pi has no built-in subagents, and a command is deterministic and costs fewer tokens.
- **Subagents only on Claude Code.** Rejected: the skill names the capability and keeps an inline fallback, so it works the same way for every harness type.
- **Grilling through `grill-with-docs`.** Rejected: that skill cannot be invoked by an agent, so `bridge-specify` loads `grilling` and `domain-modeling` by path.
- **Exploration after or before grilling.** Rejected: starting it in the background once scope is settled overlaps it with the remaining questions.
- **Task edits in the main session or by a fresh subagent.** Rejected: editing in the main session would pull the documents into it, and a fresh subagent would read them again; the resumed subagent still holds them.
