# Contributing to nautilus-bridge

nautilus-bridge is the specification workflow of Nautilus. Read [the README](./README.md), [the constitution](./CONSTITUTION.md), and [the structure](./docs/structure.md) before contributing. The constitution's rules are mandatory; this guide holds the conventions.

## Scope and change discipline

- Keep changes small, focused, and easy to review.
- Read the relevant instructions, skills, templates, and documents before changing them.
- Update documentation when a change affects how the module is used.
- Check changes with commands or examples suited to the files changed.
- Do not commit credentials, secrets, personal settings, or machine-specific paths.

## Branches and merge requests

Use a branch for changes that will be shared for review. Use this branch format:

```text
<type>/<optional-issue-number>-<short-description>
```

Use a lowercase, hyphen-separated description. Omit the issue number when there is no issue.

Examples:

```text
feat/add-delegate-skill
fix/5-check-approved-plan
docs/explain-handoff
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

## Documentation

Each fact has one home. Other documents link to the home instead of copying it, in at most one sentence without conditions. Rules live in [CONSTITUTION.md](./CONSTITUTION.md), such as calling other modules in rule III and the ticket in rule IV, and the reasons for decisions in the [ADRs](./docs/adr/).

| Document | Purpose and audience | Home of |
| --- | --- | --- |
| [README.md](./README.md) | Getting started with the Bridge, for a new user | How to ask for each stage and run each command, what the Bridge needs, and the Bridge's own setup |
| [docs/overview.md](./docs/overview.md) | Nautilus as a whole, for anyone | The modules and how they connect, finding modules, the life of a change at stage level, principles, setup of all modules, the target workflow, and the limitations of Nautilus |
| [docs/structure.md](./docs/structure.md) | The Bridge's design, for contributors | Layout and stages; the `queue`, `unqueue`, `delegate`, `watch`, and `view` commands (repository path option, the machine name and the claim, recording `remote` and `branch`, marking done, the watcher's lock, cleanup, `watch --once`, queued delegation, stale claims, and log; without a recorded branch, the Logbook's `logbook-status` skill as the prompt names it); unrecorded changes; approval mechanics; the checks around a Logbook write; what the delegation prompt contains; the Bridge's limitations and open points |
| [GLOSSARY.md](./GLOSSARY.md) | Terms, for everyone | Definitions: what each term is, not what an agent does |
| [`.agents/skills/bridge-*`](./.agents/skills/) | Agent steps, for the Bridge agent | Conditions, branches, questions to the change owner, and commands: the Charts lookup and handoff and the ticket question in `bridge-specify`, adding a repository entry in `bridge-charts`, and the repository path that the change owner gives in `bridge-specify` and `bridge-delegate` |
| [src/stations/helm/delegate-prompt.md](./src/stations/helm/delegate-prompt.md) | The implementation agent's instructions | Prompt wording: plan deviation limits, the report, the code review, and the merge request step with its `nautilus` label |
| [docs/herdr-setup.md](./docs/herdr-setup.md) | Setting up Herdr and the harness picker, for the change owner | Harness picker outcomes |
| CONTRIBUTING.md | Conventions, for contributors | Branches, commits, checks, and this map |

Some steps are copied between skills on purpose, so each skill works when loaded alone: "Choose the path" in three skills and finding a module in four.

## Validation

Install dependencies with `npm ci`. Run the TypeScript check and tests with:

```bash
npm run check
npm run -s bridge -- delegate --help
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
