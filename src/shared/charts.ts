import { parseJson, record, successful } from "./json.ts";
import { runModuleCommand } from "./modules.ts";
import type { JsonRecord, Runner } from "./types.ts";

export type ChartLookup = { listed: false } | { listed: true; entry: JsonRecord };

export function showChart(runner: Runner, chartsPath: string, repository: string): ChartLookup {
  const label = "charts show";
  const result = runModuleCommand(runner, chartsPath, "charts", ["show", repository, "--json"]);
  if (result.code !== 0 && `${result.stdout}\n${result.stderr}`.includes(`unknown entry ID: ${repository}`)) {
    return { listed: false };
  }
  const entry = record(parseJson(successful(result, label), label));
  if (!entry) throw new Error(`${label} returned an invalid record`);
  return { listed: true, entry };
}
