import assert from "node:assert/strict";
import test from "node:test";
import { parseArgs } from "node:util";
import { parseCommandArguments, type CommandArguments } from "../../src/shared/arguments.ts";
import { bridgeCommand, type BridgeCommand } from "../../src/shared/commands.ts";

// One entry that uses every schema keyword the parser reads.
const entry: BridgeCommand = {
  name: "sample",
  usage: [],
  summary: "A test entry.",
  arguments: {
    type: "array",
    prefixItems: [
      { type: "string", title: "change-id", description: "a change ID", pattern: "^[A-Z]{3}-[0-9]{4}$" },
      { type: "string", title: "extra" },
    ],
    items: false,
    minItems: 1,
    maxItems: 2,
  },
  options: {
    type: "object",
    properties: {
      branch: { type: "string" },
      harness: { type: "string", enum: ["pi", "claude"] },
      date: { type: "string", pattern: "^[0-9]{4}-[0-9]{2}-[0-9]{2}$" },
      interval: { type: "integer", minimum: 60 },
      json: { type: "boolean" },
      review: { type: "boolean" },
      "no-review": { type: "boolean" },
    },
    required: ["branch"],
    additionalProperties: false,
  },
  output: { type: "object", fields: {} },
  errors: ["usage"],
};

function parse(...args: string[]): CommandArguments {
  return parseCommandArguments(entry, args);
}

function failure(result: CommandArguments): string {
  assert.equal(result.ok, false, JSON.stringify(result));
  return result.ok ? "" : result.message;
}

test("valid input returns the typed options and the positionals", () => {
  assert.deepEqual(
    parse(
      "NBR-0001",
      "more",
      "--branch",
      "feat/x",
      "--harness",
      "pi",
      "--date",
      "2026-12-05",
      "--interval",
      "60",
      "--json",
    ),
    {
      ok: true,
      help: false,
      options: { branch: "feat/x", harness: "pi", date: "2026-12-05", interval: 60, json: true },
      positionals: ["NBR-0001", "more"],
    },
  );
});

test("an unknown option fails, long or short", () => {
  assert.equal(failure(parse("NBR-0001", "--branch", "b", "--bogus")), "unknown option: --bogus");
  assert.equal(failure(parse("NBR-0001", "--branch", "b", "-x")), "unknown option: -x");
});

test("a boolean option given a value fails", () => {
  assert.match(failure(parse("NBR-0001", "--branch", "b", "--json=yes")), /--json=yes is not accepted/);
  assert.equal(failure(parse("NBR-0001", "more", "--branch", "b", "--json", "yes")), "unexpected argument: yes");
});

test("a string option without a value fails", () => {
  assert.equal(failure(parse("NBR-0001", "--branch")), "--branch needs a value");
});

test("--option=value fails for every option type", () => {
  assert.match(failure(parse("NBR-0001", "--branch=feat/x")), /--branch=feat\/x is not accepted/);
  assert.match(failure(parse("NBR-0001", "--branch", "b", "--interval=60")), /--interval=60 is not accepted/);
});

test("a value that starts with - fails", () => {
  assert.equal(failure(parse("NBR-0001", "--branch", "-x")), "--branch needs a value, not -x");
  assert.equal(failure(parse("NBR-0001", "--branch", "--json")), "--branch needs a value, not --json");
  assert.equal(failure(parse("NBR-0001", "--branch", "b", "--interval", "-60")), "--interval needs a value, not -60");
});

test("a value outside enum fails", () => {
  assert.equal(
    failure(parse("NBR-0001", "--branch", "b", "--harness", "codex")),
    "--harness must be one of pi, claude",
  );
});

test("a value that does not match pattern fails", () => {
  assert.equal(
    failure(parse("NBR-0001", "--branch", "b", "--date", "05.12.2026")),
    "--date must match ^[0-9]{4}-[0-9]{2}-[0-9]{2}$",
  );
});

test("a non-integer and an integer below minimum fail", () => {
  assert.equal(failure(parse("NBR-0001", "--branch", "b", "--interval", "6.5")), "--interval must be a whole number");
  assert.equal(failure(parse("NBR-0001", "--branch", "b", "--interval", "abc")), "--interval must be a whole number");
  assert.equal(failure(parse("NBR-0001", "--branch", "b", "--interval", "59")), "--interval must be at least 60");
});

test("a missing required option fails", () => {
  assert.equal(failure(parse("NBR-0001", "--json")), "--branch is required");
});

test("a positional count below minItems or above maxItems fails", () => {
  assert.equal(failure(parse("--branch", "b")), "missing <change-id>");
  assert.equal(failure(parse("NBR-0001", "two", "three", "--branch", "b")), "unexpected argument: three");
});

test("a positional that does not match its pattern fails", () => {
  assert.equal(failure(parse("nbr-1", "--branch", "b")), "<change-id> must be a change ID: nbr-1");
});

test("--help and -h win over every other argument", () => {
  for (const help of ["--help", "-h"]) {
    assert.deepEqual(parse(help), { ok: true, help: true });
    assert.deepEqual(parse("--bogus", help), { ok: true, help: true });
    assert.deepEqual(parse("--branch=x", "-x", help, "a", "b", "c"), { ok: true, help: true });
  }
});

test("--no-review is an option of its own, not a negation of --review", () => {
  const result = parse("NBR-0001", "--branch", "b", "--review", "--no-review");
  assert.ok(result.ok && !result.help);
  assert.deepEqual(result.options, { branch: "b", review: true, "no-review": true });
  assert.equal(failure(parseCommandArguments(bridgeCommand("watch"), ["--no-once"])), "unknown option: --no-once");
});

test("queue parses --no-review as its own option", () => {
  const result = parseCommandArguments(bridgeCommand("queue"), ["NBR-0001", "--branch", "b", "--no-review"]);
  assert.deepEqual(result, {
    ok: true,
    help: false,
    options: { branch: "b", "no-review": true },
    positionals: ["NBR-0001"],
  });
});

test("parseArgs tokens expose inlineValue, which the = refusal relies on", () => {
  const { tokens } = parseArgs({
    args: ["--branch=x", "--base", "y"],
    options: { branch: { type: "string" }, base: { type: "string" } },
    strict: false,
    tokens: true,
  });
  assert.deepEqual(
    tokens.map((token) => (token.kind === "option" ? token.inlineValue : undefined)),
    [true, false],
  );
});

test("bridgeCommand refuses a command the table does not hold", () => {
  assert.throws(() => bridgeCommand("missing"), /no missing command/);
});
