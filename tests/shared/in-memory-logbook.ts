import { bridgeError } from "../../src/shared/errors.ts";
import type { ClaimFields, ClaimResult } from "../../src/shared/logbook.ts";
import type {
  Change,
  ChangeSummary,
  Logbook,
  LogbookCheck,
  LogbookDocument,
  LogbookDocumentName,
  LogbookKeyRecord,
  LogbookResult,
  LogbookVolume,
  LogbookWriteResult,
  RecordedFields,
} from "../../src/shared/logbook.ts";

type Operation =
  | "show"
  | "list"
  | "check"
  | "volumes"
  | "keys"
  | "addKey"
  | "document"
  | "record"
  | "done"
  | "claim"
  | "queue"
  | "unqueue";
type InMemoryCall = {
  operation: Operation;
  changeId?: string;
  document?: LogbookDocumentName;
  syncNow?: true;
  fields?: RecordedFields;
  claim?: ClaimFields;
  queue?: { machine?: string };
  repository?: string;
  key?: string;
  volume?: string;
};
type Options = {
  changes?: Change[];
  documents?: Record<string, Partial<Record<LogbookDocumentName, LogbookDocument>>>;
  failures?: Partial<Record<Operation, string>>;
  syncWarnings?: Partial<Record<"record" | "done" | "claim", string[]>>;
  readWarnings?: Partial<Record<"show" | "list" | "volumes" | "document", string[]>>;
  checkResult?: LogbookCheck;
  volumeRecords?: LogbookVolume[];
  keyRecords?: LogbookKeyRecord[];
};

export type InMemoryLogbook = Logbook & {
  changes: Change[];
  documents: Record<string, Partial<Record<LogbookDocumentName, LogbookDocument>>>;
  failures: Partial<Record<Operation, string>>;
  syncWarnings: Partial<Record<"record" | "done" | "claim", string[]>>;
  readWarnings: Partial<Record<"show" | "list" | "volumes" | "document", string[]>>;
  checkResult: LogbookCheck;
  volumeRecords: LogbookVolume[];
  keyRecords: LogbookKeyRecord[];
  calls: InMemoryCall[];
};

function result<T>(value: T, warnings: string[] = []): LogbookResult<T> {
  return { ok: true, value, warnings };
}

function failure<T>(error: string, warnings: string[] = [], typed?: ReturnType<typeof bridgeError>): LogbookResult<T> {
  return { ok: false, error, warnings, ...(typed ? { failure: typed } : {}) };
}

function copy<T>(value: T): T {
  return structuredClone(value);
}

