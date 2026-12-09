# Shared Nautilus conventions

These are the shared conventions that every Nautilus module follows: the Bridge, Charts, the Library, the Logbook, and the Lookout. They hold what the modules rely on from each other: the skill layout and the command-line contract. Each module's `CONSTITUTION.md` makes them binding. All other contributing rules, such as branches, commits, versions, the toolchain, repository files, and checks, are in each module's `CONTRIBUTING.md`, aligned across the modules. Each module owns its copy of this document. A change to it may start in any module, and the same change follows in every other module's copy, in that module's own change. Why each module keeps its own copy instead of linking to another module's is in [ADR 0040](adr/0040-module-documentation-is-self-contained.md).

## Skill layout

Skills live in `.agents/skills/` so that they work with any coding agent, and `.claude/skills/` holds one symbolic link per skill. The engineering skills live in `.agents/skills/engineering/`. Each module owns its copy of that folder, as it does of this document: a change to an engineering skill may start in any module, and the same change follows in every other module's copy, in that module's own change. A module that does not yet have `newspaper-code-structure` or `testing-boundaries` adopts each in its own change and links it from its `CONTRIBUTING.md`; for `testing-boundaries`, that `CONTRIBUTING.md` also names the module's boundary files.

## Command-line contract

Every module's command follows this contract. Callers branch on the error code, never on the message ([ADR 0017](adr/0017-module-commands-are-versioned-commands-on-path.md)).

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
- `requires`: every module outputs this object. It lists only Nautilus modules that it checks at runtime and the accepted npm semantic version range for each. It is `{}` when the module checks none.
- `errors`: every error code with its `category`, `exit_code`, and `meaning`.
- `commands`: every command with its `name`, `usage` (the help line), `summary`, `arguments` (the positional arguments as a JSON Schema array with `prefixItems`), `options` (the `--name value` options as a JSON Schema object, keyed by the name without `--`), `output` (`type`, `object` or `array`, and the `--json` output `fields` with a description each), and `errors` (the codes the command can fail with).

A module may add fields of its own. Without `--json`, `describe` prints the same as prose.
