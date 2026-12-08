import { listParts } from "./inventory.ts";

// Returns the problems of the whole inventory: needs that name no part, and names used twice.
export function checkInventory(dir: string): string[] {
  const parts = listParts(dir);
  const ids = new Set(parts.map((part) => part.id));
  const problems: string[] = [];
  for (const part of parts) {
    for (const need of part.needs)
      if (!ids.has(need)) problems.push(`${part.id} needs ${need}, which is not in the inventory`);
  }
  const seen = new Map<string, string>();
  for (const part of parts) {
    const other = seen.get(part.name);
    if (other) problems.push(`${part.id} and ${other} share the name ${part.name}`);
    seen.set(part.name, part.id);
  }
  return problems;
}
