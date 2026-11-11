# Contributing to nautilus-bridge

nautilus-bridge is the specification workflow of Nautilus. Read [the README](./README.md) and [the structure](./docs/structure.md) before contributing.

## Scope and change discipline

- Keep changes small, focused, and easy to review.
- Read the relevant instructions, skills, templates, and documents before changing them.
- Keep the module within its responsibilities in the README. Work that belongs to another module goes there.
- Update documentation when a change affects how the module is used.
- Check changes with commands or examples suited to the files changed.
- Do not commit credentials, secrets, personal settings, or machine-specific paths.

## Branches and pull requests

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

When using a shared remote, open a pull request before merging. Keep it focused and explain why the change is needed. List the checks you ran and any known limitations.

## Commit messages

Use an emoji-prefixed conventional commit header:

```text
<emoji> <type>(<scope>): <imperative subject>
```

Examples:

```text
✨ feat(bridge): add delegate skill
🐛 fix(bridge): check approved plan
📝 docs(bridge): explain handoff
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

Include exactly one matching emoji and type. Use `bridge` as the scope, or a narrower one such as `skill` or `docs`. Keep each commit focused. Keep the header at 72 characters or fewer, including the emoji and scope. Keep body lines at 72 characters or fewer. Use a command in the subject, such as `add` or `fix`, and do not end it with a period. Explain why the change is needed in the body when the subject does not make it clear.

## Workflow

Read [docs/structure.md](./docs/structure.md) for the stages, skills, and the `delegate` command. Keep the process in the Bridge and the document format in `nautilus-logbook`. The one exception is the section lists for unrecorded changes in the skills: they must follow the Logbook's templates, so update them when those templates change.

Call other modules only through their npm scripts, with `-s` and `--json`. Do not read their files directly, except the Logbook templates when creating a change folder. The Bridge must keep working without the Logbook, Charts, and the Library. Without the Logbook, it offers an unrecorded change.

Only the owner approves. Do not set `approved` without the owner's explicit approval in the current session. For a recorded change, commit every approval in the Logbook with the fixed message `📝 docs(logbook): approve <change-id> <documents>`. An unrecorded change is approved in its documents' frontmatter, without a commit.

## Validation

Install dependencies with `npm ci`. Run the TypeScript check and tests with:

```bash
npm run check
npm run -s bridge -- delegate --help
git diff --check
```

For skill, template, or documentation changes, check links and examples and exercise the changed instructions when practical. Record the checks and results when requesting review. Explain any unrelated failures.

## Pull request checklist

Before requesting review, confirm that:

- [ ] The change is limited to the required files.
- [ ] Relevant instructions, templates, and documentation are up to date.
- [ ] Checks suited to the change have been run, or missing checks are explained.
- [ ] No credentials, personal settings, or machine-specific paths are included.
- [ ] The pull request lists checks, results, and known limitations.
