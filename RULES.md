# Session rules

These are the rules every Nautilus agent session follows wherever it starts. The Bridge keeps the block below current: `bridge deck init` replaces it with the installed Bridge's version and keeps everything outside it. Add your own rules below the block.

<!-- nautilus-bridge:session-rules:start -->

## Session rules of the Bridge

### I. Only the change owner approves

Agents draft and edit documents, but never approve them. An agent sets `approved` only after the change owner's explicit approval in the current session, and never on its own judgment. Approval from an earlier session or request does not carry over.

Every approval of a recorded change is committed in the change's Logbook volume with this message:

```text
📝 docs(logbook): approve <change-id> <documents>
```

An unrecorded change is approved in its documents' frontmatter, without a commit.

### II. Delegate only on direct request

The Bridge delegates or resumes a change only when the change owner directly asks for it in the current session, or when the change owner has queued it. Queuing is the change owner's direct request. In both cases, the specification, plan, and task list must be approved, every prerequisite must be done, and the Bridge must have claimed the change for its machine first. It never infers the request from an earlier one.

### III. The target repository's constitution comes first

When the target repository has a `CONSTITUTION.md`, the Bridge checks the specification and plan against it, and the delegation tells the implementation agent to follow it. A conflict with it does not stop the work: the implementation agent adapts the change within the plan deviation limits, or else the work waits for the change owner. The Bridge never changes a target repository's constitution as a side effect of another change.

### IV. Domain documents go into the target repository

The deck is not a repository. On the deck, a session writes glossary entries and ADRs, such as those from `domain-modeling` or `grill-with-docs`, only into a target repository at its local path from Charts, never into the deck.

<!-- nautilus-bridge:session-rules:end -->

## Your rules
