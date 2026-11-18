import { parseJson, record, requireObject, successful } from "./json.ts";
import { moduleCommand } from "./modules.ts";
import type { CommandResult, JsonRecord, Runner } from "./types.ts";

export type LogbookResult<T> =
  | { ok: true; value: T; warnings: string[] }
  | { ok: false; error: string; warnings: [] };

export type LogbookDocument = {
  text: string;
  body: string;
  status: string;
  frontmatter: JsonRecord;
};

export type AsyncLogbookRunner = (command: string, args: string[]) => Promise<CommandResult>;

export type RecordedFields = {
  remote?: string;
  branch?: string;
  mergeRequest?: string;
  mergeRequestStatus?: string;
};

export type LogbookDocumentName = "spec" | "plan" | "tasks";
export type LogbookPrerequisite = { id: string; status: string | null };
export type ChangeSummary = {
  id: string;
  repository: string;
  slug: string;
  ticket: string | null;
  documents: Record<LogbookDocumentName, string | undefined>;
  mergeRequest: string | null;
  mergeRequestStatus: string | null;
  prerequisites: LogbookPrerequisite[];
};
export type Change = ChangeSummary & { remote: string | null; branch: string | null };
export type LogbookCheck = { ok?: boolean; errors: string[]; warnings: string[] };
export type LogbookWriteResult = { id?: string };
export type LogbookTransport = (path: string, args: string[]) => Promise<CommandResult>;
export type LogbookRunner = (command: string, args: string[]) => Promise<CommandResult>;
export type Logbook = {
  show(changeId: string): Promise<LogbookResult<Change>>;
  list(): Promise<LogbookResult<ChangeSummary[]>>;
  check(): Promise<LogbookResult<LogbookCheck>>;
  document(changeId: string, name: LogbookDocumentName): Promise<LogbookResult<LogbookDocument>>;
  record(changeId: string, fields: RecordedFields): Promise<LogbookResult<LogbookWriteResult>>;
  done(changeId: string): Promise<LogbookResult<LogbookWriteResult>>;
};

export function npmTransport(run: LogbookRunner): LogbookTransport {
  return (path, args) => run("npm", ["--prefix", path, "run", "-s", "logbook", "--", ...args, "--json"]);
}

function shellArgument(value: string): string {
  if (/^[A-Za-z0-9_./:@+-]+$/.test(value)) return value;
  return `'${value.replaceAll("'", "'\\''")}'`;
}

export function logbookShellCommand(path: string, args: string[]): string {
  const quotedPath = `"${path.replaceAll("\\", "\\\\").replaceAll('"', '\\"')}"`;
  return `npm --prefix ${quotedPath} run -s logbook -- ${args.map(shellArgument).join(" ")} --json`;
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
    return [{
      id: prerequisite.id,
      status: typeof status === "string" || status === null ? status : "unknown status",
    }];
  });
}

function parseSummary(value: unknown): ChangeSummary | undefined {
  const item = record(value);
  if (!item || typeof item.id !== "string" || typeof item.repository !== "string" ||
    typeof item.slug !== "string" || !record(item.documents)) return undefined;
  return {
    id: item.id,
    repository: item.repository,
    slug: item.slug,
    ticket: stringValue(item.ticket),
    documents: documentStatuses(item.documents),
    mergeRequest: stringValue(item.merge_request),
    mergeRequestStatus: stringValue(item.merge_request_status),
    prerequisites: parsePrerequisites(item.prerequisites),
  };
}

function parseChange(value: unknown): Change {
  const item = requireObject(value, "Logbook show returned an invalid record");
  if (typeof item.repository !== "string" || !item.repository.trim()) {
    throw new Error("Logbook show returned no repository");
  }
  if (!record(item.documents)) throw new Error("Logbook show returned no documents");
  const summary = parseSummary(item);
  if (!summary) throw new Error("Logbook show returned an invalid record");
  return { ...summary, remote: stringValue(item.remote), branch: stringValue(item.branch) };
}

function parseCheck(value: unknown): LogbookCheck {
  const item = requireObject(value, "Logbook check returned an invalid record");
  return {
    ok: typeof item.ok === "boolean" ? item.ok : undefined,
    errors: Array.isArray(item.errors) ? item.errors.filter((entry): entry is string => typeof entry === "string") : [],
    warnings: Array.isArray(item.warnings) ? item.warnings.filter((entry): entry is string => typeof entry === "string") : [],
  };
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
  path: string,
  args: string[],
  label: string,
  parse: (value: unknown) => T,
): Promise<LogbookResult<T>> {
  try {
    const output = successful(await transport(path, args), label);
    return { ok: true, value: parse(parseJson(output, label)), warnings: [] };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error), warnings: [] };
  }
}

