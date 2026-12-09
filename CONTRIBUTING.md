# Contributing to nautilus-bridge

nautilus-bridge is the specification workflow of Nautilus. Read [the README](./README.md), [the constitution](./CONSTITUTION.md), [the shared conventions](./docs/conventions.md), and [the structure](./docs/structure.md) before contributing. The constitution's rules are mandatory; this guide holds the Bridge's own conventions.

## Scope and change discipline

- Keep changes small, focused, and easy to review.
- Read the relevant instructions, skills, templates, and documents before changing them.
- Update documentation when a change affects how the module is used.
- Check changes with commands or examples suited to the files changed.
- Do not commit credentials, secrets, personal settings, or machine-specific paths.
- Changes to TypeScript code follow the [newspaper code structure convention](.agents/skills/engineering/newspaper-code-structure/SKILL.md).
- Tests and process calls follow the [testing boundaries convention](.agents/skills/engineering/testing-boundaries/SKILL.md). The Bridge's only boundary file is `src/shared/processes.ts`: it starts the processes the viewer runs and runs module commands without blocking the viewer. No other file in `src` imports `node:child_process`; the real synchronous runner lives in `scripts/bridge.ts`, which is the entry point and is not bound. `tests/shared/import-rules.test.ts` enforces the list.

## Shared conventions

