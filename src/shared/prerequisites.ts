export type BlockingPrerequisite = { id: string; reason: string };

function prerequisiteList(value: unknown): unknown[] | undefined {
  if (Array.isArray(value)) return value;
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const prerequisites = (value as Record<string, unknown>).prerequisites;
  return Array.isArray(prerequisites) ? prerequisites : undefined;
}

export function blockingPrerequisites(value: unknown): BlockingPrerequisite[] {
  const prerequisites = prerequisiteList(value);
  if (!prerequisites) return [];

  const blocking: BlockingPrerequisite[] = [];
  for (const value of prerequisites) {
    if (!value || typeof value !== "object" || Array.isArray(value)) continue;
    const prerequisite = value as Record<string, unknown>;
    if (typeof prerequisite.id !== "string" || prerequisite.status === "done") continue;
    const reason =
      prerequisite.status === null
        ? "not in the Logbook"
        : typeof prerequisite.status === "string"
          ? prerequisite.status
          : "unknown status";
    blocking.push({ id: prerequisite.id, reason });
  }
  return blocking;
}

export function blockedMessage(changeId: string, blocking: BlockingPrerequisite[]): string {
  const prerequisites = blocking.map(({ id, reason }) => `${id} (${reason})`).join(", ");
  return `${changeId} is blocked by its prerequisites: ${prerequisites}. Nothing was delegated.`;
}
