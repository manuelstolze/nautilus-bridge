import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { harnessModels, isKnownModel } from "../../src/shared/harness-models.ts";

function temporaryDirectory(): string {
  return mkdtempSync(join(tmpdir(), "bridge-harness-models-"));
}

test("lists Claude aliases and only default for Pi when the config is missing", () => {
  const home = temporaryDirectory();
  try {
    assert.deepEqual(harnessModels({}, home), {
      models: { claude: ["default", "opus", "sonnet", "haiku"], pi: ["default"], copilot: ["default"] },
      warnings: [],
    });
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("reads Pi models from XDG_CONFIG_HOME and removes duplicate defaults", () => {
  const configHome = temporaryDirectory();
  const configDirectory = join(configHome, "nautilus-bridge");
  mkdirSync(configDirectory);
  writeFileSync(join(configDirectory, "harness-models.json"), JSON.stringify({ pi: ["openai/gpt-5", "default"] }));
  try {
    const result = harnessModels({ XDG_CONFIG_HOME: configHome }, "/unused-home");
    assert.deepEqual(result.models, {
      claude: ["default", "opus", "sonnet", "haiku"],
      pi: ["default", "openai/gpt-5"],
      copilot: ["default"],
    });
    assert.deepEqual(result.warnings, []);
  } finally {
    rmSync(configHome, { recursive: true, force: true });
  }
});

test("uses the home .config path when XDG_CONFIG_HOME is empty", () => {
  const home = temporaryDirectory();
  const configDirectory = join(home, ".config", "nautilus-bridge");
  mkdirSync(configDirectory, { recursive: true });
  writeFileSync(join(configDirectory, "harness-models.json"), JSON.stringify({ pi: ["provider/model"] }));
  try {
    const result = harnessModels({ XDG_CONFIG_HOME: "" }, home);
    assert.deepEqual(result.models.pi, ["default", "provider/model"]);
    assert.deepEqual(result.warnings, []);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("invalid JSON and an invalid shape use the default and report a warning", () => {
  for (const content of ["{", JSON.stringify({ pi: ["openai/gpt-5", 42] }), JSON.stringify([])]) {
    const result = harnessModels({}, "/unused-home", () => content);
    assert.deepEqual(result.models.pi, ["default"]);
    assert.equal(result.warnings.length, 1);
    assert.match(result.warnings[0], /invalid|expected/);
  }
});

test("an unreadable config uses the default and reports a warning", () => {
  const unreadable = Object.assign(new Error("permission denied"), { code: "EACCES" });
  const result = harnessModels({}, "/unused-home", () => {
    throw unreadable;
  });

  assert.deepEqual(result.models.pi, ["default"]);
  assert.deepEqual(result.warnings, [
    "Cannot read harness model config /unused-home/.config/nautilus-bridge/harness-models.json: permission denied; using default for pi and copilot.",
  ]);
});

test("checks a model against the selected harness list", () => {
  const models = { claude: ["default", "opus"], pi: ["default", "openai/gpt-5"], copilot: ["default", "gpt-x"] };

  assert.equal(isKnownModel("claude", "opus", models), true);
  assert.equal(isKnownModel("claude", "openai/gpt-5", models), false);
  assert.equal(isKnownModel("pi", "openai/gpt-5", models), true);
  assert.equal(isKnownModel("copilot", "gpt-x", models), true);
  assert.equal(isKnownModel("copilot", "openai/gpt-5", models), false);
});

test("reads Copilot models next to Pi models and removes duplicate defaults", () => {
  const result = harnessModels({}, "/unused-home", () =>
    JSON.stringify({ pi: ["a/b"], copilot: ["gpt-x", "default"] }),
  );

  assert.deepEqual(result.models.copilot, ["default", "gpt-x"]);
  assert.deepEqual(result.models.pi, ["default", "a/b"]);
  assert.deepEqual(result.warnings, []);
});

test("a config without a Copilot list allows only default for Copilot, without a warning", () => {
  const result = harnessModels({}, "/unused-home", () => JSON.stringify({ pi: ["a/b"] }));

  assert.deepEqual(result.models.copilot, ["default"]);
  assert.deepEqual(result.warnings, []);
});

test("an invalid Copilot list allows only default for Copilot and warns with the file name", () => {
  const path = "/unused-home/.config/nautilus-bridge/harness-models.json";
  const result = harnessModels({}, "/unused-home", () => JSON.stringify({ pi: ["a/b"], copilot: ["gpt x", 42] }));

  assert.deepEqual(result.models.copilot, ["default"]);
  assert.deepEqual(result.models.pi, ["default", "a/b"]);
  assert.equal(result.warnings.length, 1);
  assert.match(result.warnings[0], new RegExp(path.replaceAll(".", "\\.")));
  assert.match(result.warnings[0], /copilot/);
});
