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
