---
name: codebase-design
description: Keeps one source of truth for each rule, parser, and list in a codebase, by finding and reusing existing code before writing new code, reading command-line options with a parser, and deriving repeated facts instead of copying them. Use when adding a parser, scanner, validator, helper, command, command-line option, help text, or any list that mirrors another list, or when a change needs logic that may already exist elsewhere in the repository.
---

# Codebase design

A repository's constitution, ADRs, and documented conventions win over this skill. When they say that two parts must not share code, such as separate packages or modules that never import each other, keep them apart and follow their rule for shared logic.

## Find before you write

Before you write a parser, scanner, validator, matcher, or helper, search the repository for one that already handles the same input:

```sh
grep -rn -i "fence\|parse.*section\|scan" src/
```

Search by what the code handles (`fence`, `frontmatter`, `semver`, `remote url`), not only by the name you would give it. When you find one, call it. When it lacks something you need, extend it there, with a test, so every caller gets the change.

Two pieces of code that read the same format by different rules drift apart: one handles a case the other gets wrong, and the bug shows only for some inputs.

## Read command-line options with a parser

Read options with the repository's own argument parser, or else the platform's: `parseArgs` from `node:util` in Node, `argparse` in Python. Do not write a loop over `argv`. Hand-written loops have printed help when `-h` was the value of another option, refused an option placed before the command's argument, and taken a value that starts with a dash.

```ts
import { parseArgs } from "node:util";

const { values, positionals } = parseArgs({
  args: argv,
  allowPositionals: true,
  options: { force: { type: "boolean", short: "f" }, output: { type: "string" } },
});
```

Catch the parser's error and report it as a usage error.

## Derive repeated facts

When the same fact appears in two places, such as a command list and the help text, a list of fields and its validation, or an error code table and the docs generated from it, keep one place as the source and build the other from it.

```ts
// One table drives both the dispatch and the help text.
const COMMANDS = [
  { name: "list", summary: "List entries", run: list },
  { name: "stats", summary: "Count entries", run: stats },
] as const;

function help(): string {
  return COMMANDS.map((command) => `  ${command.name.padEnd(8)}${command.summary}`).join("\n");
}
```

If you add to one copy of a repeated fact and the other copy is written by hand, replace the hand-written copy with one derived from the source, in the same change.

## Before you finish

- [ ] For each new parser, scanner, validator, or helper: you searched for an existing one and named it, or none exists.
- [ ] No fact you added now lives in two hand-written places.
- [ ] Command-line options are read by a parser, not by a loop over `argv`.
- [ ] Shared code stays within the boundaries the repository allows.
