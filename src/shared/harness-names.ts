// The harness types the Bridge can start, in the order the commands list them.
// The first entry is the default. src/stations/helm/harness-types.ts adds the
// picker key of each and scripts/start-agent.sh copies the list; a test checks
// both. This file is in shared/ because shared code, such as the command
// schemas and the settings, may not import station code.
export const HARNESS_TYPE_NAMES = ["pi", "claude", "copilot"] as const;
export type HarnessType = (typeof HARNESS_TYPE_NAMES)[number];

export function isHarnessType(value: string): value is HarnessType {
  return (HARNESS_TYPE_NAMES as readonly string[]).includes(value);
}
