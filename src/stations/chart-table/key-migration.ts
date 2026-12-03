import { bridgeError, errorExitCode } from "../../shared/errors.ts";
import type { BridgeError } from "../../shared/errors.ts";
import { ChartCommandError, listCatalogs } from "../../shared/charts.ts";
import { parseJson, record, successful } from "../../shared/json.ts";
import { createLogbook, type ChangeSummary, type Logbook, type LogbookKeyRecord } from "../../shared/logbook.ts";
import { moduleFailure, moduleTransport } from "../../shared/modules.ts";
import { CHANGE_ID, type ModuleDiscovery, type ModuleLocation, type Runner } from "../../shared/types.ts";
import { checkModuleVersion, MODULE_VERSION_RANGES, type ModuleName } from "../../shared/versions.ts";

// A Charts repository entry and the catalog that lists it.
export type ChartsRepository = { id: string; catalog: string; key: string | null };
// Logbook volume for each Charts catalog, from `--map <catalog>=<volume>,...`.
export type CatalogVolumeMap = Record<string, string>;
export type KeyMigrationItem =
  | { kind: "add-from-folders"; repository: string; key: string; volume: string }
  | { kind: "add-from-charts"; repository: string; key: string; volume: string; catalog: string }
  | { kind: "mismatch"; repository: string; key: string; chartsKey: string }
  | { kind: "conflict"; repository: string; key: string; reason: string }
  | { kind: "skip"; repository: string; key: string };
export type KeyMigrationPlan = { items: KeyMigrationItem[]; unmappedCatalogs: string[] };
export type KeyMigrationDependencies = {
  runner: Runner;
  modules: ModuleDiscovery;
  logbook?: Logbook;
  stdout: (text: string) => void;
  stderr: (text: string) => void;
};

// Exit codes: 0 when every item is fine, 1 for usage errors and a refused
// plan, 3 when an add failed, and 4 when a module cannot be read.
export const KEY_MIGRATION_EXIT = { ok: 0, usage: 1, failed: 3, external: 4 } as const;

// Runs the one-time key migration: reads Charts and the Logbook through their
// commands, prints the plan, and with --apply adds the planned key records.
export async function runKeyMigration(args: string[], dependencies: KeyMigrationDependencies): Promise<number> {
  const { stdout, stderr } = dependencies;
  let parsed: { map: CatalogVolumeMap; apply: boolean } | "help";
  try {
    parsed = parseKeyMigrationArgs(args);
  } catch (error) {
    stderr(`${error instanceof Error ? error.message : String(error)}\n${keyMigrationUsage()}\n`);
    return KEY_MIGRATION_EXIT.usage;
  }
  if (parsed === "help") {
    stdout(`${keyMigrationUsage()}\n`);
    return KEY_MIGRATION_EXIT.ok;
  }

  let state: { charts: ChartsRepository[]; changes: ChangeSummary[]; keyRecords: LogbookKeyRecord[]; logbook: Logbook };
  try {
    state = await readState(dependencies);
  } catch (error) {
    const failure = error instanceof ChartCommandError ? error.failure : migrationError(error);
    stderr(`${error instanceof Error ? error.message : failure.message}\n`);
    return errorExitCode(failure);
  }

  const plan = planKeyMigration(state.charts, state.changes, state.keyRecords, parsed.map);
  if (plan.unmappedCatalogs.length > 0) {
    stderr(`Refused: --map has no volume for catalog ${plan.unmappedCatalogs.join(", ")}, which holds keys to add. Nothing was written.\n`);
    return KEY_MIGRATION_EXIT.usage;
  }
  for (const item of plan.items) stdout(`${planLine(item)}\n`);
  const adds = plan.items.filter(isAdd);
  if (!parsed.apply) {
    stdout(`Dry run: ${adds.length} key${adds.length === 1 ? "" : "s"} to add. Nothing was written; run again with --apply to add them.\n`);
    return KEY_MIGRATION_EXIT.ok;
  }

  let failed = 0;
  for (const item of adds) {
    const added = await state.logbook.addKey(item.key, { repository: item.repository, volume: item.volume });
    if (added.ok) {
      stdout(`added ${item.repository} ${item.key} volume=${item.volume}\n`);
    } else {
      failed += 1;
      stderr(`failed ${item.repository} ${item.key}: ${added.error}\n`);
    }
  }
  stdout(`Added ${adds.length - failed} key${adds.length - failed === 1 ? "" : "s"}; ${failed} failed.\n`);
  return failed > 0 ? KEY_MIGRATION_EXIT.failed : KEY_MIGRATION_EXIT.ok;
}

