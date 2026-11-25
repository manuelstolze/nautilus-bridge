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

export function findCharts(runner: Runner, charts: ModuleLocation, text: string): JsonRecord[] {
  const label = "charts find";
  const result = moduleTransport((command, args) => runner.run(command, args))(charts, ["find", text]);
  if (result.code !== 0) throw new ChartCommandError(moduleFailure(result, label), label);
  const catalog = record(parseJson(successful(result, label), label));
  if (!catalog || !Array.isArray(catalog.entries)) throw new Error(`${label} returned an invalid entry list`);
  return catalog.entries.map(record).filter((entry): entry is JsonRecord => entry !== undefined);
}

export function listCharts(runner: Runner, charts: ModuleLocation): JsonRecord[] {
  const label = "charts find";
  const result = moduleTransport((command, args) => runner.run(command, args))(charts, ["find"]);
  if (result.code !== 0) throw new ChartCommandError(moduleFailure(result, label), label);
  const catalog = record(parseJson(successful(result, label), label));
  if (!catalog || !Array.isArray(catalog.entries)) throw new Error(`${label} returned an invalid entry list`);

  const repositories: JsonRecord[] = [];
  for (const value of catalog.entries) {
    const entry = record(value);
    if (!entry || entry.type !== "repository") continue;
    if (typeof entry.id !== "string" || !entry.id) throw new Error(`${label} returned a repository without an ID`);
    const details = showChart(runner, charts, entry.id);
    repositories.push(details.listed ? { ...entry, ...details.entry } : entry);
  }
  return repositories;
}
