import { bridgeError } from "./errors.ts";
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

export function listCatalogs(runner: Runner, charts: ModuleLocation): string[] {
  const label = "charts catalog list";
  const result = moduleTransport((command, args) => runner.run(command, args))(charts, ["catalog", "list"]);
  if (result.code !== 0) throw new ChartCommandError(moduleFailure(result, label), label);

  let response: JsonRecord | undefined;
  try {
    response = record(parseJson(successful(result, label), label));
  } catch (error) {
    throw new ChartCommandError(bridgeError("external", error instanceof Error ? error.message : String(error)), label);
  }

  if (!response || !Array.isArray(response.catalogs)) {
    throw new ChartCommandError(bridgeError("external", "catalog list returned an invalid catalog list"), label);
  }
  const names: string[] = [];
  for (const value of response.catalogs) {
    const catalog = record(value);
    if (
      !catalog ||
      typeof catalog.name !== "string" ||
      catalog.name.length === 0 ||
      typeof catalog.path !== "string" ||
      !(typeof catalog.remote === "string" || catalog.remote === null)
    ) {
      throw new ChartCommandError(bridgeError("external", "catalog list returned an invalid catalog record"), label);
    }
    names.push(catalog.name);
  }
  if (names.length === 0) {
    throw new ChartCommandError(
      bridgeError("external", "No catalogs are registered. Run `charts catalog create` or `charts catalog clone` first."),
      label,
    );
  }
  return names;
}

function findChartsInCatalog(
  runner: Runner,
  charts: ModuleLocation,
  text: string | undefined,
  catalogName: string,
): JsonRecord[] {
  const label = "charts find";
  const args = text === undefined ? ["find", "--catalog", catalogName] : ["find", text, "--catalog", catalogName];
  const result = moduleTransport((command, commandArgs) => runner.run(command, commandArgs))(charts, args);
  if (result.code !== 0) throw new ChartCommandError(moduleFailure(result, label), label);
  const catalog = record(parseJson(successful(result, label), label));
  if (!catalog || !Array.isArray(catalog.entries)) throw new Error(`${label} returned an invalid entry list`);
  return catalog.entries.map(record).filter((entry): entry is JsonRecord => entry !== undefined);
}

export function findCharts(runner: Runner, charts: ModuleLocation, text: string): JsonRecord[] {
  return listCatalogs(runner, charts).flatMap((name) => findChartsInCatalog(runner, charts, text, name));
}

export function listCharts(runner: Runner, charts: ModuleLocation): JsonRecord[] {
  const entries = listCatalogs(runner, charts).flatMap((name) => findChartsInCatalog(runner, charts, undefined, name));
  const repositories: JsonRecord[] = [];
  for (const entry of entries) {
    if (entry.type !== "repository") continue;
    if (typeof entry.id !== "string" || !entry.id) throw new Error("charts find returned a repository without an ID");
    const details = showChart(runner, charts, entry.id);
    repositories.push(details.listed ? { ...entry, ...details.entry } : entry);
  }
  return repositories;
}
