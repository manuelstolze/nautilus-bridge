import { hostname as systemHostname } from "node:os";
import type { Environment } from "./types.ts";

// The Logbook's rule for machine names in `claimed-by`.
export const MACHINE_NAME = /^[a-z0-9][a-z0-9.-]{0,62}$/;

export type MachineNameResult = { ok: true; name: string } | { ok: false; error: string };

// The name this machine claims changes with: NAUTILUS_MACHINE when it is set,
// otherwise the lowercased host name.
export function machineName(
  environment: Environment,
  hostname: () => string = systemHostname,
): MachineNameResult {
  const given = environment.NAUTILUS_MACHINE;
  const name = given !== undefined ? given : hostname().toLowerCase();
  if (MACHINE_NAME.test(name)) return { ok: true, name };
  const source = given !== undefined ? "NAUTILUS_MACHINE" : "the host name";
  return {
    ok: false,
    error: `the machine name '${name}' from ${source} is not valid: use lowercase letters, digits, dots, and hyphens, ` +
      "starting with a letter or digit, with at most 63 characters. Set NAUTILUS_MACHINE to a valid name.",
  };
}