export function createLogbook(path: string, transport: LogbookTransport): Logbook {
  const write = async (args: string[], label: string): Promise<LogbookResult<LogbookWriteResult>> => {
    const result = await callLogbook(transport, path, args, label, (value) => parseWrite(value, label));
    return result.ok
      ? { ok: true, value: result.value.value, warnings: result.value.warnings }
      : result;
  };
  return {
    show: (changeId) => callLogbook(transport, path, ["show", changeId], "Logbook show", parseChange),
    list: () => callLogbook(transport, path, ["list"], "Logbook list", (value) => {
      if (!Array.isArray(value)) throw new Error("Logbook list returned no change list");
      return value.flatMap((item) => {
        const summary = parseSummary(item);
        return summary ? [summary] : [];
      });
    }),
    check: () => callLogbook(transport, path, ["check"], "Logbook check", parseCheck),
    document: (changeId, name) => callLogbook(
      transport, path, ["show", changeId, "--document", name], "Logbook show --document", parseDocument,
    ),
    record: async (changeId, fields) => {
      const args = ["record", changeId];
      if (fields.remote !== undefined) args.push("--remote", fields.remote);
      if (fields.branch !== undefined) args.push("--branch", fields.branch);
      if (fields.mergeRequest !== undefined) args.push("--merge-request", fields.mergeRequest);
      if (fields.mergeRequestStatus !== undefined) args.push("--merge-request-status", fields.mergeRequestStatus);
      return write(args, "Logbook record");
    },
    done: (changeId) => write(["done", changeId], "Logbook done"),
  };
}

function callJson<T>(
  runner: Runner,
  logbookPath: string,
  args: string[],
  label: string,
  parse: (value: unknown) => T,
): LogbookResult<T> {
  try {
    const output = successful(moduleCommand(runner, logbookPath, "logbook", [...args, "--json"]), label);
    return { ok: true, value: parse(parseJson(output, label)), warnings: [] };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error), warnings: [] };
  }
}

function writeJson(
  runner: Runner,
  logbookPath: string,
  args: string[],
  label: string,
): LogbookResult<JsonRecord> {
  const result = callJson(runner, logbookPath, args, label, (value) =>
    requireObject(value, `${label} returned an invalid record`),
  );
  if (!result.ok) return result;
  const sync = record(result.value.sync);
  const warnings = Array.isArray(sync?.warnings)
    ? sync.warnings.filter((warning): warning is string => typeof warning === "string")
    : [];
  return { ...result, warnings };
}

export function showChange(runner: Runner, logbookPath: string, changeId: string): LogbookResult<JsonRecord> {
  return callJson(runner, logbookPath, ["show", changeId], "Logbook show", (value) =>
    requireObject(value, "Logbook show returned an invalid record"),
  );
}

function parseDocument(value: unknown): LogbookDocument {
  const result = requireObject(value, "Logbook show --document returned an invalid record");
  const frontmatter = record(result.frontmatter);
  if (!frontmatter || typeof result.body !== "string" || typeof frontmatter.status !== "string") {
    throw new Error("Logbook show --document returned an invalid document");
  }
  const fields = Object.entries(frontmatter).map(([key, field]) => `${key}: ${String(field)}`).join("\n");
  const body = result.body;
  return {
    text: `---\n${fields}\n---\n\n${body}`,
    body,
    status: frontmatter.status,
    frontmatter,
  };
}

export function showDocument(
  runner: Runner,
  logbookPath: string,
  changeId: string,
  document: "spec" | "plan" | "tasks",
): LogbookResult<LogbookDocument> {
  return callJson(runner, logbookPath, ["show", changeId, "--document", document], "Logbook show --document", parseDocument);
}

export async function showDocumentAsync(
  runner: AsyncLogbookRunner,
  logbookPath: string,
  changeId: string,
  document: "spec" | "plan" | "tasks",
): Promise<LogbookResult<LogbookDocument>> {
  try {
    const args = ["--prefix", logbookPath, "run", "-s", "logbook", "--", "show", changeId, "--document", document, "--json"];
    const output = successful(await runner("npm", args), "Logbook show --document");
    return { ok: true, value: parseDocument(parseJson(output, "Logbook show --document")), warnings: [] };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error), warnings: [] };
  }
}

export function recordFields(
  runner: Runner,
  logbookPath: string,
  changeId: string,
  fields: RecordedFields,
): LogbookResult<JsonRecord> {
  const args = ["record", changeId];
  if (fields.remote !== undefined) args.push("--remote", fields.remote);
  if (fields.branch !== undefined) args.push("--branch", fields.branch);
  if (fields.mergeRequest !== undefined) args.push("--merge-request", fields.mergeRequest);
  if (fields.mergeRequestStatus !== undefined) args.push("--merge-request-status", fields.mergeRequestStatus);
  return writeJson(runner, logbookPath, args, "Logbook record");
}

export function markDone(runner: Runner, logbookPath: string, changeId: string): LogbookResult<JsonRecord> {
  return writeJson(runner, logbookPath, ["done", changeId], "Logbook done");
}
