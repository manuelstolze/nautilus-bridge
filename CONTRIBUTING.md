# Contributing to nautilus-bridge

nautilus-bridge is the specification workflow of Nautilus. Read [the README](./README.md), [the constitution](./CONSTITUTION.md), [the shared conventions](./docs/conventions.md), and [the structure](./docs/structure.md) before contributing. The constitution's rules are mandatory; this guide holds the Bridge's own conventions.

## Scope and change discipline

- Keep changes small, focused, and easy to review.
- Read the relevant instructions, skills, templates, and documents before changing them.
- Update documentation when a change affects how the module is used.
- Check changes with commands or examples suited to the files changed.
- Do not commit credentials, secrets, personal settings, or machine-specific paths.
- Changes to TypeScript code follow the [newspaper code structure convention](./.agents/skills/engineering/newspaper-code-structure/SKILL.md).

## Shared conventions

Branches, commits, versions, the toolchain, repository files, npm scripts and checks, skill layout, and the command-line contract follow [the shared conventions](./docs/conventions.md), as [rule VI](./CONSTITUTION.md#vi-every-change-follows-the-shared-conventions) of the constitution requires. `docs/conventions.md` starts in the Bridge: change it here first, then copy it unchanged into each other module in that module's own change.

## Tooling

The Bridge uses the [shared toolchain](./docs/conventions.md#toolchain) and ESLint. `bin/bridge.js` is the `bridge` command; it checks Node before it loads the Bridge.

## Versions

The Bridge version follows [the shared version rules](./docs/conventions.md#versions). Check it with `bridge --version`. The Bridge checks the versions of the modules it calls before use; see [Calling modules](./docs/overview.md#calling-modules) for the supported ranges. After the bump commit, update the Bridge's release in the [Modules](./docs/overview.md#modules) table of the overview in a separate commit.

## Commits

Commits follow [the shared commit rules](./docs/conventions.md#commits). A commit made without delegation needs no `Task:` trailer. See [docs/delegate.md](docs/delegate.md#delegation-prompt) for delegated commit rules.

## Workflow

Read [docs/structure.md](./docs/structure.md) for the stages and skills, and [docs/delegate.md](./docs/delegate.md) for the `delegate` command. Approval, delegation, calls to other modules, and the Bridge's responsibilities follow the [constitution](./CONSTITUTION.md). When a Logbook template changes, update the section lists for unrecorded changes in the skills to match it.

## Skills

The Bridge's `.agents/skills/engineering/` is the source of the engineering skills that the other modules copy, as [the shared skill layout](./docs/conventions.md#skill-layout) sets out. Each module adopts `newspaper-code-structure` in its own change by copying the folder unchanged and linking the skill from its `CONTRIBUTING.md`; until then, copy the other skills with `--exclude newspaper-code-structure`.

`grill-me` and `grill-with-docs` are shortcuts for the change owner: `grill-me` calls `grilling`, and `grill-with-docs` calls `grilling` with `domain-modeling`. Agents cannot invoke them, so `bridge-specify` loads `grilling` and `domain-modeling` by path.

## Documentation

Each fact has one home. Other documents link to the home instead of copying it, in at most one sentence without conditions. Rules live in [CONSTITUTION.md](./CONSTITUTION.md), such as calling other modules in rule III and the ticket in rule IV, and the reasons for decisions in the [ADRs](./docs/adr/).

| Document | Purpose and audience | Home of |
| --- | --- | --- |
| [README.md](./README.md) | Getting started with the Bridge, for a new user | How to ask for each stage and run each command, what the Bridge needs, and the Bridge's own setup |
| [docs/overview.md](./docs/overview.md) | Nautilus as a whole, for anyone | The modules and how they connect, finding modules, the life of a change at stage level, principles, a link to the toolchain, setup of all modules, the workflow, and the limitations of Nautilus |
| [docs/conventions.md](./docs/conventions.md) | Shared conventions of every Nautilus module, for contributors to any module; copied unchanged into the other modules | Branches, commits, versions, the toolchain, repository files, npm scripts and checks, skill layout, and the command-line contract |
| [docs/structure.md](./docs/structure.md) | The Bridge's design, for contributors | Layout, stages, and stations; other modules and the Bridge's error codes; `bridge prepare` with its output fields and `needs_owner` codes; unrecorded changes; approval mechanics; the checks around a Logbook write; specify and plan, and tasks; the Bridge's limitations and open points |
| [docs/delegate.md](./docs/delegate.md) | The `queue`, `unqueue`, and `delegate` commands, for contributors | Queuing, the repository path option, branch and base, the machine name and the claim, recording `remote` and `branch`, prompt sending, and what `delegate` fills into the delegation prompt and why |
| [docs/review.md](./docs/review.md) | The `review` command, for contributors | Finding the worktree, the reviewed commit range, the review axes and their tabs, the review label, the review report folder and format, and the verdict |
| [docs/watch.md](./docs/watch.md) | The `watch` command, for contributors | Marking done, the watcher's start checks and lock, the refresh, cleanup, queued delegation, watcher reviews, `watch --once`, stale claims, errors, and log |
| [docs/view.md](./docs/view.md) | The `view` command, for contributors | The viewer's startup checks, layouts, keys, refresh, colour, and how it starts the watcher |
| [docs/operations.md](./docs/operations.md) | Running the Bridge, for the change owner | The environment variables the Bridge reads, the state directory's files, updating with the watcher restart, uninstalling, removing the leftover `readiness.json`, and troubleshooting |
| [docs/adr/README.md](./docs/adr/README.md) | Architecture decisions, for contributors | When to write an ADR, how to change a decision, and the list of records with their statuses |
| [docs/constitution-history.md](./docs/constitution-history.md) | The constitution's history, for contributors | Earlier Sync Impact Reports and whether their follow-ups are open or closed |
| [`.agents/skills/engineering/`](./.agents/skills/engineering/) | Shared engineering skills, for any agent in any module | `domain-modeling` with the ADR and glossary formats, `grilling` with its `grill-me` and `grill-with-docs` shortcuts, `newspaper-code-structure`, and `update-constitution`; the source that other modules copy |
| [templates/herdr-plus-worktree.toml](./templates/herdr-plus-worktree.toml) | An example Herdr Plus worktree layout, for the change owner | The layout that starts the harness picker in a new worktree; see [Herdr Plus](./docs/herdr-setup.md#herdr-plus) |
| [GLOSSARY.md](./GLOSSARY.md) | Terms, for everyone | Definitions: what each term is, not what an agent does |
| [`.agents/skills/bridge-*`](./.agents/skills/) | Agent steps, for the Bridge agent | Conditions, branches, questions to the change owner, and commands: the `bridge prepare` setup with its `needs_owner` actions, the Charts handoff, the exploration and tasks subagents, and the ticket question in `bridge-specify`, the `Files:` line in `bridge-tasks`, updating repository entries and adding handed-off ones with `charts add` and `charts set` in `bridge-charts` without replacing a key, gathering, confirming, and handing off a new entry in `bridge-charts-onboard`, handing systems and externals to Charts' own skill, and the repository path that the change owner gives in `bridge-specify` and `bridge-delegate` |
| [src/stations/helm/delegate-prompt.md](./src/stations/helm/delegate-prompt.md) | The implementation agent's instructions | Prompt wording: reading the documents, commit layout, plan deviation limits, the report with its acceptance trace and code review warning, the merge request step per host tool with its `nautilus` and `nautilus-review` labels and the assignment to the change owner, and the resume section with the latest review |
| [src/stations/helm/review-prompt.md](./src/stations/helm/review-prompt.md) | The review agents' instructions | Prompt wording: the shared part with the read-only rule and the axis file format, and one section per review axis |
| [docs/herdr-setup.md](./docs/herdr-setup.md) | Setting up Herdr TUI or herdr-core, and the harness picker, for the change owner | Harness picker outcomes and the herdr-core setup |
| [CONSTITUTION.md](./CONSTITUTION.md) | Mandatory rules, for everyone | The Bridge's rules, its version, and the newest Sync Impact Report |
| [AGENTS.md](./AGENTS.md) | Entry point, for any agent working in this repository; `CLAUDE.md` links to it | The Nautilus command reference: what each tool holds and how to list its scopes |
| CONTRIBUTING.md | Bridge-specific conventions, for contributors | Change discipline, the Bridge's tooling, version, commit, and skill notes, the workflow, validation, the merge request checklist, and this map |

Some steps are copied between skills on purpose, so each skill works when loaded alone: "Choose the path" in three skills and finding a module in four.

## Validation

Install dependencies with `npm ci`. Run lint, the link check, the TypeScript check, and tests with:

```bash
npm run check
bridge delegate --help
git diff --check
```

For skill, template, or documentation changes, check links and examples and exercise the changed instructions when practical. Record the checks and results when requesting review. Explain any unrelated failures.

## Merge request checklist

Before requesting review, confirm that:

- [ ] The change is limited to the required files.
- [ ] Relevant instructions, templates, and documentation are up to date.
- [ ] Checks suited to the change have been run, or missing checks are explained.
- [ ] No credentials, personal settings, or machine-specific paths are included.
- [ ] The merge request lists checks, results, and known limitations.
