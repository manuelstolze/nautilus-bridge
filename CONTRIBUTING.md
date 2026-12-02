# Contributing to nautilus-bridge

nautilus-bridge is the specification workflow of Nautilus. Read [the README](./README.md), [the constitution](./CONSTITUTION.md), and [the structure](./docs/structure.md) before contributing. The constitution's rules are mandatory; this guide holds the conventions.

## Scope and change discipline

- Keep changes small, focused, and easy to review.
- Read the relevant instructions, skills, templates, and documents before changing them.
- Update documentation when a change affects how the module is used.
- Check changes with commands or examples suited to the files changed.
- Do not commit credentials, secrets, personal settings, or machine-specific paths.
- Changes to TypeScript code follow the [newspaper code structure convention](./.agents/skills/engineering/newspaper-code-structure/SKILL.md).

## Versions

The Bridge version describes its commands and their contract. Check it with `bridge --version`; use the `major.minor.patch` format. The executable checks Node against `engines.node`, and the Bridge checks the versions of the modules it calls before use; see [Calling modules](./docs/overview.md#calling-modules) for the supported ranges.

- **Major:** a command, option, output field, or error code is removed or changes its meaning.
- **Minor:** a command, option, output field, or error code is added.
- **Patch:** a change callers cannot see, such as a fix or a documentation change.

Set the version in the merge request:

1. Edit `version` in `package.json`.
2. Run `npm install --package-lock-only` so that `package-lock.json` carries the same version.
3. Update the Bridge's release in the [Modules](./docs/overview.md#modules) table of the overview.

After the merge, the [`tag-version` workflow](./.github/workflows/tag-version.yml) tags `v<version>` on `main`; do not tag by hand.

## Branches and merge requests

Use a branch for changes that will be shared for review. Use this branch format:

```text
<type>/<scope>_<short-description>
```

For a recorded change, the scope is required. Choose its scope in this order:

1. Use the ticket ID when one is set.
2. Otherwise, use `<ticket-key>-0` when Charts provides a ticket key.
3. Otherwise, use the Logbook change ID.

For an unrecorded change, use the ticket named by the change owner, else `<ticket-key>-0` when Charts provides a ticket key, else `<repository-key>-0` when Charts provides a repository key. If none exists, use `<type>/<short-description>` without a scope. Use a lowercase, hyphen-separated short description.

Examples for the three recorded-change scope choices, in order:

```text
docs/D6Y-1234_require-scoped-branches
docs/D6Y-0_require-scoped-branches
docs/NBR-0006_require-scoped-branches
```

When using a shared remote, open a merge request (a GitHub pull request) before merging. Keep it focused and explain why the change is needed. List the checks you ran and any known limitations.

## Commit messages

Use an emoji-prefixed conventional commit header:

```text
<emoji> <type>(<scope>): <imperative subject>
```

Examples:

```text
📝 docs(NBR-0020): define task and task ID in the glossary
✨ feat(bridge): add delegate skill
🐛 fix(bridge): check approved plan
```

Use this type and emoji mapping:

| Emoji | Type | Use for |
| --- | --- | --- |
| ✨ | `feat` | A new feature |
| 🐛 | `fix` | A bug fix |
| 📝 | `docs` | Documentation-only changes |
| ✏️ | `fix` | A typo or wording fix in content, used instead of 🐛 |
| 💄 | `style` | Formatting changes without logic changes |
| ♻️ | `refactor` | Code restructuring without a feature or fix |
| ⚡️ | `perf` | Performance improvements |
| ✅ | `test` | Adding or updating tests |
| 🏗️ | `build` | Build-system or dependency changes |
| 👷 | `ci` | Automated check or release workflow changes |
| 🔧 | `chore` | Maintenance and tooling changes |
| ⏪️ | `revert` | Reverting an earlier change |
| 🔒️ | `security` | Security fixes |
| 🚀 | `deploy` | Deployment-related changes |

Include exactly one matching emoji and type. Use the change ID as the scope for a commit made for a recorded change. Otherwise, use `bridge` or a narrower scope, such as `skill` or `docs`. A commit made without delegation needs no `Task:` trailer. See [docs/delegate.md](docs/delegate.md#delegation-prompt) for delegated commit rules. Keep each commit focused. Keep the header at 72 characters or fewer, including the emoji and scope. Keep body lines at 72 characters or fewer. Use a command in the subject, such as `add` or `fix`, and do not end it with a period. Explain why the change is needed in the body when the subject does not make it clear.

## Workflow

Read [docs/structure.md](./docs/structure.md) for the stages and skills, and [docs/delegate.md](./docs/delegate.md) for the `delegate` command. Approval, delegation, calls to other modules, and the Bridge's responsibilities follow the [constitution](./CONSTITUTION.md). When a Logbook template changes, update the section lists for unrecorded changes in the skills to match it.

## Skills

`.agents/skills/engineering/` in the Bridge is the source of the engineering skills that Charts, the Library, the Logbook, the Lookout, and Sonar copy. Change them in the Bridge first, then copy them into each module:

```bash
rsync -a --delete .agents/skills/engineering/ "$NAUTILUS_HOME/nautilus-<module>/.agents/skills/engineering/"
```

Each module adopts `newspaper-code-structure` in its own change by copying the folder unchanged and linking the skill from its `CONTRIBUTING.md`. Until then, copy the other skills without it:

```bash
rsync -a --delete --exclude newspaper-code-structure .agents/skills/engineering/ "$NAUTILUS_HOME/nautilus-<module>/.agents/skills/engineering/"
```

`grill-me` and `grill-with-docs` are shortcuts for the change owner: `grill-me` calls `grilling`, and `grill-with-docs` calls `grilling` with `domain-modeling`. Agents cannot invoke them, so `bridge-specify` loads `grilling` and `domain-modeling` by path.

## Documentation

Each fact has one home. Other documents link to the home instead of copying it, in at most one sentence without conditions. Rules live in [CONSTITUTION.md](./CONSTITUTION.md), such as calling other modules in rule III and the ticket in rule IV, and the reasons for decisions in the [ADRs](./docs/adr/).

| Document | Purpose and audience | Home of |
| --- | --- | --- |
| [README.md](./README.md) | Getting started with the Bridge, for a new user | How to ask for each stage and run each command, what the Bridge needs, and the Bridge's own setup |
| [docs/overview.md](./docs/overview.md) | Nautilus as a whole, for anyone | The modules and how they connect, finding modules, the life of a change at stage level, principles, the toolchain, setup of all modules, the workflow, and the limitations of Nautilus |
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
| CONTRIBUTING.md | Conventions, for contributors | Branches, commits, checks, shared skills, and this map |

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
