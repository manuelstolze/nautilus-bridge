import type {
  Change,
  ChangeSummary,
  Logbook,
  LogbookCheck,
  LogbookDocument,
  LogbookDocumentName,
  LogbookResult,
  LogbookWriteResult,
  RecordedFields,
} from "../../src/shared/logbook.ts";

type Operation = "show" | "list" | "check" | "document" | "record" | "done";
type InMemoryCall = {
  operation: Operation;
  changeId?: string;
  document?: LogbookDocumentName;
  fields?: RecordedFields;
};
type Options = {
  changes?: Change[];
  documents?: Record<string, Partial<Record<LogbookDocumentName, LogbookDocument>>>;
  failures?: Partial<Record<Operation, string>>;
  syncWarnings?: Partial<Record<"record" | "done", string[]>>;
  checkResult?: LogbookCheck;
};

export type InMemoryLogbook = Logbook & {
  changes: Change[];
  documents: Record<string, Partial<Record<LogbookDocumentName, LogbookDocument>>>;
  failures: Partial<Record<Operation, string>>;
  syncWarnings: Partial<Record<"record" | "done", string[]>>;
  checkResult: LogbookCheck;
  calls: InMemoryCall[];
};

function result<T>(value: T, warnings: string[] = []): LogbookResult<T> {
  return { ok: true, value, warnings };
}

function failure<T>(error: string): LogbookResult<T> {
  return { ok: false, error, warnings: [] };
}

function copy<T>(value: T): T {
  return structuredClone(value);
}

function summary(change: Change): ChangeSummary {
  const { id, repository, slug, ticket, remote, branch, documents, mergeRequest, mergeRequestStatus, prerequisites } = change;
  return copy({ id, repository, slug, ticket, remote, branch, documents, mergeRequest, mergeRequestStatus, prerequisites });
}

function buildDocument(change: Change, name: LogbookDocumentName): LogbookDocument | undefined {
  const status = change.documents[name];
  if (typeof status !== "string") return undefined;
  const frontmatter = { status };
  const body = "";
  return {
    text: `---\nstatus: ${status}\n---\n\n${body}`,
    body,
    status,
    frontmatter,
  };
}

export function createInMemoryLogbook(options: Options = {}): InMemoryLogbook {
  const state: InMemoryLogbook = {
    changes: copy(options.changes ?? []),
    documents: copy(options.documents ?? {}),
    failures: { ...options.failures },
    syncWarnings: copy(options.syncWarnings ?? {}),
    checkResult: copy(options.checkResult ?? { ok: true, errors: [], warnings: [] }),
    calls: [],
    async show(changeId) {
      state.calls.push({ operation: "show", changeId });
      if (state.failures.show) return failure(state.failures.show);
      const change = state.changes.find((item) => item.id === changeId);
      return change
        ? result(copy(change))
        : failure(`Logbook show failed: Change not found: ${changeId}`);
    },
    async list() {
      state.calls.push({ operation: "list" });
      if (state.failures.list) return failure(state.failures.list);
      return result(state.changes.map(summary));
    },
    async check() {
      state.calls.push({ operation: "check" });
      if (state.failures.check) return failure(state.failures.check);
      return result(copy(state.checkResult));
    },
    async document(changeId, name) {
      state.calls.push({ operation: "document", changeId, document: name });
      if (state.failures.document) return failure(state.failures.document);
      const change = state.changes.find((item) => item.id === changeId);
      const document = state.documents[changeId]?.[name] ?? (change ? buildDocument(change, name) : undefined);
      return document
        ? result(copy(document))
        : failure("Logbook show --document returned an invalid document");
    },
    async record(changeId, fields) {
      state.calls.push({ operation: "record", changeId, fields: copy(fields) });
      if (state.failures.record) return failure(state.failures.record);
      const change = state.changes.find((item) => item.id === changeId);
      if (!change) return failure(`Logbook record failed: Change not found: ${changeId}`);
      if (fields.remote !== undefined) change.remote = fields.remote;
      if (fields.branch !== undefined) change.branch = fields.branch;
      if (fields.mergeRequest !== undefined) change.mergeRequest = fields.mergeRequest;
      if (fields.mergeRequestStatus !== undefined) change.mergeRequestStatus = fields.mergeRequestStatus;
      return result<LogbookWriteResult>({ id: changeId }, copy(state.syncWarnings.record ?? []));
    },
    async done(changeId) {
      state.calls.push({ operation: "done", changeId });
      if (state.failures.done) return failure(state.failures.done);
      const change = state.changes.find((item) => item.id === changeId);
      if (!change) return failure(`Logbook done failed: Change not found: ${changeId}`);
      change.documents.spec = "done";
      return result<LogbookWriteResult>({ id: changeId }, copy(state.syncWarnings.done ?? []));
    },
  };
  return state;
}
