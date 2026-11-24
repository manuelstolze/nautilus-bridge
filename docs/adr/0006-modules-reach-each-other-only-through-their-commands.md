---
status: partly superseded by ADR 0017 and ADR 0023
---

# Modules reach each other only through their commands

Every Nautilus module reaches another module's data only through that module's commands, with text in and out: arguments, standard input, and `--json`. No path into a module's store crosses between modules. A workflow module never reads or writes another module's files and makes no commits in its repositories; a record module's output carries content, never a path into its own store. Paths to the change owner's repositories, such as the local paths Charts resolves, are data and may cross. When this decision was recorded, the commands ran as npm scripts; the transport may change, the contract does not. The reason is that modules may later run in their own containers, where no filesystem is shared.

Because of this, the Bridge copies the approved documents of a change into the worktree at delegation, in a folder that `.git/info/exclude` hides, and the delegation prompt points there. The Logbook gets commands for everything the Bridge now does with its files, and it makes every commit in `changes/` and keeps it in sync with its remote.

The rule binds the workflow, not development. When a module is the target repository of a change, the Bridge agent reads its source like that of any other target repository.

Each module's constitution states the rule. This ADR keeps the reasons once.

## Considered options

- **Edit documents at a path the Logbook returns.** Rejected: it needs a shared filesystem, and the Logbook would no longer be the only one that writes its format.
- **The implementation agent calls `logbook show` itself.** Rejected: the Logbook would have to be reachable from every agent environment.
- **Documents inline in the delegation prompt.** Rejected, as in ADR 0001: the prompt is sent as one flattened line, and the agent cannot reread it.
- **One shared Nautilus constitution for the rule.** Rejected: each module keeps its own constitution, and the reasons live here.

## Consequences

- The direct `spec.md` writes from ADR 0005 and the viewer's path reads from ADR 0004 become temporary. Both ADRs stay as written; this one replaces those parts.
- Until the Logbook offers the commands, the Bridge constitution lists the remaining file access as temporary exceptions.
- Follow-up changes: Logbook commands to create changes, read and write document text, approve, set statuses and implementation fields, and sync `changes/`; a Bridge change that uses them and copies the documents into the worktree; Charts and Library changes that remove any store path from their output.
- Module discovery through a shared module folder assumes a shared filesystem. A containerized setup will need another way to reach a module's commands.
