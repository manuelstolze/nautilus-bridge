import { createHash } from "node:crypto";
import type { SettingsRead } from "../../shared/settings.ts";

// Harness types offered by the harness picker, with its keys. The first entry
// is the default. Keep in sync with HARNESS_TYPES in scripts/start-agent.sh.
export const HARNESS_TYPES = [
  { name: "pi", key: "p" },
  { name: "claude", key: "c" },
] as const;
export type HarnessType = (typeof HARNESS_TYPES)[number]["name"];
export const DEFAULT_HARNESS_TYPE: HarnessType = HARNESS_TYPES[0].name;
export const HARNESS_TYPE_NAMES = HARNESS_TYPES.map((agent) => agent.name);

export function isHarnessType(value: string): value is HarnessType {
  return (HARNESS_TYPE_NAMES as string[]).includes(value);
}

export type HarnessDefaults = {
  harnessType: HarnessType;
  harnessModel: string;
  harnessTypeSaved: boolean;
  harnessModelSaved: boolean;
};

export function defaultHarness(settings: SettingsRead): HarnessDefaults {
  return {
    harnessType: settings.defaults.harnessType ? DEFAULT_HARNESS_TYPE : settings.settings.harnessType,
    harnessModel: settings.defaults.harnessModel ? "default" : settings.settings.harnessModel,
    harnessTypeSaved: !settings.defaults.harnessType,
    harnessModelSaved: !settings.defaults.harnessModel,
  };
}

// Herdr's rule for agent names, from its invalid_agent_name error.
// herdrAgentName always builds a name that matches it.
const HERDR_AGENT_NAME_MAX = 32;
const HERDR_AGENT_NAME_HASH = 6;
export const HERDR_AGENT_NAME = new RegExp(`^[a-z][a-z0-9_-]{0,${HERDR_AGENT_NAME_MAX - 1}}$`);

// Herdr agent names are unique across Herdr, so name the agent after the change.
// A recorded ID, which CHANGE_ID has checked, always fits in lowercase. An
// unrecorded ID joins its two kebab-case parts with "_", which neither part
// contains, so short names differ for different IDs; a leading digit gets
// "u_", and a long name is cut and ends in a short hash of the change ID. In
// rare cases a cut name equals another name; Herdr then refuses the start.
export function herdrAgentName(changeId: string, unrecorded: boolean): string {
  if (!unrecorded) return changeId.toLowerCase();
  let name = changeId.replace("/", "_");
  if (/^[0-9]/.test(name)) name = `u_${name}`;
  if (name.length <= HERDR_AGENT_NAME_MAX) return name;
  const hash = createHash("sha256").update(changeId).digest("hex").slice(0, HERDR_AGENT_NAME_HASH);
  return `${name.slice(0, HERDR_AGENT_NAME_MAX - HERDR_AGENT_NAME_HASH - 1)}_${hash}`;
}
