# Shared Nautilus conventions

> This document is copied unchanged into every Nautilus module. Change it in [nautilus-bridge](https://github.com/manuelstolze/nautilus-bridge/blob/main/docs/conventions.md) first, then copy it into each other module in that module's own change. Do not edit a copy.

These are the conventions that every Nautilus module follows: the Bridge, Charts, the Library, the Logbook, and the Lookout. Each module's `CONSTITUTION.md` makes them binding, and its `CONTRIBUTING.md` holds only what is specific to that module. Why the conventions are copied and not linked is in [Bridge ADR 0039](https://github.com/manuelstolze/nautilus-bridge/blob/main/docs/adr/0039-shared-conventions-are-copied-from-the-bridge.md).

## Branches

Use a branch for changes that will be shared for review, in this format ([Bridge ADR 0016](https://github.com/manuelstolze/nautilus-bridge/blob/main/docs/adr/0016-commits-and-branches-use-the-ticket-as-their-scope.md)):

```text
<type>/<scope>_<short-description>
```

The type is one from the [type table](#commits). The short description is lowercase and hyphen-separated.

For a recorded change, the scope is required. Choose it in this order:

1. The ticket ID, when one is set.
2. Otherwise, `<ticket-key>-0`, when Charts provides a ticket key.
3. Otherwise, the Logbook change ID.

For an unrecorded change or work outside a change, use the ticket named by the change owner, else `<ticket-key>-0` when Charts provides a ticket key, else `<repository-key>-0` when Charts provides a repository key. If none exists, use `<type>/<short-description>` without a scope.

```text
docs/D6Y-1234_require-scoped-branches
docs/D6Y-0_require-scoped-branches
docs/NBR-0006_require-scoped-branches
```

When using a shared remote, open a merge request (a GitHub pull request) before merging. Keep it focused, explain why the change is needed, and list the checks you ran and any known limitations.

## Commits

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

The scope is the branch scope. For a recorded change, it is the change's scope from [Branches](#branches); when that scope differs from the change ID, keep the change ID in a `Change:` trailer. Outside a recorded change, follow the branch order: the ticket, then `<ticket-key>-0`, then `<repository-key>-0`. Never use the module name, such as `bridge` or `charts`, as the scope. If none exists, leave the scope out: `<emoji> <type>: <subject>`.

```text
📝 docs(NBR-0020): define task and task ID in the glossary
🐛 fix(D6Y-0): check the approved plan
```

Keep each commit focused. Keep the header at 72 characters or fewer, including the emoji and scope, and body lines at 72 characters or fewer. Use a command in the subject, such as `add` or `fix`, and do not end it with a period. Explain why in the body when the subject does not make it clear. A delegated commit also follows the delegation prompt, which adds a `Task:` trailer per task.

These rules cover commits in a module's own repository. Commits that a module's commands make in its data, such as a Logbook volume, follow that module's documentation.

## Versions

Each module has a semantic version, `major.minor.patch`, in `package.json`. It is the version of the module's contract: its commands, options, `--json` output fields, and error codes. `<module> --version` and `<module> describe --json` report it.

- **Major:** a command, option, output field, or error code is removed or changes its meaning.
- **Minor:** a command, option, output field, or error code is added.
- **Patch:** a change callers cannot see, such as a fix or a documentation change.

A change sets its new version in its merge request. The bump is its own commit, which changes only `package.json` and `package-lock.json`:

1. Edit `version` in `package.json`.
2. Run `npm install --package-lock-only` so that `package-lock.json` carries the same version.
3. Commit with `🔧 chore(<scope>): bump version to <x.y.z>`.

No test asserts a fixed version. Tests read the expected version from `package.json`, so a bump needs no test change.

After the merge, the module's `tag-version` workflow tags `v<version>` on `main`; do not tag by hand.

## Toolchain

| Tool | Version |
| --- | --- |
| Node | `>=26` |
| `typescript` | `^7.0.2` |
| `@types/node` | `^26.6.6` |

Every module declares these versions in `package.json`. All tooling is TypeScript that Node runs directly: `tsconfig.json` sets `erasableSyntaxOnly`, the type check is `tsc --noEmit`, and tests use `node:test`. Add a runtime dependency only when the standard library is not enough. Change the toolchain here first, then make one change in every other module ([Bridge ADR 0007](https://github.com/manuelstolze/nautilus-bridge/blob/main/docs/adr/0007-modules-stay-in-separate-repositories.md)).

## Repository files

Every module has these files at its root:

| File | Holds |
| --- | --- |
| `README.md` | Getting started with the module and its own setup |
| `CONTRIBUTING.md` | The module's own conventions, with a `Tooling` section and a `Documentation` section that maps every document; it links here for the shared ones |
| `AGENTS.md` | The entry point for any agent working in the repository |
| `CLAUDE.md` | A symbolic link to `AGENTS.md` |
| `CONSTITUTION.md` | The module's mandatory rules, including the rule that binds every change to this document |
| `GLOSSARY.md` | The module's terms |
| `LICENSE` | The MIT license |
| `SECURITY.md` | The security policy, copied unchanged from Charts |
| `CODE_OF_CONDUCT.md` | The code of conduct, copied unchanged from Charts |

## npm scripts and checks

Every module has these npm scripts:

| Script | Runs |
| --- | --- |
| `typecheck` | `tsc --noEmit` |
| `test` | `node --test "tests/**/*.test.ts"` |
| `check` | Every check, in the order below |

`npm run check` runs, and stops at the first failure:

1. Any lint steps, such as ESLint or a link check.
2. The type check.
3. The tests, with the glob `tests/**/*.test.ts`.
4. The module's own command check, when it has one, such as `logbook check`.

Install dependencies with `npm ci`. Before review, also run `git diff --check`.

## Skill layout

Skills live in `.agents/skills/` so that they work with any coding agent, and `.claude/skills/` holds one symbolic link per skill. The engineering skills live in `.agents/skills/engineering/`. The Bridge's copy is their source: change them in the Bridge first, then copy the folder unchanged into each module:

```bash
rsync -a --delete .agents/skills/engineering/ "$NAUTILUS_HOME/nautilus-<module>/.agents/skills/engineering/"
```

## Command-line contract

Every module's command follows this contract. Callers branch on the error code, never on the message ([Bridge ADR 0017](https://github.com/manuelstolze/nautilus-bridge/blob/main/docs/adr/0017-module-commands-are-versioned-commands-on-path.md)).

### Node check

The module's executable, `bin/<module>.js`, is plain JavaScript. It checks the running Node against `engines.node` in `package.json` before it loads the TypeScript files, and fails with `unsupported-runtime` when Node is too old.

### Global options

`--json`, `--help`, and `--version` are global and appear in no command's options. `--json` switches a command that supports it to JSON output, `--help` prints the help text, and `--version` prints `<module> <version>`.

### Errors and exit codes

Every failure has an error code. With `--json`, a failed command prints one object on standard output and nothing else:

```json
{"error": {"code": "claim-held", "message": "cannot claim NLO-0001: it is claimed by laptop-1", "details": {"change_id": "NLO-0001", "claimed_by": "laptop-1", "machine": "desktop"}}}
```

`details` is optional and holds the values a caller needs to act on the error. Without `--json`, the command prints `ERROR: <message>` on standard error.

Each code belongs to a category, and the category sets the exit code:

| Category | Exit | When | Shared code |
| --- | --- | --- | --- |
| `usage` | 1 | An unknown command, or a missing or invalid argument or option | `usage` |
| `not-found` | 2 | The requested item does not exist | `not-found` |
| `refused` | 3 | A rule of the module refuses the command | `refused` |
| `external` | 4 | Git, a file, another tool, or the runtime failed, or an unexpected error | `external`, `unsupported-runtime` |

A case that callers decide on has its own code; every other failure has its category's shared code. An unexpected error is `external`. `unsupported-runtime` has the `details` `required` and `running`. Each module lists only its own codes, with their category and `details`, in its own documentation.

### The `describe` format

`<module> describe --json` prints the contract in one object, read from the same command table as the argument parser and the help text:

- `module` and `version`: the module's name and the version from `package.json`.
- `errors`: every error code with its `category`, `exit_code`, and `meaning`.
- `commands`: every command with its `name`, `usage` (the help line), `summary`, `arguments` (the positional arguments as a JSON Schema array with `prefixItems`), `options` (the `--name value` options as a JSON Schema object, keyed by the name without `--`), `output` (`type`, `object` or `array`, and the `--json` output `fields` with a description each), and `errors` (the codes the command can fail with).

A module may add fields of its own. Without `--json`, `describe` prints the same as prose.
