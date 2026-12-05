import { bridgeError, type BridgeError } from "./errors.ts";
import { parseJson, record, requireObject } from "./json.ts";
import { moduleFailure } from "./modules.ts";
import type { ModuleRunner } from "./modules.ts";
import type { CommandResult, JsonRecord, ModuleLocation } from "./types.ts";

export type LogbookResult<T> =
  { ok: true; value: T; warnings: string[] } | { ok: false; error: string; failure?: BridgeError; warnings: string[] };

export type LogbookDocument = {
  text: string;
  body: string;
  status: string;
  frontmatter: JsonRecord;
};

export type RecordedFields = {
  remote?: string;
  branch?: string;
  mergeRequest?: string;
  mergeRequestStatus?: string;
  harnessType?: string;
  harnessModel?: string;
  reviewRequest?: "yes" | "no";
};

export type LogbookDocumentName = "spec" | "plan" | "tasks";
export type LogbookPrerequisite = { id: string; status: string | null };
export type ChangeSummary = {
  id: string;
  // The Logbook volume that holds the change, null from a Logbook without
  // volumes.
  volume: string | null;
  repository: string;
  slug: string;
  ticket: string | null;
  remote: string | null;
  branch: string | null;
  documents: Record<LogbookDocumentName, string | undefined>;
  mergeRequest: string | null;
  mergeRequestStatus: string | null;
  prerequisites: LogbookPrerequisite[];
  queued: boolean;
  claimedBy: string | null;
  harnessType: string | null;
  harnessModel: string | null;
  reviewRequest: boolean;
  targetMachine: string | null;
};
// Where the change's documents live on its volume's remote, at the volume
// commit that `logbook show` read.
export type RemoteLocation = {
  remote: string;
  commit: string;
  paths: Record<LogbookDocumentName, string>;
};
export type Change = ChangeSummary & {
  // undefined from a Logbook without the field or with a malformed value, and
  // null when the volume has no remote.
  remoteLocation?: RemoteLocation | null;
};
export type VolumeSyncState = "none" | "synced" | "ahead" | "behind" | "diverged" | "off";
export type VolumeSync = {
  state: VolumeSyncState;
  ahead?: number | undefined;
  behind?: number | undefined;
  lastFetchSecondsAgo?: number | undefined;
};
export type LogbookVolume = { name: string; sync?: VolumeSync };
// A repository's key record: its current key and the change-number ranges
// each key covers, with last null for the open range.
export type LogbookKeyRange = { key: string; first: number; last: number | null };
export type LogbookKeyRecord = { repository: string; volume: string; key: string; ranges: LogbookKeyRange[] };
export type LogbookCheck = { ok?: boolean | undefined; errors: string[]; warnings: string[] };
export type LogbookWriteResult = { id?: string | undefined };
// A claim the Logbook refused: another machine holds the change, or no claim
// was made because the push was rejected or the remote cannot be reached.
// Any other failure is a hard error with refused false.
export type ClaimResult =
  | { ok: true; value: LogbookWriteResult; warnings: string[] }
  | { ok: false; error: string; refused: boolean; failure?: BridgeError | undefined; warnings: [] };
export type ClaimFields = { machine: string; remote?: string; branch?: string };
export type LogbookTransport = (
  module: ModuleLocation,
  args: string[],
  env?: NodeJS.ProcessEnv,
) => Promise<CommandResult>;
export type LogbookRunner = ModuleRunner<Promise<CommandResult>>;
export type Logbook = {
  show(changeId: string): Promise<LogbookResult<Change>>;
  list(options?: { syncNow?: true }): Promise<LogbookResult<ChangeSummary[]>>;
  check(): Promise<LogbookResult<LogbookCheck>>;
  volumes(): Promise<LogbookResult<LogbookVolume[]>>;
  keys(options?: { repository?: string }): Promise<LogbookResult<LogbookKeyRecord[]>>;
  addKey(key: string, options: { repository: string; volume?: string }): Promise<LogbookResult<LogbookKeyRecord>>;
  document(changeId: string, name: LogbookDocumentName): Promise<LogbookResult<LogbookDocument>>;
  record(changeId: string, fields: RecordedFields): Promise<LogbookResult<LogbookWriteResult>>;
  done(changeId: string): Promise<LogbookResult<LogbookWriteResult>>;
  claim(changeId: string, fields: ClaimFields): Promise<ClaimResult>;
  queue(changeId: string, options?: { machine?: string }): Promise<LogbookResult<LogbookWriteResult>>;
  unqueue(changeId: string): Promise<LogbookResult<LogbookWriteResult>>;
};

