---
status: accepted
---

# Oxlint's type-aware linting replaces ESLint

ESLint parsed the Bridge's TypeScript with a Babel parser, so it ran no type-aware rules: a forgotten `await` in the watcher or the viewer, a promise passed where a callback is expected, or a `switch` that misses a case passed `npm run check`. The rules that catch these, `no-floating-promises`, `no-misused-promises`, and `switch-exhaustiveness-check`, need type information. The Bridge stays on TypeScript 7, which ships no JavaScript API, and typescript-eslint supports only TypeScript below 6.1. Oxlint's type-aware mode runs on `oxlint-tsgolint`, which is built on the TypeScript 7 compiler.

A time-boxed spike tested Oxlint against this gate: the three rules run on `src` and `tests` as the lint step of `npm run check`, every finding is fixed or recorded as a real bug that was fixed, and the lint step finishes in under 10 seconds. The spike passed:

- **The three rules run on `src` and `tests`.** Oxlint 1.96 with `oxlint-tsgolint` 7.0 runs them with `--type-aware`, configured in `.oxlintrc.json`, as `npm run lint`, the first step of `npm run check`.
- **Every finding was fixed.** `switch-exhaustiveness-check` found two switches whose `default` branch covered the missing cases. Each now lists its cases, and neither was a bug. `no-floating-promises` reported each top-level `test(...)` call from `node:test`, whose returned promise the test runner tracks. The rule's `allowForKnownSafeCalls` option marks `node:test`'s functions as safe, and an un-awaited promise inside a test still fails the lint. `no-misused-promises` found nothing.
- **The lint step takes about 0.5 seconds.** `npm run lint` took 0.42 to 0.46 seconds over three runs on the change owner's machine.

So Oxlint replaces ESLint. `.oxlintrc.json` turns on the three rules and every rule of ESLint's recommended set that Oxlint offers, with the same exceptions as before: `no-control-regex`, `no-regex-spaces`, and `no-useless-escape` stay off for the escape codes and spacing in terminal tests, and `no-undef` and `no-unused-vars` apply only to JavaScript files, since the compiler checks both in TypeScript. Oxlint does not offer `no-dupe-args` or `no-octal`. Both are syntax errors in the strict-mode ES modules the Bridge uses. `eslint.config.js`, `eslint`, `@eslint/js`, `@babel/eslint-parser`, `@babel/preset-typescript`, and `globals` are gone.

The other Nautilus modules adopt the same linter in their own changes.

## Considered options

- **Oxlint's type-aware mode on TypeScript 7, replacing ESLint (chosen).** One fast linter with the type-aware rules and no compiler downgrade; the cost is a younger tool whose type-aware mode is newer than typescript-eslint.
- **typescript-eslint on TypeScript 6.** Rejected: it pins five modules to a release line that is being wound down, only to run a linter.
- **Deferring type-aware rules.** Rejected: the mistakes they catch are the ones implementation agents make, and the spike showed they cost under a second.
- **Running ESLint and Oxlint side by side.** Rejected: two linters with overlapping rules, two configurations, and the Babel parser kept only for rules Oxlint already runs.
