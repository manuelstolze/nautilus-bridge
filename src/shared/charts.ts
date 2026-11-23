import { parseJson, record, successful } from "./json.ts";
import { moduleFailure, moduleTransport } from "./modules.ts";
import type { BridgeError } from "./errors.ts";
import type { JsonRecord, ModuleLocation, Runner } from "./types.ts";

export type ChartLookup = { listed: false } | { listed: true; entry: JsonRecord };

export class ChartCommandError extends Error {
  readonly failure: BridgeError;

  constructor(failure: BridgeError, label: string) {
    super(failure.message.startsWith(`${label} failed:`) ? failure.message : `${label} failed: ${failure.message}`);
    this.failure = failure;
  }
}

export function showChart(runner: Runner, charts: ModuleLocation, repository: string): ChartLookup {
  const label = "charts show";
  const result = moduleTransport((command, args) => runner.run(command, args))(charts, ["show", repository]);
  if (result.code !== 0) {
    const failure = moduleFailure(result, label);
    if (failure.code === "entry-not-found") return { listed: false };
    throw new ChartCommandError(failure, label);
  }
  const entry = record(parseJson(successful(result, label), label));
  if (!entry) throw new Error(`${label} returned an invalid record`);
  return { listed: true, entry };
}