const CLAIM_REFUSAL_CODES = ["claim-held", "claim-raced", "push-rejected", "remote-unreachable"];

function shellArgument(value: string): string {
  if (/^[A-Za-z0-9_./:@+-]+$/.test(value)) return value;
  return `'${value.replaceAll("'", "'\\''")}'`;
}

export function logbookShellCommand(module: ModuleLocation, args: string[]): string {
  return [module.command, ...module.args, ...args, "--json"].map(shellArgument).join(" ");
}

function stringValue(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

function documentStatuses(value: unknown): Record<LogbookDocumentName, string | undefined> {
  const documents = record(value);
  const status = (name: LogbookDocumentName): string | undefined => {
    const value = record(documents?.[name])?.status;
    return typeof value === "string" ? value : undefined;
  };
  return { spec: status("spec"), plan: status("plan"), tasks: status("tasks") };
}

function parsePrerequisites(value: unknown): LogbookPrerequisite[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((item) => {
    const prerequisite = record(item);
    if (typeof prerequisite?.id !== "string") return [];
    const status = prerequisite.status;
    return [
      {
        id: prerequisite.id,
        status: typeof status === "string" || status === null ? status : "unknown status",
      },
    ];
  });
}

function parseSummary(value: unknown): ChangeSummary | undefined {
  const item = record(value);
  if (
    !item ||
    typeof item.id !== "string" ||
    typeof item.repository !== "string" ||
    typeof item.slug !== "string" ||
    !record(item.documents)
  )
    return undefined;
  return {
    id: item.id,
    volume: stringValue(item.volume),
    repository: item.repository,
    slug: item.slug,
    ticket: stringValue(item.ticket),
    remote: stringValue(item.remote),
    branch: stringValue(item.branch),
    documents: documentStatuses(item.documents),
    mergeRequest: stringValue(item.merge_request),
    mergeRequestStatus: stringValue(item.merge_request_status),
    prerequisites: parsePrerequisites(item.prerequisites),
    queued: item.queued === true,
    claimedBy: stringValue(item.claimed_by),
    harnessType: stringValue(item.harness_type),
    harnessModel: stringValue(item.harness_model),
    reviewRequest: item.review_request === "yes",
    targetMachine: stringValue(item.target_machine),
  };
}

function parseRemoteLocation(value: unknown): RemoteLocation | null | undefined {
  if (value === null) return null;
  const item = record(value);
  const paths = record(item?.paths);
  if (!item || !paths || typeof item.remote !== "string" || typeof item.commit !== "string") return undefined;
  const { spec, plan, tasks } = paths;
  if (typeof spec !== "string" || typeof plan !== "string" || typeof tasks !== "string") return undefined;
  return { remote: item.remote, commit: item.commit, paths: { spec, plan, tasks } };
}

function parseChange(value: unknown): Change {
  const item = requireObject(value, "Logbook show returned an invalid record");
  if (typeof item.repository !== "string" || !item.repository.trim()) {
    throw new Error("Logbook show returned no repository");
  }
  if (!record(item.documents)) throw new Error("Logbook show returned no documents");
  const summary = parseSummary(item);
  if (!summary) throw new Error("Logbook show returned an invalid record");
  const remoteLocation = parseRemoteLocation(item.remote_location);
  return remoteLocation === undefined ? summary : { ...summary, remoteLocation };
}

function parseCheck(value: unknown): LogbookCheck {
  const item = requireObject(value, "Logbook check returned an invalid record");
  return {
    ok: typeof item.ok === "boolean" ? item.ok : undefined,
    errors: Array.isArray(item.errors) ? item.errors.filter((entry): entry is string => typeof entry === "string") : [],
    warnings: Array.isArray(item.warnings)
      ? item.warnings.filter((entry): entry is string => typeof entry === "string")
      : [],
  };
}

const VOLUME_SYNC_STATES = new Set<VolumeSyncState>(["none", "synced", "ahead", "behind", "diverged", "off"]);

function parseVolumeSync(value: unknown): VolumeSync | undefined {
  const item = record(value);
  if (!item || typeof item.state !== "string" || !VOLUME_SYNC_STATES.has(item.state as VolumeSyncState)) {
    return undefined;
  }
  const number = (key: string): number | undefined =>
    typeof item[key] === "number" && Number.isFinite(item[key]) ? item[key] : undefined;
  return {
    state: item.state as VolumeSyncState,
    ahead: number("ahead"),
    behind: number("behind"),
    lastFetchSecondsAgo: number("last_fetch_seconds_ago"),
  };
}

// Older Logbooks do not include sync data, so keep the volume name and omit
// sync when it is missing or has an unknown state.
function parseVolumes(value: unknown): LogbookVolume[] {
  if (!Array.isArray(value)) throw new Error("Logbook volumes returned no volume list");
  return value.flatMap((item) => {
    const volume = record(item);
    if (typeof volume?.name !== "string") return [];
    const sync = parseVolumeSync(volume.sync);
    return [{ name: volume.name, ...(sync ? { sync } : {}) }];
  });
}

function parseKeyRecords(value: unknown): LogbookKeyRecord[] {
  if (!Array.isArray(value)) throw new Error("Logbook key list returned no key record list");
  return value.map((item) => parseKeyRecord(item, "Logbook key list"));
}

function parseKeyRecord(value: unknown, label: string): LogbookKeyRecord {
  const keyRecord = record(value);
  if (
    !keyRecord ||
    typeof keyRecord.repository !== "string" ||
    typeof keyRecord.volume !== "string" ||
    typeof keyRecord.key !== "string" ||
    !Array.isArray(keyRecord.ranges)
  ) {
    throw new Error(`${label} returned an invalid key record`);
  }
  return {
    repository: keyRecord.repository,
    volume: keyRecord.volume,
    key: keyRecord.key,
    ranges: keyRecord.ranges.map((range) => parseKeyRange(range, label)),
  };
}

function parseKeyRange(value: unknown, label: string): LogbookKeyRange {
  const range = record(value);
  const last = range?.last;
  if (
    !range ||
    typeof range.key !== "string" ||
    !Number.isInteger(range.first) ||
    (last !== null && !Number.isInteger(last))
  ) {
    throw new Error(`${label} returned an invalid key range`);
  }
  return { key: range.key, first: range.first as number, last: last as number | null };
}

function parseWrite(value: unknown, label: string): { value: LogbookWriteResult; warnings: string[] } {
  const result = requireObject(value, `${label} returned an invalid record`);
  const sync = record(result.sync);
  return {
    value: { id: typeof result.id === "string" ? result.id : undefined },
    warnings: Array.isArray(sync?.warnings)
      ? sync.warnings.filter((warning): warning is string => typeof warning === "string")
      : [],
  };
}

async function callLogbook<T>(
  transport: LogbookTransport,
  module: ModuleLocation,
  args: string[],
  label: string,
  parse: (value: unknown) => T,
  options: { env?: NodeJS.ProcessEnv; collectStderrWarnings?: boolean } = {},
): Promise<LogbookResult<T>> {
  let warnings: string[] = [];
  try {
    const result = await transport(module, args, options.env);
    if (options.collectStderrWarnings !== false) {
      warnings = result.stderr
        .split(/\r?\n/)
        .filter((line) => line.startsWith("WARNING: "))
        .map((line) => line.slice("WARNING: ".length).trim());
    }
    if (result.code !== 0) {
      const failure = moduleFailure(result, label);
      return { ok: false, error: failure.message, failure, warnings };
    }
    return { ok: true, value: parse(parseJson(result.stdout.trim(), label)), warnings };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return { ok: false, error: message, failure: bridgeError("external", message), warnings };
  }
}

export function createLogbook(module: ModuleLocation, transport: LogbookTransport): Logbook {
  const write = async (args: string[], label: string): Promise<LogbookResult<LogbookWriteResult>> => {
    const result = await callLogbook(transport, module, args, label, (value) => parseWrite(value, label), {
      collectStderrWarnings: false,
    });
    return result.ok ? { ok: true, value: result.value.value, warnings: result.value.warnings } : result;
  };
  // A write whose failure message is the Logbook's own message.
  const plainWrite = async (args: string[], label: string): Promise<{ result: LogbookResult<LogbookWriteResult> }> => {
    let commandResult: CommandResult;
    try {
      commandResult = await transport(module, args);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return { result: { ok: false, error: message, failure: bridgeError("external", message), warnings: [] } };
    }
    if (commandResult.code !== 0) {
      const failure = moduleFailure(commandResult, label);
      return { result: { ok: false, error: failure.message, failure, warnings: [] } };
    }
    try {
      const parsed = parseWrite(parseJson(commandResult.stdout.trim(), label), label);
      return { result: { ok: true, value: parsed.value, warnings: parsed.warnings } };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return { result: { ok: false, error: message, failure: bridgeError("external", message), warnings: [] } };
    }
  };
  return {
    show: (changeId) => callLogbook(transport, module, ["show", changeId], "Logbook show", parseChange),
    list: (options) =>
      callLogbook(
        transport,
        module,
        ["list"],
        "Logbook list",
        (value) => {
          if (!Array.isArray(value)) throw new Error("Logbook list returned no change list");
          return value.flatMap((item) => {
            const summary = parseSummary(item);
            return summary ? [summary] : [];
          });
        },
        options?.syncNow ? { env: { NAUTILUS_LOGBOOK_SYNC_INTERVAL: "0" } } : {},
      ),
    check: () => callLogbook(transport, module, ["check"], "Logbook check", parseCheck),
    volumes: () => callLogbook(transport, module, ["volumes"], "Logbook volumes", parseVolumes),
    keys: (options) =>
      callLogbook(
        transport,
        module,
        ["key", "list", ...(options?.repository !== undefined ? ["--repo", options.repository] : [])],
        "Logbook key list",
        parseKeyRecords,
      ),
    addKey: (key, options) =>
      callLogbook(
        transport,
        module,
        [
          "key",
          "add",
          key,
          "--repo",
          options.repository,
          ...(options.volume !== undefined ? ["--volume", options.volume] : []),
        ],
        "Logbook key add",
        (value) => parseKeyRecord(value, "Logbook key add"),
        { collectStderrWarnings: false },
      ),
    document: (changeId, name) =>
      callLogbook(transport, module, ["show", changeId, "--document", name], "Logbook show --document", parseDocument),
    record: async (changeId, fields) => {
      const args = ["record", changeId];
      if (fields.remote !== undefined) args.push("--remote", fields.remote);
      if (fields.branch !== undefined) args.push("--branch", fields.branch);
      if (fields.mergeRequest !== undefined) args.push("--merge-request", fields.mergeRequest);
      if (fields.mergeRequestStatus !== undefined) args.push("--merge-request-status", fields.mergeRequestStatus);
      if (fields.harnessType !== undefined) args.push("--harness-type", fields.harnessType);
      if (fields.harnessModel !== undefined) args.push("--harness-model", fields.harnessModel);
      if (fields.reviewRequest !== undefined) args.push("--review-request", fields.reviewRequest);
      return write(args, "Logbook record");
    },
    done: (changeId) => write(["done", changeId], "Logbook done"),
    claim: async (changeId, fields) => {
      const args = ["claim", changeId, "--machine", fields.machine];
      if (fields.remote !== undefined) args.push("--remote", fields.remote);
      if (fields.branch !== undefined) args.push("--branch", fields.branch);
      const outcome = await plainWrite(args, "Logbook claim");
      const result = outcome.result;
      if (result.ok) return result;
      const failure = result.failure;
      const refused = CLAIM_REFUSAL_CODES.some((code) => code === failure?.code);
      return { ok: false, error: result.error, refused, failure, warnings: [] };
    },
    queue: async (changeId, options) => {
      const args = ["queue", changeId];
      if (options?.machine !== undefined) args.push("--machine", options.machine);
      return (await plainWrite(args, "Logbook queue")).result;
    },
    unqueue: async (changeId) => (await plainWrite(["unqueue", changeId], "Logbook unqueue")).result,
  };
}

function parseDocument(value: unknown): LogbookDocument {
  const result = requireObject(value, "Logbook show --document returned an invalid record");
  const frontmatter = record(result.frontmatter);
  if (!frontmatter || typeof result.body !== "string" || typeof frontmatter.status !== "string") {
    throw new Error("Logbook show --document returned an invalid document");
  }
  const fields = Object.entries(frontmatter)
    .map(([key, field]) => `${key}: ${String(field)}`)
    .join("\n");
  const body = result.body;
  return {
    text: `---\n${fields}\n---\n\n${body}`,
    body,
    status: frontmatter.status,
    frontmatter,
  };
}