The skill layout and the command-line contract follow [the shared conventions](./docs/conventions.md), as [constitution rule III](./CONSTITUTION.md#iii-every-change-follows-the-shared-conventions) requires. The Bridge owns its copy of `docs/conventions.md`, as every module owns its own: a change to it may start in any module, and the same change follows in every other module's copy in that module's own change. All other rules are in this guide; every module's `CONTRIBUTING.md` aligns with its branch, commit, version, tooling, repository-file, and check rules.

## Tooling

The Bridge uses the [shared Nautilus toolchain](./docs/overview.md#toolchain) and Oxlint. All tooling is TypeScript that Node runs directly: `tsconfig.json` sets `erasableSyntaxOnly`, the type check is `tsc --noEmit`, and tests use `node:test`. Beyond `strict`, `tsconfig.json` sets `noUnusedLocals`, `noUnusedParameters`, `noFallthroughCasesInSwitch`, `noImplicitOverride`, and `exactOptionalPropertyTypes`, and it includes `src`. Oxlint runs type-aware with `oxlint-tsgolint`, configured in `.oxlintrc.json`: `no-floating-promises`, `no-misused-promises`, `switch-exhaustiveness-check`, and the rules of ESLint's recommended set that Oxlint offers ([ADR 0041](./docs/adr/0041-oxlint-type-aware-linting-replaces-eslint.md)). Add a runtime dependency only when the standard library is not enough. `bin/bridge.js` is the `bridge` command; it checks Node before it loads the Bridge.

Prettier formats the code and JSON files (`.ts`, `.js`, `.mjs`, `.json`) with a print width of 120 and its other defaults, set in `.prettierrc.json`; `.prettierignore` leaves out Markdown, YAML, `package-lock.json`, `brand/`, and `templates/`. Run `npm run format` to rewrite them; `npm run check` fails on an unformatted file. `.git-blame-ignore-revs` lists the format-only commits; run `git config blame.ignoreRevsFile .git-blame-ignore-revs` once so that `git blame` skips them.

A catch around a file-system call handles only the error codes it expects, such as a missing file through `isMissingFile` from `src/shared/files.ts`, and rethrows any other. Split a try that reads a file and parses it, so the read rethrows and only the parse may fail silently. A catch around parsing alone may stay bare; every other catch that swallows errors broadly carries a one-line comment saying why.

## Repository files

Every Nautilus module has these files at its root.

| File | Holds |
| --- | --- |
| `README.md` | Getting started with the module and its own setup |
| `CONTRIBUTING.md` | The module's contributing rules, with the same sections for tooling (`Tooling`) and the documentation map (`Documentation`) |
| `AGENTS.md` | The entry point for any agent working in the repository |
| `CLAUDE.md` | A symbolic link to `AGENTS.md` |
| `CONSTITUTION.md` | The module's mandatory rules, including the rule that binds every change to `docs/conventions.md` |
| `GLOSSARY.md` | The module's terms |
| `docs/conventions.md` | The [shared conventions](./docs/conventions.md), copied unchanged from the Bridge |
| `LICENSE` | The MIT license |
| `SECURITY.md` | The security policy, copied unchanged from Charts |
| `CODE_OF_CONDUCT.md` | The code of conduct, copied unchanged from Charts |

## Versions

The Bridge version describes its commands and their contract. Check it with `bridge --version`; use the `major.minor.patch` format. The Bridge checks the versions of the modules it calls before use; see [Calling modules](./guide/overview.md#calling-modules) for the supported ranges.

- **Major:** a command, option, output field, or error code is removed or changes its meaning.
- **Minor:** a command, option, output field, or error code is added.
- **Patch:** a change callers cannot see, such as a fix or a documentation change.

While the major version is 0, until the public release, these rules apply instead:

- **Minor:** a command, option, output field, or error code is removed or changes its meaning.
- **Patch:** a command, option, output field, or error code is added, or a change callers cannot see, such as a fix or a documentation change.

From 1.0.0 on, the major, minor, and patch rules above apply again.

Set the version in the merge request. The bump is its own commit, which changes only `package.json` and `package-lock.json`:

1. Edit `version` in `package.json`.
2. Run `npm install --package-lock-only` so that `package-lock.json` carries the same version.
3. Commit with `🔧 chore(<scope>): bump version to <x.y.z>`, with the scope from [Commit messages](#commit-messages).

Then, in a separate commit, update the Bridge's release in the [Modules](./guide/overview.md#modules) table of the overview. After the merge, the [`tag-version` workflow](.github/workflows/tag-version.yml) tags `v<version>` on `main`, only after `npm run check` passes on the pushed commit; do not tag by hand. A version that a failed check left untagged is tagged by the next green push to `main`. Each newly pushed tag sends a `module-released` notice to the `homebrew-nautilus` tap through `notify-tap`. This job needs the `NAUTILUS_TAP_TOKEN` secret. If the notice fails, the tag remains; run `scripts/bump` in the tap to publish the formula manually.

## Branches and merge requests

Use a branch for changes that will be shared for review, in this format ([ADR 0016](./docs/adr/0016-commits-and-branches-use-the-ticket-as-their-scope.md)):

```text
<type>/<scope>_<short-description>
```

The type is one from the [type table](#commit-messages). The short description is lowercase and hyphen-separated.

For a recorded change, the scope is required. Choose it in this order:

1. The ticket ID, when one is set.
2. Otherwise, `<ticket-key>-0`, when Charts provides a ticket key.
3. Otherwise, the Logbook change ID.

For an unrecorded change or work outside a change, use the ticket named by the change owner, else `<ticket-key>-0` when Charts provides a ticket key, else `<repository-key>-0` when Charts provides a repository key. If none exists, use `<type>/<short-description>` without a scope.

```text
docs/ABC-1234_require-scoped-branches
docs/ABC-0_require-scoped-branches
docs/NBR-0006_require-scoped-branches
```

When using a shared remote, open a merge request (a GitHub pull request) before merging. Keep it focused, explain why the change is needed, and list the checks you ran and any known limitations.

## Commit messages

Use this commit header:

```text
<emoji> <type>(<scope>): <imperative subject>
```

Any emoji is allowed, but use exactly one, and the type must be one from this table. The emoji in the table is the usual choice for its type.

| Emoji | Type | Use for |
| --- | --- | --- |
| ✨ | `feat` | A new feature |
| 🐛 | `fix` | A bug fix |
| ✏️ | `fix` | A typo or wording fix in content |
| 📝 | `docs` | Documentation-only changes |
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

The scope is the branch scope. For a recorded change, it is the change's scope from [Branches and merge requests](#branches-and-merge-requests); when that scope differs from the change ID, keep the change ID in a `Change:` trailer. Outside a recorded change, follow the branch order: the ticket, then `<ticket-key>-0`, then `<repository-key>-0`. Never use the module name, such as `bridge`, as the scope. If none exists, leave the scope out: `<emoji> <type>: <subject>`.

```text
📝 docs(NBR-0020): define task and task ID in the glossary
🐛 fix(ABC-0): check the approved plan
```

Keep each commit focused. Keep the header at 72 characters or fewer, including the emoji and scope, and body lines at 72 characters or fewer. Use a command in the subject, such as `add` or `fix`, and do not end it with a period. Explain why in the body when the subject does not make it clear. A commit made without delegation needs no `Task:` trailer. See [guide/delegate.md](guide/delegate.md#delegation-prompt) for delegated commit rules.

These rules cover commits in this repository. Commits that a module's commands make in its data, such as a Logbook volume, follow that module's documentation. A version bump is its own commit, `🔧 chore(<scope>): bump version to <x.y.z>`, as [Versions](#versions) sets out.

## Workflow

Read [docs/structure.md](./docs/structure.md) for the stages and skills, and [guide/delegate.md](./guide/delegate.md) for the `delegate` command. Approval, delegation, calls to other modules, and the Bridge's responsibilities follow the [constitution](./CONSTITUTION.md). When the sections that `logbook new` creates change, update the section lists for unrecorded changes in the skills to match them.

## Skills

The Bridge owns its copy of the engineering skills in `.agents/skills/engineering/`; the [shared skill layout](./docs/conventions.md#skill-layout) says how a change to them follows in every other module.

`newspaper-code-structure` and `testing-boundaries` hold the code conventions that every change to TypeScript code and tests follows; `testing-boundaries` leaves the boundary files to each module's `CONTRIBUTING.md`, which for the Bridge is [Scope and change discipline](#scope-and-change-discipline).

`grill-me` and `grill-with-docs` are shortcuts for the change owner: `grill-me` calls `grilling`, and `grill-with-docs` calls `grilling` with `domain-modeling`. Agents cannot invoke them, so `bridge-specify` loads `grilling` and `domain-modeling` by path.

## Documentation

Each fact has one home. Other documents link to the home instead of copying it, in at most one sentence without conditions. Rules live in [CONSTITUTION.md](./CONSTITUTION.md), such as calling other modules in constitution rule I and the ticket in constitution rule II, and the reasons for decisions in the [ADRs](./docs/adr).

| Document | Purpose and audience | Home of |
| --- | --- | --- |
| [guide/overview.md](./guide/overview.md) | Nautilus as a whole, for anyone | The modules and how they connect, finding modules, the life of a change at stage level, setup of all modules, the workflow, and the limitations of Nautilus |
| [docs/overview.md](./docs/overview.md) | The principles and the toolchain, for contributors | The shared principles and toolchain versions that every module follows |
| [guide/overview.md](./guide/overview.md) | Nautilus as a whole, for anyone | The modules and how they connect, finding modules, the life of a change at stage level, principles, the toolchain, setup of all modules, the workflow, and the limitations of Nautilus |
| [docs/structure.md](./docs/structure.md) | The Bridge's design, for contributors | Layout, stages, and stations; how the Bridge finds and calls other modules; the delegation prompt and command pointers; the Bridge's limitations and open points |
| [guide/changes.md](./guide/changes.md) | Working with a change, for the change owner | The Bridge's error codes; unrecorded changes; approval mechanics; `bridge prepare` with its output fields and `needs_owner` codes; specify and plan, and tasks; specify sessions; `bridge deck init` and the deck's layout |
| [RULES.md](./RULES.md) | The session rules, for every agent session | The rules every session follows wherever it starts; the deck copies it; it changes only through `update-constitution` |
| [docs/structure.md](./docs/structure.md) | The Bridge's design, for contributors | Layout, stages, and stations; other modules and the Bridge's error codes; `bridge prepare` with its output fields and `needs_owner` codes; `bridge deck init` and the deck's layout; unrecorded changes; approval mechanics; the checks around a Logbook write; specify and plan, and tasks; the Bridge's limitations and open points |
| [guide/delegate.md](./guide/delegate.md) | The `queue`, `unqueue`, and `delegate` commands, for contributors | Queuing, the repository path option, branch and base, the machine name and the claim, recording `remote` and `branch`, prompt sending, and what `delegate` fills into the delegation prompt and why |
| [guide/review.md](./guide/review.md) | The `review` command, for contributors | Finding the worktree, the reviewed commit range, the review axes and their tabs, the review label, the review report folder and format, and the verdict |
| [guide/watch.md](./guide/watch.md) | The `watch` command, for contributors | Marking done, the watcher's start checks and lock, the refresh, cleanup, queued delegation, watcher reviews, `watch --once`, stale claims, errors, and log |
| [guide/view.md](./guide/view.md) | The `view` command, for contributors | The viewer's startup checks, layouts, keys, refresh, colour, and how it starts the watcher |
| [guide/operations.md](./guide/operations.md) | Running the Bridge, for the change owner | The environment variables the Bridge reads, the state directory's files, updating with the watcher restart, uninstalling, removing the leftover `readiness.json`, and troubleshooting |
| [docs/adr/README.md](./docs/adr/README.md) | Architecture decisions, for contributors | When to write an ADR, how to change a decision, and the list of records with their statuses |
| [docs/constitution-history.md](./docs/constitution-history.md) | The constitution's history, for contributors | Earlier Sync Impact Reports and whether their follow-ups are open or closed |
| [`.agents/skills/engineering/`](.agents/skills/engineering) | Shared engineering skills, for any agent in any module | `domain-modeling` with the ADR and glossary formats, `grilling` with its `grill-me` and `grill-with-docs` shortcuts, `newspaper-code-structure`, `testing-boundaries`, and `update-constitution`; the Bridge's own copy |
| [templates/herdr-plus-worktree.toml](./templates/herdr-plus-worktree.toml) | An example Herdr Plus worktree layout, for the change owner | The layout that starts the harness picker in a new worktree; see [Herdr Plus](./guide/herdr-setup.md#herdr-plus) |
| [templates/deck-agents.md](./templates/deck-agents.md) | The instructions of sessions on the deck | The deck's tool table and how to start a change; see [The deck](./guide/changes.md#the-deck) |
| [GLOSSARY.md](./GLOSSARY.md) | Terms, for everyone | Definitions: what each term is, not what an agent does |
| [`.agents/skills/bridge-*`](.agents/skills) | Agent steps, for the Bridge agent | Conditions, branches, questions to the change owner, and commands: the `bridge prepare` setup with its `needs_owner` actions, the Charts handoff, the exploration and tasks subagents, and the ticket question in `bridge-specify`, the `Files:` line in `bridge-tasks`, updating repository entries and adding handed-off ones with `charts add` and `charts set` in `bridge-charts` without replacing a key, gathering, confirming, and handing off a new entry in `bridge-charts-onboard`, handing systems and externals to Charts' own skill, and the repository path that the change owner gives in `bridge-specify` and `bridge-delegate` |
| [templates/delegate-prompt.md](./templates/delegate-prompt.md) | The implementation agent's instructions | Prompt wording: reading the documents, commit layout, plan deviation limits, the report with its acceptance trace and code review warning, the merge request step per host tool with its `nautilus` and `nautilus-review` labels and the assignment to the change owner, and the resume section with the latest review |
| [templates/review-prompt.md](./templates/review-prompt.md) | The review agents' instructions | Prompt wording: the shared part with the read-only rule and the axis file format, and one section per review axis |
| [guide/herdr-setup.md](./guide/herdr-setup.md) | Setting up Herdr TUI or herdr-core, and the harness picker, for the change owner | Harness picker outcomes and the herdr-core setup |
| [CONSTITUTION.md](./CONSTITUTION.md) | Mandatory rules, for everyone | The Bridge's rules, its version, and the newest Sync Impact Report |
| [AGENTS.md](./AGENTS.md) | Entry point, for any agent working in this repository; `CLAUDE.md` links to it | The Nautilus command reference: what each tool holds and how to list its scopes |
| CONTRIBUTING.md | Bridge-specific conventions, for contributors | Change discipline with the boundary files, the tooling with the compiler flags, the linter, the formatter, and the catch rule, repository files, versions, branches and merge requests, commit messages, skill notes, the workflow, checks and testing, the merge request checklist, and this map |

Some steps are copied between skills on purpose, so each skill works when loaded alone: "Choose the path" in three skills and finding a module in four.

## Validation

Install dependencies with `npm ci`. Every Nautilus module has a `typecheck` script (`tsc --noEmit`), a `test` script (`node --test "tests/**/*.test.ts"`), and a `check` script that runs, and stops at the first failure:

1. Any lint steps, such as Oxlint or a link check.
2. The type check.
3. The tests, with the glob `tests/**/*.test.ts`.
4. The module's own command check, when it has one, such as `logbook check`.

No test asserts a fixed version of the module. Tests read the expected version from `package.json`, so a version bump needs no test change.

In the Bridge, `npm run check` runs the Prettier check, Oxlint, the link check, the type check, and the tests. Oxlint's warning for a source file over 500 lines does not fail the check. Before review, run:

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
