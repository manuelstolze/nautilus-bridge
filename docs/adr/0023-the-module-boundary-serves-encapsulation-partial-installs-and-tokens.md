---
status: partly superseded by ADR 0045
---

# The module boundary serves encapsulation, partial installs, and tokens

Partly replaces ADR 0006, which gave containers as the reason for the boundary and copied the documents because the Logbook might not be reachable, ADR 0007, which planned a review of the separate repositories after 5 cross-module changes, and ADR 0017, which kept modules as services in containers open through ADR 0006.

Modules keep reaching each other only through their commands, as ADR 0006 and ADR 0017 describe. Containers are no longer a reason: ADR 0017 already says no module runs away from the change owner's machine, and remote runners are not in the target. Three reasons keep the boundary:

- **Encapsulation.** Each module alone defines and writes its format, so a module can change its store without breaking another one.
- **Partial installs.** A person who gets Nautilus shared can install some modules without the others. The Bridge keeps working without the Logbook, Charts, and the Library.
- **Token saving.** The commands give agents only what they need: `--json`, `--section`, compact output, and `describe --json`.

The Bridge keeps copying the approved documents into the worktree at delegation. The copy is a fixed snapshot at claim time that matches the documents the merge request links (ADR 0018), and the agent can reread it. Whether the Logbook is reachable from the agent is no longer the reason.

The module version check from ADR 0017 stays only to catch a stale module checkout on one of the change owner's machines. It goes away with the monorepo, unless modules are later installed as separate packages.

The modules move into one monorepo at Nautilus's first public release. This replaces ADR 0007's review after 5 cross-module changes. After the move, modules call each other's public package API in process, while agents and the change owner keep using the module commands.

## Considered options

- **Keep containers as the reason.** Rejected: no module runs in a container, and none is planned, so the reason would justify the boundary with a design that is not in the target.
- **Monorepo now.** Rejected: until the first public release, the separate repositories still show the multi-repository work that Nautilus supports, as ADR 0007 argues, and the move only pays off once people install Nautilus from one place.
- **Monorepo after ADR 0007's review after 5 cross-module changes.** Rejected: the count says nothing about when sharing Nautilus starts, and the first public release is the point where one install and one checkout matter.
- **Drop the version check now.** Rejected: each module is still its own checkout, and a stale checkout on one of the change owner's machines would otherwise fail later with a less clear error.
- **The implementation agent runs `logbook show` itself, at the head or at the claim commit.** Rejected: at the head, the documents can change after the claim and no longer match the merge request's links; at the claim commit, the agent would need the Logbook's volume history, and every agent would spend tokens and permission prompts on the same reads. The copy gives one snapshot the agent can reread.
- **Keep command calls between modules inside the monorepo.** Rejected: inside one repository, a process per call adds start-up time and output parsing with no boundary gain, because the public package API keeps each module's format its own.

## Consequences

- The overview drops the container reason and gives the three reasons instead.
- The monorepo change revisits the version check, the `NAUTILUS_LOGBOOK` and `NAUTILUS_CHARTS` overrides, and the copy step.
- ADR 0007's review after 5 cross-module changes no longer applies.
