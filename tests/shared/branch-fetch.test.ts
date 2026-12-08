import assert from "node:assert/strict";
import test from "node:test";
import type { CommandResult, Runner } from "../../src/shared/types.ts";
import { fetchBranch, parseLsRemoteCommit, RETRY_PAUSE_MS } from "../../src/shared/branch-fetch.ts";

type Call = { command: string; args: string[] };
type Step = CommandResult | Error;

// Answers each call with the next queued result, or throws a queued error.
class QueueRunner implements Runner {
  readonly calls: Call[] = [];
  private readonly steps: Step[];

  constructor(steps: Step[]) {
    this.steps = [...steps];
  }

  run(command: string, args: string[]): CommandResult {
    this.calls.push({ command, args });
    const step = this.steps.shift();
    if (!step) throw new Error(`unexpected call: ${command} ${args.join(" ")}`);
    if (step instanceof Error) throw step;
    return step;
  }

  fetches(): number {
    return this.calls.filter((call) => call.args.includes("fetch")).length;
  }

  refChecks(): number {
    return this.calls.filter((call) => call.args.includes("rev-parse")).length;
  }
}

const REPOSITORY = "/tmp/example-repository";
const REMOTE = "5d6e7f8a9b0c1d2e3f405162738495a6b7c8d9e0";
const OLD = "1a2b3c4d5e6f708192a3b4c5d6e7f8091a2b3c4d";
const OK: CommandResult = { code: 0, stdout: "", stderr: "" };
// Git's output for the race under a German locale: the surrounding lines are
// translated, the ref-lock error is not.
const GERMAN_LOCK: CommandResult = {
  code: 1,
  stdout: "",
  stderr: [
    "Von github.com:example/repository",
    ` ! ${OLD.slice(0, 7)}..${REMOTE.slice(0, 7)}  main       -> origin/main  (kann lokale Referenz nicht aktualisieren)`,
    `Fehler: cannot lock ref 'refs/remotes/origin/main': is at ${REMOTE} but expected ${OLD}`,
  ].join("\n"),
};
const AUTH_FAILURE: CommandResult = {
  code: 128,
  stdout: "",
  stderr: "git@github.com: Permission denied (publickey).\nfatal: Could not read from remote repository.",
};
const TIMEOUT: CommandResult = { code: 1, stdout: "", stderr: "spawnSync git ETIMEDOUT" };

function ref(commit: string): CommandResult {
  return { code: 0, stdout: `${commit}\n`, stderr: "" };
}

function recordingSleeper(): { sleep: (milliseconds: number) => void; pauses: number[] } {
  const pauses: number[] = [];
  return { sleep: (milliseconds) => pauses.push(milliseconds), pauses };
}

test("a successful fetch returns at once without a ref check or a pause", () => {
  const runner = new QueueRunner([OK]);
  const { sleep, pauses } = recordingSleeper();

  assert.deepEqual(fetchBranch(runner, REPOSITORY, "main", { timeoutMs: 60_000, expectedCommit: REMOTE, sleep }), OK);
  assert.deepEqual(runner.calls, [
    {
      command: "git",
      args: ["-C", REPOSITORY, "fetch", "origin", "refs/heads/main:refs/remotes/origin/main"],
    },
  ]);
  assert.deepEqual(pauses, []);
});

test("a failed fetch succeeds without a retry when the ref names the expected commit", () => {
  const runner = new QueueRunner([GERMAN_LOCK, ref(REMOTE)]);
  const { sleep, pauses } = recordingSleeper();

  const result = fetchBranch(runner, REPOSITORY, "main", { timeoutMs: 60_000, expectedCommit: REMOTE, sleep });

  assert.equal(result.code, 0);
  assert.equal(runner.fetches(), 1);
  assert.deepEqual(runner.calls[1]?.args, [
    "-C",
    REPOSITORY,
    "rev-parse",
    "--verify",
    "--quiet",
    "refs/remotes/origin/main",
  ]);
  assert.deepEqual(pauses, []);
});

