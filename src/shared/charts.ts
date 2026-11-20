import { parseJson, record, successful } from "./json.ts";
import { moduleFailure, moduleTransport } from "./modules.ts";
import type { JsonRecord, ModuleLocation, Runner } from "./types.ts";

export type ChartLookup = { listed: false } | { listed: true; entry: JsonRecord };

export function showChart(runner: Runner, charts: ModuleLocation, repository: string): ChartLookup {
  const label = "charts show";
  const result = moduleTransport((command, args) => runner.run(command, args))(charts, ["show", repository]);
  if (result.code !== 0 && moduleFailure(result, label).code === "entry-not-found") {
    return { listed: false };
  }
  const entry = record(parseJson(successful(result, label), label));
  if (!entry) throw new Error(`${label} returned an invalid record`);
  return { listed: true, entry };
}
