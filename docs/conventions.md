# Shared Nautilus conventions

> This document is copied unchanged into every Nautilus module. Change it in [nautilus-bridge](https://github.com/manuelstolze/nautilus-bridge/blob/main/docs/conventions.md) first, then copy it into each other module in that module's own change. Do not edit a copy.

These are the shared conventions that every Nautilus module follows: the Bridge, Charts, the Library, the Logbook, and the Lookout. They hold what the modules rely on from each other: the skill layout and the command-line contract. Each module's `CONSTITUTION.md` makes them binding. All other contributing rules, such as branches, commits, versions, the toolchain, repository files, and checks, are in each module's `CONTRIBUTING.md`, aligned across the modules. Why the conventions are copied and not linked is in [Bridge ADR 0039](https://github.com/manuelstolze/nautilus-bridge/blob/main/docs/adr/0039-shared-conventions-are-copied-from-the-bridge.md).

## Skill layout

Skills live in `.agents/skills/` so that they work with any coding agent, and `.claude/skills/` holds one symbolic link per skill. The engineering skills live in `.agents/skills/engineering/`. The Bridge's copy is their source: change them in the Bridge first, then copy the folder unchanged into each module:

```bash
rsync -a --delete .agents/skills/engineering/ "$NAUTILUS_HOME/nautilus-<module>/.agents/skills/engineering/"
```

Each module adopts `newspaper-code-structure` in its own change by copying the folder unchanged and linking the skill from its `CONTRIBUTING.md`. Until then, copy the other skills without it:

```bash
rsync -a --delete --exclude newspaper-code-structure .agents/skills/engineering/ "$NAUTILUS_HOME/nautilus-<module>/.agents/skills/engineering/"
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
