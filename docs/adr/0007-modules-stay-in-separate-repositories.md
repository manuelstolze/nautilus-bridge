---
status: partly superseded by ADR 0023
---

# Nautilus modules stay in separate repositories

Each Nautilus module (the Bridge, Charts, the Library, the Logbook, and Sonar) keeps its own Git repository. The repositories Nautilus is used on at work spread one feature over several repositories. Keeping Nautilus split means its own work hits the same problems: one idea becomes several changes, and several repositories must be set up and kept in sync. Those problems are requirements for Nautilus, and a monorepo would hide them. The split also keeps the module boundary of ADR 0006 physical, and it lets each module be shared or deployed on its own later.

## Considered options

- **One monorepo with an npm workspace per module.** Rejected for now: it would remove the cost of cross-module changes, the duplicated setup, and the syncing, but Nautilus would no longer meet the multi-repository case it is built for, and the module boundary would rest on a lint rule.
- **Merge all modules except the Logbook.** Rejected: it keeps most of the multi-repository cost for one module and still loses the multi-repository case for the rest.

## Consequences

- The split has known costs: a cross-module change needs a follow-up change in each other repository, every repository has its own toolchain, `brand/`, `CONSTITUTION.md`, `CONTRIBUTING.md`, and `GLOSSARY.md`, and each repository is cloned, pulled, and pushed on its own.
- The toolchains have already drifted: TypeScript and `@types/node` differ between the modules. A separate change aligns them.
- Revisit this decision after 5 cross-module changes recorded after this ADR. A cross-module change is a recorded change that needs a follow-up change in another Nautilus repository, for example `NLO-0004` and its Bridge follow-up. The follow-ups that ADR 0006 already lists do not count.