function summary(change: Change): ChangeSummary {
  const {
    id,
    volume,
    repository,
    slug,
    ticket,
    remote,
    branch,
    documents,
    mergeRequest,
    mergeRequestStatus,
    prerequisites,
    queued,
    claimedBy,
    harnessType,
    harnessModel,
    reviewRequest,
    targetMachine,
  } = change;
  return copy({
    id,
    volume,
    repository,
    slug,
    ticket,
    remote,
    branch,
    documents,
    mergeRequest,
    mergeRequestStatus,
    prerequisites,
    queued,
    claimedBy,
    harnessType,
    harnessModel,
    reviewRequest,
    targetMachine,
  });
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
    readWarnings: copy(options.readWarnings ?? {}),
    checkResult: copy(options.checkResult ?? { ok: true, errors: [], warnings: [] }),
    volumeRecords: copy(options.volumeRecords ?? []),
    keyRecords: copy(options.keyRecords ?? []),
    calls: [],
    async show(changeId) {
      state.calls.push({ operation: "show", changeId });
      if (state.failures.show) return failure(state.failures.show, copy(state.readWarnings.show ?? []));
      const change = state.changes.find((item) => item.id === changeId);
      return change
        ? result(copy(change), copy(state.readWarnings.show ?? []))
        : failure(
            `Logbook show failed: Change not found: ${changeId}`,
            copy(state.readWarnings.show ?? []),
            bridgeError("change-not-found", `Logbook show failed: Change not found: ${changeId}`, { change: changeId }),
          );
    },
    async list(options) {
      state.calls.push({ operation: "list", ...(options?.syncNow ? { syncNow: true } : {}) });
      if (state.failures.list) return failure(state.failures.list, copy(state.readWarnings.list ?? []));
      return result(state.changes.map(summary), copy(state.readWarnings.list ?? []));
    },
    async check() {
      state.calls.push({ operation: "check" });
      if (state.failures.check) return failure(state.failures.check);
      return result(copy(state.checkResult));
    },
    async volumes() {
      state.calls.push({ operation: "volumes" });
      if (state.failures.volumes) return failure(state.failures.volumes, copy(state.readWarnings.volumes ?? []));
      return result(copy(state.volumeRecords), copy(state.readWarnings.volumes ?? []));
    },
    async keys(options) {
      const repository = options?.repository;
      state.calls.push({ operation: "keys", ...(repository !== undefined ? { repository } : {}) });
      if (state.failures.keys) return failure(state.failures.keys);
      return result(
        copy(state.keyRecords.filter((item) => repository === undefined || item.repository === repository)),
      );
    },
    // Follows `logbook key add`: a repository with a key record or a key held
    // by another repository is refused.
    async addKey(key, options) {
      const { repository, volume } = options;
      state.calls.push({ operation: "addKey", key, repository, ...(volume !== undefined ? { volume } : {}) });
      if (state.failures.addKey) return failure(state.failures.addKey);
      const held = state.keyRecords.find(
        (item) => item.repository === repository || item.ranges.some((range) => range.key === key),
      );
      if (held) {
        const message = `cannot add key ${key} to ${repository}: ${held.repository} holds a key record`;
        return failure(message, [], bridgeError("refused", message));
      }
      const added = { repository, volume: volume ?? "private", key, ranges: [{ key, first: 1, last: null }] };
      state.keyRecords.push(added);
      return result(copy(added));
    },
    async document(changeId, name) {
      state.calls.push({ operation: "document", changeId, document: name });
      if (state.failures.document) return failure(state.failures.document, copy(state.readWarnings.document ?? []));
      const change = state.changes.find((item) => item.id === changeId);
      const document = state.documents[changeId]?.[name] ?? (change ? buildDocument(change, name) : undefined);
      return document
        ? result(copy(document), copy(state.readWarnings.document ?? []))
        : failure("Logbook show --document returned an invalid document", copy(state.readWarnings.document ?? []));
    },
    async record(changeId, fields) {
      state.calls.push({ operation: "record", changeId, fields: copy(fields) });
      if (state.failures.record) return failure(state.failures.record);
      const change = state.changes.find((item) => item.id === changeId);
      if (!change)
        return failure(
          `Logbook record failed: Change not found: ${changeId}`,
          [],
          bridgeError("change-not-found", `Logbook record failed: Change not found: ${changeId}`, { change: changeId }),
        );
      if (fields.remote !== undefined) change.remote = fields.remote;
      if (fields.branch !== undefined) change.branch = fields.branch;
      if (fields.mergeRequest !== undefined) change.mergeRequest = fields.mergeRequest;
      if (fields.mergeRequestStatus !== undefined) change.mergeRequestStatus = fields.mergeRequestStatus;
      if (fields.harnessType !== undefined) change.harnessType = fields.harnessType;
      if (fields.harnessModel !== undefined)
        change.harnessModel = fields.harnessModel === "none" ? null : fields.harnessModel;
      if (fields.reviewRequest !== undefined) change.reviewRequest = fields.reviewRequest === "yes";
      return result<LogbookWriteResult>({ id: changeId }, copy(state.syncWarnings.record ?? []));
    },
    async done(changeId) {
      state.calls.push({ operation: "done", changeId });
      if (state.failures.done) return failure(state.failures.done);
      const change = state.changes.find((item) => item.id === changeId);
      if (!change)
        return failure(
          `Logbook done failed: Change not found: ${changeId}`,
          [],
          bridgeError("change-not-found", `Logbook done failed: Change not found: ${changeId}`, { change: changeId }),
        );
      change.documents.spec = "done";
      return result<LogbookWriteResult>({ id: changeId }, copy(state.syncWarnings.done ?? []));
    },
    // Follows `logbook claim`: another machine's claim, or a claim by the same
    // machine with another remote or branch, is refused.
    async claim(changeId, fields): Promise<ClaimResult> {
      state.calls.push({ operation: "claim", changeId, claim: copy(fields) });
      const refuse = (error: string, refused = false, typed?: ReturnType<typeof bridgeError>): ClaimResult => ({
        ok: false,
        error,
        refused,
        ...(typed ? { failure: typed } : {}),
        warnings: [],
      });
      if (state.failures.claim) return refuse(state.failures.claim);
      const change = state.changes.find((item) => item.id === changeId);
      if (!change)
        return refuse(
          `Logbook claim failed: Change not found: ${changeId}`,
          false,
          bridgeError("change-not-found", `Logbook claim failed: Change not found: ${changeId}`, { change: changeId }),
        );
      if (change.claimedBy !== null && change.claimedBy !== fields.machine) {
        const message = `cannot claim ${changeId}: it is claimed by ${change.claimedBy}`;
        return refuse(
          message,
          true,
          bridgeError("claim-held", message, { change: changeId, claimed_by: change.claimedBy }),
        );
      }
      if (
        change.claimedBy !== null &&
        ((fields.remote !== undefined && fields.remote !== change.remote) ||
          (fields.branch !== undefined && fields.branch !== change.branch))
      ) {
        const message = `cannot claim ${changeId}: ${fields.machine} claimed it with remote ${change.remote ?? "(none)"} and branch ${change.branch ?? "(none)"}`;
        return refuse(
          message,
          true,
          bridgeError("claim-held", message, { change: changeId, claimed_by: fields.machine }),
        );
      }
      change.claimedBy = fields.machine;
      if (fields.remote !== undefined) change.remote = fields.remote;
      if (fields.branch !== undefined) change.branch = fields.branch;
      // A claim is a new volume commit.
      if (change.remoteLocation) change.remoteLocation.commit = `${change.remoteLocation.commit}-claimed`;
      return { ok: true, value: { id: changeId }, warnings: copy(state.syncWarnings.claim ?? []) };
    },
    async queue(changeId, options) {
      state.calls.push({ operation: "queue", changeId, ...(options ? { queue: copy(options) } : {}) });
      if (state.failures.queue) return failure(state.failures.queue);
      const change = state.changes.find((item) => item.id === changeId);
      if (!change)
        return failure(
          `Change not found: ${changeId}`,
          [],
          bridgeError("change-not-found", `Change not found: ${changeId}`, { change: changeId }),
        );
      change.queued = true;
      change.targetMachine = options?.machine ?? null;
      return result<LogbookWriteResult>({ id: changeId });
    },
    async unqueue(changeId) {
      state.calls.push({ operation: "unqueue", changeId });
      if (state.failures.unqueue) return failure(state.failures.unqueue);
      const change = state.changes.find((item) => item.id === changeId);
      if (!change)
        return failure(
          `Change not found: ${changeId}`,
          [],
          bridgeError("change-not-found", `Change not found: ${changeId}`, { change: changeId }),
        );
      if (change.claimedBy !== null) {
        const message = `cannot unqueue ${changeId}: it is claimed by ${change.claimedBy}`;
        return failure(
          message,
          [],
          bridgeError("claim-held", message, { change: changeId, claimed_by: change.claimedBy }),
        );
      }
      change.queued = false;
      change.targetMachine = null;
      return result<LogbookWriteResult>({ id: changeId });
    },
  };
  return state;
}
