---
name: newspaper-code-structure
description: "Order TypeScript files top-down like a newspaper article: imports, exported types and constants, the exported entry point, then private helpers below their first caller in call order. Use when writing or substantially changing TypeScript source code."
---

# Newspaper code structure

Arrange a TypeScript file like a newspaper article. Put imports first. Then put exported types and constants that readers need to understand the entry point. Next put exported functions and classes, with the exported entry point first. Put private helpers below their first caller, in call order. Put private types and constants in the detail section just above their first user. This step-down order lets readers follow the file from its public entry point into its detail.

Write helpers below their callers as `function` declarations. JavaScript hoisting makes these calls safe before the helper's definition. Use `const` arrow functions only for inline callbacks.

Apply this convention to new code and to code that a change adds, moves, or substantially rewrites. Leave untouched existing code in its current order.

## File size

The linter warns about each source file over 500 lines, counting every line. The warning never fails the check, and test files are not checked. A file over the limit is a candidate for a split by responsibility: split it when a change already reworks it, not only to clear the warning.

## Example

The exported entry point comes first. Its helpers follow below it in call order.

```ts
export function publishEdition(raw: string): string {
  const title = extractTitle(raw);
  return formatEdition(title);
}

function extractTitle(raw: string): string {
  return raw.split("\n", 1)[0] ?? "";
}

function formatEdition(title: string): string {
  return `Edition: ${title}`;
}
```
