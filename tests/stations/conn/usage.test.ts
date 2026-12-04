import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { readDelegationUsage } from "../../../src/stations/conn/usage.ts";

const CHANGE = "NBR-0120";
const WORKTREE = "/work/feat-NBR-0120";

test("counts delegation and resume sessions once, and leaves review sessions out", async () => {
  const home = await mkdtemp(join(tmpdir(), "bridge-usage-"));
  try {
    const sessions = join(home, ".claude", "projects", WORKTREE.replace(/[^a-zA-Z0-9]/g, "-"));
    await mkdir(sessions, { recursive: true });
    await writeFile(join(sessions, "delegate.jsonl"), [
      userMessage("Opening: delegate\nChange: NBR-0120"),
      assistantMessage("reply-one", claudeUsage(3, 4, 5, 6)),
      assistantMessage("reply-one", claudeUsage(3, 4, 5, 6)),
      assistantMessage("reply-one", claudeUsage(3, 4, 5, 6)),
    ].join("\n"));
    await writeFile(join(sessions, "resume.jsonl"), [
      userMessage("Opening: resume\nChange: NBR-0120"),
      assistantMessage("reply-two", claudeUsage(7, 8, 9, 10)),
    ].join("\n"));
    await writeFile(join(sessions, "review.jsonl"), [
      userMessage("Opening: review\nChange: NBR-0120"),
      assistantMessage("review-reply", claudeUsage(100, 200, 300, 400)),
    ].join("\n"));

    const result = await readDelegationUsage(WORKTREE, CHANGE, home, "claude");

    assert.deepEqual(result, {
      harnessType: "claude",
      sessions: 2,
      status: "complete",
      inputTokens: 10,
      outputTokens: 12,
      cacheReadInputTokens: 14,
      cacheCreationInputTokens: 16,
    });
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});

function userMessage(content: string): string {
  return JSON.stringify({ type: "user", message: { role: "user", content } });
}

function assistantMessage(id: string, usage: Record<string, number>): string {
  return JSON.stringify({ type: "assistant", message: { id, role: "assistant", usage } });
}

function claudeUsage(input: number, output: number, cacheRead: number, cacheCreation: number): Record<string, number> {
  return {
    input_tokens: input,
    output_tokens: output,
    cache_read_input_tokens: cacheRead,
    cache_creation_input_tokens: cacheCreation,
  };
}
