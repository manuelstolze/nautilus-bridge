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
    await writeFile(
      join(sessions, "delegate.jsonl"),
      [
        userMessage("Opening: delegate\nChange: NBR-0120"),
        assistantMessage("reply-one", claudeUsage(3, 4, 5, 6)),
        assistantMessage("reply-one", claudeUsage(3, 4, 5, 6)),
        assistantMessage("reply-one", claudeUsage(3, 4, 5, 6)),
      ].join("\n"),
    );
    await writeFile(
      join(sessions, "resume.jsonl"),
      [userMessage("Opening: resume\nChange: NBR-0120"), assistantMessage("reply-two", claudeUsage(7, 8, 9, 10))].join(
        "\n",
      ),
    );
    await writeFile(
      join(sessions, "review.jsonl"),
      [
        userMessage("Opening: review\nChange: NBR-0120"),
        assistantMessage("review-reply", claudeUsage(100, 200, 300, 400)),
      ].join("\n"),
    );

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

test("counts Pi sessions and joins the harnesses that have usage", async () => {
  const home = await mkdtemp(join(tmpdir(), "bridge-usage-"));
  try {
    const claudeSessions = join(home, ".claude", "projects", WORKTREE.replace(/[^a-zA-Z0-9]/g, "-"));
    await mkdir(claudeSessions, { recursive: true });
    await writeFile(
      join(claudeSessions, "delegate.jsonl"),
      [
        userMessage("Opening: delegate\nChange: NBR-0120"),
        assistantMessage("claude-reply", claudeUsage(1, 2, 3, 4)),
      ].join("\n"),
    );
    const sessions = join(home, ".pi", "agent", "sessions", `--${WORKTREE.replace(/\//g, "-")}--`);
    await mkdir(sessions, { recursive: true });
    await writeFile(
      join(sessions, "resume.jsonl"),
      [
        userMessage("Opening: resume\nChange: NBR-0120"),
        piAssistantMessage("pi-reply", { input: 11, output: 12, cacheRead: 13, cacheWrite: 14 }),
      ].join("\n"),
    );

    const result = await readDelegationUsage(WORKTREE, CHANGE, home, "claude");

    assert.deepEqual(result, {
      harnessType: "claude,pi",
      sessions: 2,
      status: "complete",
      inputTokens: 12,
      outputTokens: 14,
      cacheReadInputTokens: 16,
      cacheCreationInputTokens: 18,
    });
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});

test("reports partial reads and unavailable usage with null token counts", async () => {
  const home = await mkdtemp(join(tmpdir(), "bridge-usage-"));
  try {
    const missing = await readDelegationUsage(WORKTREE, CHANGE, home, "pi");
    assert.equal(missing.status, "unavailable");
    assert.equal(missing.inputTokens, null);
    assert.match(missing.reason ?? "", /session folders were found/);

    const sessions = join(home, ".claude", "projects", WORKTREE.replace(/[^a-zA-Z0-9]/g, "-"));
    await mkdir(sessions, { recursive: true });
    await writeFile(
      join(sessions, "delegate.jsonl"),
      [userMessage("Opening: delegate\nChange: NBR-0120"), assistantMessage("reply-one", claudeUsage(3, 4, 5, 6))].join(
        "\n",
      ),
    );
    await mkdir(join(sessions, "unreadable.jsonl"));

    const partial = await readDelegationUsage(WORKTREE, CHANGE, home, "claude");
    assert.equal(partial.status, "partial");
    assert.equal(partial.sessions, 1);
    assert.equal(partial.inputTokens, 3);
    assert.match(partial.reason ?? "", /unreadable.jsonl/);
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});

test("a Pi implementation session without token counts is unavailable", async () => {
  const home = await mkdtemp(join(tmpdir(), "bridge-usage-"));
  try {
    const sessions = join(home, ".pi", "agent", "sessions", `--${WORKTREE.replace(/\//g, "-")}--`);
    await mkdir(sessions, { recursive: true });
    await writeFile(join(sessions, "resume.jsonl"), userMessage("Opening: resume\nChange: NBR-0120"));

    const result = await readDelegationUsage(WORKTREE, CHANGE, home, "pi");

    assert.equal(result.status, "unavailable");
    assert.equal(result.inputTokens, null);
    assert.match(result.reason ?? "", /no token counts/);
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

function piAssistantMessage(id: string, usage: Record<string, number>): string {
  return JSON.stringify({ type: "message", message: { id, role: "assistant", usage } });
}

function claudeUsage(input: number, output: number, cacheRead: number, cacheCreation: number): Record<string, number> {
  return {
    input_tokens: input,
    output_tokens: output,
    cache_read_input_tokens: cacheRead,
    cache_creation_input_tokens: cacheCreation,
  };
}

test("a Copilot change has no usage source, so its usage is unavailable without an error", async () => {
  const home = await mkdtemp(join(tmpdir(), "bridge-usage-"));
  try {
    // Copilot's own session store is not read, whatever it holds.
    await mkdir(join(home, ".copilot", "session-state"), { recursive: true });
    const result = await readDelegationUsage(WORKTREE, CHANGE, home, "copilot");
    assert.equal(result.status, "unavailable");
    assert.equal(result.harnessType, "copilot");
    assert.equal(result.sessions, 0);
    assert.equal(result.reason, "no harness session folders were found");
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});
