import assert from "node:assert/strict";
import test from "node:test";
import {
  BACKEND_NAMES,
  backendProblem,
  changeBackend,
  detectBackend,
  NOT_IN_HERDR_MESSAGE,
  otherBackend,
} from "../../../src/stations/helm/backend.ts";
import type { Runner } from "../../../src/shared/types.ts";
import { InMemoryHc } from "./in-memory-hc.ts";
import { ERROR_CODES } from "../../../src/shared/errors.ts";

test("detectBackend prefers herdr-core, then Herdr TUI, else none", () => {
  assert.equal(detectBackend({ HC_TERMINAL_ID: "t3" }), "hc");
  assert.equal(detectBackend({ HERDR_ENV: "1" }), "herdr");
  assert.equal(detectBackend({ HC_TERMINAL_ID: "t3", HERDR_ENV: "1" }), "hc");
  assert.equal(detectBackend({ HERDR_ENV: "0" }), undefined);
  assert.equal(detectBackend({}), undefined);
});

test("the not-in-herdr message and meaning name both backends", () => {
  for (const text of [NOT_IN_HERDR_MESSAGE, ERROR_CODES["not-in-herdr"].meaning]) {
    assert.match(text, /Herdr TUI/);
    assert.match(text, /herdr-core/);
  }
  assert.match(NOT_IN_HERDR_MESSAGE, /HERDR_ENV=1/);
  assert.match(NOT_IN_HERDR_MESSAGE, /HC_TERMINAL_ID/);
  assert.deepEqual(BACKEND_NAMES, { hc: "herdr-core", herdr: "Herdr TUI" });
});

function recorded(hc: InMemoryHc): Runner & { commands: string[] } {
  const commands: string[] = [];
  return {
    commands,
    run(command, args) {
      commands.push(command);
      return command === "hc" ? hc.run(command, args) : { code: 1, stdout: "", stderr: `${command}: not found` };
    },
  };
}

test("changeBackend asks hc only and finds herdr-core or nothing", () => {
  const held = new InMemoryHc(() => 0);
  held.addTerminal({ state: "finished", labels: { "nautilus.change": "NBR-0006" } });
  const empty = new InMemoryHc(() => 0);
  const silent = new InMemoryHc(() => 0);
  silent.failures.ls = { stderr: "no server" };
  for (const [hc, expected] of [
    [held, "hc"],
    [empty, undefined],
    [silent, undefined],
  ] as const) {
    const runner = recorded(hc);
    assert.equal(changeBackend(runner, "NBR-0006"), expected);
    assert.deepEqual(runner.commands, ["hc"]);
  }
});

test("inside herdr-core otherBackend never names Herdr TUI and never runs herdr", () => {
  for (const hc of [
    new InMemoryHc(() => 0),
    (() => {
      const held = new InMemoryHc(() => 0);
      held.addTerminal({ labels: { "nautilus.change": "NBR-0006" } });
      return held;
    })(),
  ]) {
    const runner = recorded(hc);
    assert.equal(otherBackend(runner, "hc", "NBR-0006", "No prompt was sent."), undefined);
    assert.equal(runner.commands.includes("herdr"), false);
  }
  const held = new InMemoryHc(() => 0);
  held.addTerminal({ labels: { "nautilus.change": "NBR-0006" } });
  assert.match(
    otherBackend(recorded(held), "herdr", "NBR-0006", "No prompt was sent.") ?? "",
    /^NBR-0006 was delegated on herdr-core\./,
  );
});

test("backendProblem names hc when it does not answer or has an unsupported version", () => {
  const silent = new InMemoryHc(() => 0);
  silent.failures["server status"] = { stderr: "no server" };
  assert.equal(backendProblem(silent, "hc"), "hc does not answer: no server");
  const old = new InMemoryHc(() => 0);
  old.version = "0.0.1";
  assert.match(backendProblem(old, "hc") ?? "", /^hc 0\.0\.1 is not supported/);
  assert.equal(backendProblem(new InMemoryHc(() => 0), "hc"), undefined);
});

test("backendProblem names herdr when it does not answer, and asks only herdr", () => {
  const commands: string[] = [];
  const runner: Runner = {
    run(command) {
      commands.push(command);
      return { code: 1, stdout: "", stderr: "herdr: not running\n" };
    },
  };
  assert.equal(backendProblem(runner, "herdr"), "herdr does not answer: herdr: not running");
  assert.deepEqual(commands, ["herdr"]);
  assert.equal(backendProblem({ run: () => ({ code: 0, stdout: "", stderr: "" }) }, "herdr"), undefined);
});