test("a German lock failure pauses once and retries when the ref does not match", () => {
  const runner = new QueueRunner([GERMAN_LOCK, ref(OLD), OK]);
  const { sleep, pauses } = recordingSleeper();

  const result = fetchBranch(runner, REPOSITORY, "main", { timeoutMs: 60_000, expectedCommit: REMOTE, sleep });

  assert.deepEqual(result, OK);
  assert.equal(runner.fetches(), 2);
  assert.deepEqual(pauses, [RETRY_PAUSE_MS]);
  assert.equal(RETRY_PAUSE_MS, 1_000);
});

test("a failed retry rechecks the ref and succeeds when it now matches", () => {
  const runner = new QueueRunner([GERMAN_LOCK, ref(OLD), GERMAN_LOCK, ref(REMOTE)]);
  const { sleep, pauses } = recordingSleeper();

  const result = fetchBranch(runner, REPOSITORY, "main", { timeoutMs: 60_000, expectedCommit: REMOTE, sleep });

  assert.equal(result.code, 0);
  assert.equal(runner.fetches(), 2);
  assert.equal(runner.refChecks(), 2);
  assert.deepEqual(pauses, [RETRY_PAUSE_MS]);
});

test("a failed retry returns the retry's result and never fetches a third time", () => {
  const retryFailure = { ...GERMAN_LOCK, stderr: "error: cannot lock ref 'refs/remotes/origin/main': second" };
  const runner = new QueueRunner([GERMAN_LOCK, ref(OLD), retryFailure, ref(OLD)]);
  const { sleep, pauses } = recordingSleeper();

  const result = fetchBranch(runner, REPOSITORY, "main", { timeoutMs: 60_000, expectedCommit: REMOTE, sleep });

  assert.deepEqual(result, retryFailure);
  assert.equal(runner.fetches(), 2);
  assert.deepEqual(pauses, [RETRY_PAUSE_MS]);
});

test("without an expected commit a lock failure only retries and runs no ref check", () => {
  const runner = new QueueRunner([GERMAN_LOCK, OK]);
  const { sleep, pauses } = recordingSleeper();

  assert.deepEqual(fetchBranch(runner, REPOSITORY, "main", { timeoutMs: 60_000, sleep }), OK);
  assert.equal(runner.fetches(), 2);
  assert.equal(runner.refChecks(), 0);
  assert.deepEqual(pauses, [RETRY_PAUSE_MS]);
});

test("other failures, timeouts, and runner throws are not retried and do not pause", () => {
  for (const failure of [AUTH_FAILURE, TIMEOUT, new Error("spawn git ENOENT")]) {
    const runner = new QueueRunner([failure, ref(OLD)]);
    const { sleep, pauses } = recordingSleeper();

    const result = fetchBranch(runner, REPOSITORY, "main", { timeoutMs: 60_000, expectedCommit: REMOTE, sleep });

    assert.deepEqual(result, failure instanceof Error ? { code: 1, stdout: "", stderr: "spawn git ENOENT" } : failure);
    assert.equal(runner.fetches(), 1);
    assert.deepEqual(pauses, []);
  }
});

test("the fetch passes the time limit to the runner", () => {
  const seen: unknown[] = [];
  const runner: Runner = {
    run(_command, _args, options) {
      seen.push(options);
      return OK;
    },
  };

  fetchBranch(runner, REPOSITORY, "main", { timeoutMs: 1_234, sleep: () => undefined });
  assert.deepEqual(seen, [{ timeoutMs: 1_234 }]);
});

test("parseLsRemoteCommit reads the commit of the first line", () => {
  assert.equal(parseLsRemoteCommit(`${REMOTE}\trefs/heads/main\n`), REMOTE);
  assert.equal(parseLsRemoteCommit(""), undefined);
  assert.equal(parseLsRemoteCommit("not-a-commit\trefs/heads/main\n"), undefined);
});