// Plans the migration without running a command. Keys from change folders
// come first, because change IDs already use them; a differing Charts key is
// reported as a mismatch (D5). Charts keys of repositories without changes
// follow, in the volume mapped from their catalog. Repositories with a key
// record are skipped, so a second run adds nothing.
export function planKeyMigration(
  chartsRepositories: ChartsRepository[],
  changes: ChangeSummary[],
  keyRecords: LogbookKeyRecord[],
  map: CatalogVolumeMap,
): KeyMigrationPlan {
  const items: KeyMigrationItem[] = [];
  const unmapped = new Set<string>();
  const recorded = new Map(keyRecords.map((item) => [item.repository, item]));
  const holders = new Map<string, string>();
  for (const keyRecord of keyRecords) {
    for (const range of keyRecord.ranges) holders.set(range.key, keyRecord.repository);
    holders.set(keyRecord.key, keyRecord.repository);
  }
  const charts = new Map<string, ChartsRepository>();
  for (const repository of chartsRepositories) if (!charts.has(repository.id)) charts.set(repository.id, repository);

  const folders = changeFolders(changes);
  for (const [repository, folder] of [...folders].sort(([left], [right]) => left.localeCompare(right))) {
    const keyRecord = recorded.get(repository);
    if (keyRecord) {
      items.push({ kind: "skip", repository, key: keyRecord.key });
      continue;
    }
    const conflict = folderConflict(repository, folder, holders);
    if (conflict) {
      items.push(conflict);
      continue;
    }
    const key = [...folder.keys][0];
    const volume = [...folder.volumes][0] as string;
    holders.set(key, repository);
    items.push({ kind: "add-from-folders", repository, key, volume });
    const chartsKey = charts.get(repository)?.key;
    if (chartsKey && chartsKey !== key) items.push({ kind: "mismatch", repository, key, chartsKey });
  }

  const chartsOnly = [...charts.values()]
    .filter((repository) => repository.key !== null && !folders.has(repository.id))
    .sort((left, right) => left.id.localeCompare(right.id));
  for (const repository of chartsOnly) {
    const key = repository.key as string;
    const keyRecord = recorded.get(repository.id);
    if (keyRecord) {
      items.push({ kind: "skip", repository: repository.id, key: keyRecord.key });
      continue;
    }
    const holder = holders.get(key);
    if (holder !== undefined && holder !== repository.id) {
      items.push({ kind: "conflict", repository: repository.id, key, reason: `${holder} already holds ${key}` });
      continue;
    }
    const volume = map[repository.catalog];
    if (volume === undefined) {
      unmapped.add(repository.catalog);
      continue;
    }
    holders.set(key, repository.id);
    items.push({ kind: "add-from-charts", repository: repository.id, key, volume, catalog: repository.catalog });
  }
  return { items, unmappedCatalogs: [...unmapped].sort() };
}

export function parseKeyMigrationArgs(args: string[]): { map: CatalogVolumeMap; apply: boolean } | "help" {
  if (args.includes("--help") || args.includes("-h")) return "help";
  let mapValue: string | undefined;
  let apply = false;
  for (let index = 0; index < args.length; index += 1) {
    const argument = args[index];
    if (argument === "--apply") {
      apply = true;
    } else if (argument === "--map") {
      if (mapValue !== undefined) throw new Error("--map is given more than once");
      mapValue = args[index + 1];
      if (mapValue === undefined || mapValue.startsWith("--")) throw new Error("--map requires <catalog>=<volume>,...");
      index += 1;
    } else {
      throw new Error(`unknown argument: ${argument}`);
    }
  }
  if (mapValue === undefined) throw new Error("--map is required");
  return { map: parseCatalogVolumeMap(mapValue), apply };
}

export function keyMigrationUsage(): string {
  return [
    "Usage: npm run migrate-keys -- --map <catalog>=<volume>,... [--apply]",
    "",
    "Copies repository keys into Logbook key records, once. Prints the plan by default.",
    "",
    "Options:",
    "  --map <pairs>   The Logbook volume for each Charts catalog that holds a key to add.",
    "  --apply         Run `logbook key add` for each planned add.",
    "  -h, --help      Show this help.",
  ].join("\n");
}

function parseCatalogVolumeMap(value: string): CatalogVolumeMap {
  const map: CatalogVolumeMap = {};
  for (const pair of value.split(",")) {
    const match = /^([^=\s]+)=([^=\s]+)$/.exec(pair.trim());
    if (!match) throw new Error(`--map pair "${pair}" is not <catalog>=<volume>`);
    const [, catalog, volume] = match;
    if (Object.hasOwn(map, catalog)) throw new Error(`--map names catalog ${catalog} more than once`);
    map[catalog] = volume;
  }
  return map;
}

