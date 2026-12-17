import { createReadStream } from "node:fs";
import { readdir } from "node:fs/promises";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { isMissingFile } from "../../shared/files.ts";

export type TokenCounts = {
  inputTokens: number | null;
  outputTokens: number | null;
  cacheReadInputTokens: number | null;
  cacheCreationInputTokens: number | null;
};

export type DelegationUsage = TokenCounts & {
  harnessType: string;
  sessions: number;
  status: "complete" | "partial" | "unavailable";
  reason?: string;
};

type Harness = "claude" | "pi";
type Counts = {
  inputTokens: number;
  outputTokens: number;
  cacheReadInputTokens: number;
  cacheCreationInputTokens: number;
};
type SessionRead = { implementation: boolean; counts?: Counts; hasAssistantUsage: boolean; malformed: boolean };

const EMPTY_COUNTS: Counts = {
  inputTokens: 0,
  outputTokens: 0,
  cacheReadInputTokens: 0,
  cacheCreationInputTokens: 0,
};

export async function readDelegationUsage(
  worktreePath: string,
  changeId: string,
  homeDirectory: string,
  recordedHarnessType: string,
): Promise<DelegationUsage> {
  try {
    const directories = sessionDirectories(worktreePath, homeDirectory);
    const totals = { ...EMPTY_COUNTS };
    const harnesses = new Set<Harness>();
    const reasons: string[] = [];
    let sessions = 0;
    let anyDirectoryFound = false;
    let partial = false;

    for (const directory of directories) {
      let files;
      try {
        files = await readdir(directory.path, { withFileTypes: true });
        anyDirectoryFound = true;
      } catch (error) {
        if (!isMissingFile(error)) {
          partial = true;
          reasons.push(`${directory.harness} session folder: ${errorText(error)}`);
        }
        continue;
      }

      for (const file of files) {
        if (!file.name.endsWith(".jsonl")) continue;
        let session: SessionRead;
        try {
          session = await readSession(join(directory.path, file.name), directory.harness, changeId);
        } catch (error) {
          partial = true;
          reasons.push(`${file.name}: ${errorText(error)}`);
          continue;
        }
        if (session.malformed) {
          partial = true;
          reasons.push(`${file.name}: one or more lines could not be parsed`);
        }
        if (!session.implementation) continue;
        if (!session.counts) {
          partial = true;
          reasons.push(`${file.name}: no token counts were found`);
          continue;
        }
        sessions += 1;
        harnesses.add(directory.harness);
        addCounts(totals, session.counts);
      }
    }

    if (!anyDirectoryFound || sessions === 0) {
      const reason =
        reasons[0] ??
        (anyDirectoryFound
          ? "no readable implementation session had token counts"
          : "no harness session folders were found");
      return unavailable(recordedHarnessType, reason);
    }

    return {
      harnessType: [...harnesses].join(",") || recordedHarnessType,
      sessions,
      status: partial ? "partial" : "complete",
      ...totals,
      ...(reasons.length ? { reason: reasons.join("; ") } : {}),
    };
  } catch (error) {
    return unavailable(recordedHarnessType, errorText(error));
  }
}

// Copilot has no entry: its session store is not read, so a Copilot change
// reports its usage as unavailable (NBR-0150).
function sessionDirectories(worktreePath: string, homeDirectory: string): Array<{ harness: Harness; path: string }> {
  return [
    {
      harness: "claude",
      path: join(homeDirectory, ".claude", "projects", worktreePath.replace(/[^a-zA-Z0-9]/g, "-")),
    },
    {
      harness: "pi",
      path: join(homeDirectory, ".pi", "agent", "sessions", `--${worktreePath.replace(/\//g, "-")}--`),
    },
  ];
}

async function readSession(path: string, harness: Harness, changeId: string): Promise<SessionRead> {
  let firstUserMessage: string | undefined;
  const replies = new Map<string, Counts>();
  let replyNumber = 0;
  let hasAssistantUsage = false;
  let malformed = false;
  const lines = createInterface({ input: createReadStream(path), crlfDelay: Infinity });

  for await (const line of lines) {
    if (!line.trim()) continue;
    let record: unknown;
    try {
      record = JSON.parse(line);
    } catch {
      malformed = true;
      continue;
    }
    if (!isObject(record)) continue;
    const message = isObject(record.message) ? record.message : record;
    const role = typeof message.role === "string" ? message.role : record.type;
    if (role === "user" && firstUserMessage === undefined) {
      firstUserMessage = messageText(message.content);
    }
    if (role !== "assistant") continue;
    const usage = isObject(message.usage) ? message.usage : undefined;
    if (!usage) continue;
    const counts = countsFromUsage(usage, harness);
    if (!counts) continue;
    hasAssistantUsage = true;
    const id = typeof message.id === "string" ? message.id : `reply-${replyNumber++}`;
    replies.set(id, counts);
  }

  const implementation = isImplementationPrompt(firstUserMessage, changeId);
  if (!implementation || !hasAssistantUsage) return { implementation, hasAssistantUsage, malformed };
  const counts = { ...EMPTY_COUNTS };
  for (const reply of replies.values()) addCounts(counts, reply);
  return { implementation, counts, hasAssistantUsage, malformed };
}

function isImplementationPrompt(message: string | undefined, changeId: string): boolean {
  return Boolean(message && /^Opening: (?:delegate|resume)\b/.test(message) && message.includes(changeId));
}

function messageText(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .filter((part): part is Record<string, unknown> => isObject(part) && typeof part.text === "string")
    .map((part) => part.text as string)
    .join("\n");
}

function countsFromUsage(usage: Record<string, unknown>, harness: Harness): Counts | undefined {
  const input = harness === "claude" ? usage.input_tokens : usage.input;
  const output = harness === "claude" ? usage.output_tokens : usage.output;
  if (!isTokenCount(input) || !isTokenCount(output)) return undefined;
  const cacheRead = harness === "claude" ? usage.cache_read_input_tokens : usage.cacheRead;
  const cacheCreation = harness === "claude" ? usage.cache_creation_input_tokens : usage.cacheWrite;
  return {
    inputTokens: input,
    outputTokens: output,
    cacheReadInputTokens: isTokenCount(cacheRead) ? cacheRead : 0,
    cacheCreationInputTokens: isTokenCount(cacheCreation) ? cacheCreation : 0,
  };
}

function addCounts(target: Counts, addition: Counts): void {
  target.inputTokens += addition.inputTokens;
  target.outputTokens += addition.outputTokens;
  target.cacheReadInputTokens += addition.cacheReadInputTokens;
  target.cacheCreationInputTokens += addition.cacheCreationInputTokens;
}

function unavailable(harnessType: string, reason: string): DelegationUsage {
  return {
    harnessType,
    sessions: 0,
    status: "unavailable",
    inputTokens: null,
    outputTokens: null,
    cacheReadInputTokens: null,
    cacheCreationInputTokens: null,
    reason,
  };
}

function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isTokenCount(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0;
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