async function readState(dependencies: KeyMigrationDependencies): Promise<{
  charts: ChartsRepository[];
  changes: ChangeSummary[];
  keyRecords: LogbookKeyRecord[];
  logbook: Logbook;
}> {
  const { runner, modules } = dependencies;
  await requireModule(runner, modules.charts, "charts");
  await requireModule(runner, modules.logbook, "logbook");
  const charts = listCatalogs(runner, modules.charts)
    .flatMap((catalog) => catalogRepositories(runner, modules.charts, catalog));
  const logbook = dependencies.logbook ?? createLogbook(
    modules.logbook,
    moduleTransport((command, args, env) => Promise.resolve(runner.run(command, args, env ? { env } : undefined))),
  );
  const changes = await logbook.list();
  if (!changes.ok) throw new Error(changes.error);
  const keyRecords = await logbook.keys();
  if (!keyRecords.ok) throw new Error(keyRecords.error);
  return { charts, changes: changes.value, keyRecords: keyRecords.value, logbook };
}

async function requireModule(runner: Runner, location: ModuleLocation, module: ModuleName): Promise<void> {
  if (!location.available) throw new Error(`${module} is not available: ${location.unavailableReason ?? "command was not found"}`);
  const version = await checkModuleVersion(location, module, (command, args) => runner.run(command, args));
  if (!version.supported) {
    throw new Error(`${module} ${version.version ?? "version"} is not supported; supported range is ${MODULE_VERSION_RANGES[module]}`);
  }
}

function catalogRepositories(runner: Runner, charts: ModuleLocation, catalog: string): ChartsRepository[] {
  const label = "charts find";
  const result = moduleTransport((command, args) => runner.run(command, args))(charts, ["find", "--catalog", catalog]);
  if (result.code !== 0) throw new ChartCommandError(moduleFailure(result, label), label);
  const entries = record(parseJson(successful(result, label), label))?.entries;
  if (!Array.isArray(entries)) throw new Error(`${label} returned an invalid entry list`);
  return entries.flatMap((value) => {
    const entry = record(value);
    if (entry?.type !== "repository" || typeof entry.id !== "string" || !entry.id) return [];
    const key = typeof entry.key === "string" && entry.key.trim() ? entry.key.trim() : null;
    return [{ id: entry.id, catalog, key }];
  });
}

function migrationError(error: unknown): BridgeError {
  return bridgeError("external", error instanceof Error ? error.message : String(error));
}

function planLine(item: KeyMigrationItem): string {
  switch (item.kind) {
    case "add-from-folders": return `add-from-folders ${item.repository} ${item.key} volume=${item.volume}`;
    case "add-from-charts": return `add-from-charts ${item.repository} ${item.key} volume=${item.volume} catalog=${item.catalog}`;
    case "mismatch": return `mismatch ${item.repository} folders=${item.key} charts=${item.chartsKey}; the folder key is added`;
    case "conflict": return `conflict ${item.repository} ${item.key}: ${item.reason}; skipped`;
    case "skip": return `skip ${item.repository} ${item.key}: already recorded`;
  }
}

function isAdd(item: KeyMigrationItem): item is Extract<KeyMigrationItem, { kind: "add-from-folders" | "add-from-charts" }> {
  return item.kind === "add-from-folders" || item.kind === "add-from-charts";
}

// The keys and volumes each repository's change folders use.
function changeFolders(changes: ChangeSummary[]): Map<string, { keys: Set<string>; volumes: Set<string | null> }> {
  const folders = new Map<string, { keys: Set<string>; volumes: Set<string | null> }>();
  for (const change of changes) {
    if (!CHANGE_ID.test(change.id)) continue;
    const folder = folders.get(change.repository) ?? { keys: new Set<string>(), volumes: new Set<string | null>() };
    folder.keys.add(change.id.slice(0, change.id.lastIndexOf("-")));
    folder.volumes.add(change.volume);
    folders.set(change.repository, folder);
  }
  return folders;
}

// A repository whose change folders cannot give one key in one volume, or
// whose key another repository holds, is left for the change owner.
function folderConflict(
  repository: string,
  folder: { keys: Set<string>; volumes: Set<string | null> },
  holders: Map<string, string>,
): KeyMigrationItem | undefined {
  const keys = [...folder.keys].sort();
  const key = keys[0];
  if (keys.length > 1) {
    return { kind: "conflict", repository, key, reason: `change folders use several keys (${keys.join(", ")})` };
  }
  const volumes = [...folder.volumes];
  if (volumes.length > 1 || volumes[0] === null) {
    return { kind: "conflict", repository, key, reason: "change folders are not in exactly one volume" };
  }
  const holder = holders.get(key);
  if (holder !== undefined && holder !== repository) {
    return { kind: "conflict", repository, key, reason: `${holder} already holds ${key}` };
  }
  return undefined;
}
