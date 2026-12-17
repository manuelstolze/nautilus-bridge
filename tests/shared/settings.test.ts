import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { readSettings, runSettingsCommand, settingsPath, settingsText, writeDeck } from "../../src/shared/settings.ts";

function withConfig(run: (environment: { XDG_CONFIG_HOME: string }, path: string) => void): void {
  const configHome = mkdtempSync(join(tmpdir(), "bridge-settings-"));
  const environment = { XDG_CONFIG_HOME: configHome };
  try {
    run(environment, settingsPath(environment, "/unused-home"));
  } finally {
    rmSync(configHome, { recursive: true, force: true });
  }
}

function writeSettings(path: string, content: string): void {
  mkdirSync(join(path, ".."), { recursive: true });
  writeFileSync(path, content);
}

test("the settings file lives in XDG_CONFIG_HOME, or in ~/.config without it", () => {
  assert.equal(settingsPath({ XDG_CONFIG_HOME: "/config" }, "/home/me"), "/config/nautilus-bridge/settings.json");
  assert.equal(settingsPath({}, "/home/me"), "/home/me/.config/nautilus-bridge/settings.json");
});

test("a missing settings file means off, without a warning", () => {
  withConfig((environment, path) => {
    assert.deepEqual(readSettings(environment, "/unused-home"), {
      path,
      settings: {
        trustRepository: false,
        maxAgents: 3,
        maxReviews: 1,
        interval: 300,
        harnessType: "pi",
        harnessModel: "default",
        delegateUntargeted: false,
      },
      defaults: {
        maxAgents: true,
        maxReviews: true,
        interval: true,
        harnessType: true,
        harnessModel: true,
        delegateUntargeted: true,
      },
      warnings: [],
    });
  });
});

test("a missing trustRepository key means off", () => {
  withConfig((environment, path) => {
    writeSettings(path, JSON.stringify({ version: 1 }));
    const result = readSettings(environment, "/unused-home");
    assert.equal(result.settings.trustRepository, false);
    assert.deepEqual(result.warnings, []);
  });
});

test("trustRepository true reads as on, false as off", () => {
  withConfig((environment, path) => {
    writeSettings(path, JSON.stringify({ version: 1, trustRepository: true }));
    assert.equal(readSettings(environment, "/unused-home").settings.trustRepository, true);
    writeSettings(path, JSON.stringify({ version: 1, trustRepository: false }));
    assert.equal(readSettings(environment, "/unused-home").settings.trustRepository, false);
  });
});

test("an invalid settings file reads as off with a warning that names the file", () => {
  for (const content of [
    "{not json",
    "[]",
    JSON.stringify({ trustRepository: true }),
    JSON.stringify({ version: 2, trustRepository: true }),
    JSON.stringify({ version: 1, trustRepository: "yes" }),
    JSON.stringify({ version: 1, deck: 3 }),
    JSON.stringify({ version: 1, deck: "relative" }),
  ]) {
    withConfig((environment, path) => {
      writeSettings(path, content);
      const result = readSettings(environment, "/unused-home");
      assert.equal(result.settings.trustRepository, false, content);
      assert.equal(result.warnings.length, 1, content);
      assert.ok(result.warnings[0]?.includes(path), content);
    });
  }
});

test("bridge settings --trust-repository on creates the file with version 1", () => {
  withConfig((environment, path) => {
    const result = runSettingsCommand(
      ["--trust-repository", "on", "--json"],
      { ...environment, NAUTILUS_MACHINE: "box-1" },
      "/unused-home",
    );
    assert.equal(result.kind, "report");
    assert.ok(result.kind === "report");
    assert.equal(result.json, true);
    assert.deepEqual(result.report, {
      ok: true,
      path,
      machine: "box-1",
      trust_repository: true,
      deck: null,
      max_agents: 3,
      max_agents_default: true,
      max_reviews: 1,
      max_reviews_default: true,
      interval: 300,
      interval_default: true,
      harness_type: "pi",
      harness_type_default: true,
      harness_model: "default",
      harness_model_default: true,
      delegate_untargeted: false,
      delegate_untargeted_default: true,
      changed: true,
      warnings: [],
    });
    assert.deepEqual(JSON.parse(readFileSync(path, "utf8")), { version: 1, trustRepository: true });
    assert.deepEqual(
      readdirSync(join(path, "..")).filter((name) => name.endsWith(".tmp")),
      [],
    );
  });
});

test("bridge settings --trust-repository off keeps other keys and reports no change when already off", () => {
  withConfig((environment, path) => {
    writeSettings(path, JSON.stringify({ version: 1, trustRepository: true, other: "kept" }));
    const off = runSettingsCommand(["--trust-repository", "off"], environment, "/unused-home");
    assert.ok(off.kind === "report");
    assert.equal(off.report.changed, true);
    assert.equal(off.report.trust_repository, false);
    assert.deepEqual(JSON.parse(readFileSync(path, "utf8")), { version: 1, trustRepository: false, other: "kept" });
    const again = runSettingsCommand(["--trust-repository", "off"], environment, "/unused-home");
    assert.ok(again.kind === "report");
    assert.equal(again.report.changed, false);
  });
});

test("bridge settings --trust-repository replaces an invalid file and warns about it", () => {
  withConfig((environment, path) => {
    writeSettings(path, "{not json");
    const result = runSettingsCommand(["--trust-repository", "on"], environment, "/unused-home");
    assert.ok(result.kind === "report");
    assert.equal(result.report.trust_repository, true);
    assert.equal(result.report.warnings.length, 1);
    assert.match(result.report.warnings[0] ?? "", /replaced it/);
    assert.deepEqual(JSON.parse(readFileSync(path, "utf8")), { version: 1, trustRepository: true });
  });
});

test("bridge settings shows the settings without writing, and warns on an invalid file", () => {
  withConfig((environment, path) => {
    const shown = runSettingsCommand([], { ...environment, NAUTILUS_MACHINE: "box-1" }, "/unused-home");
    assert.ok(shown.kind === "report");
    assert.equal(shown.json, false);
    assert.equal(
      settingsText(shown.report),
      `settings: ${path}\nmachine: box-1\ntrust repository: off\ndeck: not set\nmax agents: 3 (default)\nmax reviews: 1 (default)\ninterval: 300 (default)\nharness type: pi (default)\nharness model: default (default)\ndelegate untargeted: off (default)\n`,
    );
    assert.equal(existsSync(path), false);
    writeSettings(path, "[]");
    const invalid = runSettingsCommand(["--json"], environment, "/unused-home");
    assert.ok(invalid.kind === "report");
    assert.equal(invalid.report.trust_repository, false);
    assert.ok(invalid.report.warnings[0]?.includes(path));
  });
});

test("bridge settings rejects a value other than on or off as a usage error", () => {
  withConfig((environment) => {
    const result = runSettingsCommand(["--trust-repository", "maybe", "--json"], environment, "/unused-home");
    assert.ok(result.kind === "error");
    assert.equal(result.error.code, "usage");
    assert.equal(result.json, true);
  });
});

test("saving the deck keeps trustRepository and every other key", () => {
  withConfig((environment, path) => {
    writeSettings(path, JSON.stringify({ version: 1, trustRepository: true, other: "kept" }));
    assert.deepEqual(writeDeck("/home/me/nautilus", environment, "/unused-home"), { changed: true, warnings: [] });
    assert.deepEqual(JSON.parse(readFileSync(path, "utf8")), {
      version: 1,
      trustRepository: true,
      other: "kept",
      deck: "/home/me/nautilus",
    });
    assert.deepEqual(writeDeck("/home/me/nautilus", environment, "/unused-home"), { changed: false, warnings: [] });
  });
});

test("saving trustRepository keeps the deck, and bridge settings shows it as text and JSON", () => {
  withConfig((environment) => {
    writeDeck("/home/me/nautilus", environment, "/unused-home");
    const result = runSettingsCommand(["--trust-repository", "on", "--json"], environment, "/unused-home");
    assert.ok(result.kind === "report");
    assert.equal(result.report.deck, "/home/me/nautilus");
    assert.equal(result.report.trust_repository, true);
    assert.match(settingsText(result.report), /^deck: \/home\/me\/nautilus$/m);
  });
});

test("bridge settings writes all watcher and harness values in one update", () => {
  withConfig((environment, path) => {
    const result = runSettingsCommand(
      [
        "--max-agents",
        "4",
        "--max-reviews",
        "2",
        "--interval",
        "120",
        "--harness-type",
        "claude",
        "--model",
        "sonnet",
        "--trust-repository",
        "on",
        "--json",
      ],
      environment,
      "/unused-home",
    );
    assert.ok(result.kind === "report");
    assert.equal(result.report.changed, true);
    assert.deepEqual(
      [
        result.report.max_agents,
        result.report.max_reviews,
        result.report.interval,
        result.report.max_agents_default,
        result.report.max_reviews_default,
        result.report.interval_default,
      ],
      [4, 2, 120, false, false, false],
    );
    assert.deepEqual(JSON.parse(readFileSync(path, "utf8")), {
      version: 1,
      maxAgents: 4,
      maxReviews: 2,
      interval: 120,
      harnessType: "claude",
      harnessModel: "sonnet",
      trustRepository: true,
    });
    assert.deepEqual(
      readdirSync(join(path, "..")).filter((name) => name.endsWith(".tmp")),
      [],
    );
  });
});

test("bridge settings removes values set to default", () => {
  withConfig((environment, path) => {
    writeSettings(path, JSON.stringify({ version: 1, maxAgents: 4, interval: 120 }));
    const result = runSettingsCommand(
      ["--max-agents", "default", "--interval", "default"],
      environment,
      "/unused-home",
    );
    assert.ok(result.kind === "report");
    assert.equal(result.report.max_agents, 3);
    assert.equal(result.report.max_agents_default, true);
    assert.equal(result.report.interval, 300);
    assert.equal(result.report.interval_default, true);
    assert.equal(result.report.changed, true);
    assert.deepEqual(JSON.parse(readFileSync(path, "utf8")), { version: 1 });
    const again = runSettingsCommand(["--max-agents", "default", "--interval", "default"], environment, "/unused-home");
    assert.ok(again.kind === "report");
    assert.equal(again.report.changed, false);
  });
});

test("bridge settings reports each effective default in text and JSON", () => {
  withConfig((environment) => {
    const result = runSettingsCommand(["--json"], environment, "/unused-home");
    assert.ok(result.kind === "report");
    assert.deepEqual(
      [
        result.report.max_agents,
        result.report.max_reviews,
        result.report.interval,
        result.report.harness_type,
        result.report.harness_model,
      ],
      [3, 1, 300, "pi", "default"],
    );
    assert.ok(
      result.report.max_agents_default &&
        result.report.max_reviews_default &&
        result.report.interval_default &&
        result.report.harness_type_default &&
        result.report.harness_model_default,
    );
    assert.equal(result.report.trust_repository, false);
    assert.equal(result.report.changed, false);
  });
});

test("an invalid setting key reports a warning and uses its default", () => {
  withConfig((environment, path) => {
    writeSettings(path, JSON.stringify({ version: 1, maxAgents: 0, maxReviews: 2 }));
    const result = runSettingsCommand(["--json"], environment, "/unused-home");
    assert.ok(result.kind === "report");
    assert.equal(result.report.max_agents, 3);
    assert.equal(result.report.max_agents_default, true);
    assert.equal(result.report.max_reviews, 2);
    assert.equal(result.report.max_reviews_default, false);
    assert.match(result.report.warnings[0] ?? "", /maxAgents/);
  });
});

test("bridge settings validates models for the resulting harness before writing", () => {
  withConfig((environment, path) => {
    const saved = runSettingsCommand(["--harness-type", "claude", "--model", "sonnet"], environment, "/unused-home");
    assert.ok(saved.kind === "report");
    const before = readFileSync(path, "utf8");

    const wrongType = runSettingsCommand(["--harness-type", "pi"], environment, "/unused-home");
    assert.ok(wrongType.kind === "error");
    assert.equal(wrongType.error.code, "usage");
    assert.match(wrongType.error.message, /default/);
    assert.equal(readFileSync(path, "utf8"), before);

    const resetModel = runSettingsCommand(["--harness-type", "pi", "--model", "default"], environment, "/unused-home");
    assert.ok(resetModel.kind === "report");
    assert.equal(readSettings(environment, "/unused-home").settings.harnessType, "pi");
    assert.equal(readSettings(environment, "/unused-home").settings.harnessModel, "default");

    const unknownModel = runSettingsCommand(["--model", "gpt-x"], environment, "/unused-home");
    assert.ok(unknownModel.kind === "error");
    assert.equal(unknownModel.error.code, "usage");
    assert.match(unknownModel.error.message, /default/);
    assert.deepEqual(JSON.parse(readFileSync(path, "utf8")), { version: 1, harnessType: "pi" });
  });
});

test("bridge settings saves copilot with model default and refuses an unknown harness type", () => {
  withConfig((environment) => {
    const saved = runSettingsCommand(["--harness-type", "copilot", "--model", "default"], environment, "/unused-home");
    assert.ok(saved.kind === "report");
    assert.equal(saved.report.harness_type, "copilot");
    assert.equal(readSettings(environment, "/unused-home").settings.harnessType, "copilot");
    assert.equal(readSettings(environment, "/unused-home").settings.harnessModel, "default");

    const unknown = runSettingsCommand(["--harness-type", "codex"], environment, "/unused-home");
    assert.ok(unknown.kind === "error");
    assert.equal(unknown.error.message, "--harness-type must be one of pi, claude, copilot, default");
  });
});

test("bridge settings accepts a Copilot model from harness-models.json", () => {
  withConfig((environment) => {
    mkdirSync(join(environment.XDG_CONFIG_HOME, "nautilus-bridge"), { recursive: true });
    writeFileSync(
      join(environment.XDG_CONFIG_HOME, "nautilus-bridge", "harness-models.json"),
      JSON.stringify({ pi: [], copilot: ["gpt-x"] }),
    );
    const saved = runSettingsCommand(["--harness-type", "copilot", "--model", "gpt-x"], environment, "/unused-home");
    assert.ok(saved.kind === "report", JSON.stringify(saved));
    assert.equal(saved.report.harness_model, "gpt-x");
  });
});

test("bridge settings sends SIGHUP only when a watcher value changes", () => {
  withConfig((environment) => {
    const signals: NodeJS.Signals[] = [];
    const notify = (signal: NodeJS.Signals): void => {
      signals.push(signal);
    };
    const update = (args: string[]) => runSettingsCommand(args, environment, "/unused-home", notify);

    assert.ok(update(["--max-agents", "4"]).kind === "report");
    assert.deepEqual(signals, ["SIGHUP"]);
    assert.ok(update(["--max-agents", "4"]).kind === "report");
    assert.deepEqual(signals, ["SIGHUP"]);
    assert.ok(update(["--harness-type", "claude", "--model", "sonnet"]).kind === "report");
    assert.ok(update(["--trust-repository", "on"]).kind === "report");
    assert.deepEqual(signals, ["SIGHUP"]);
    assert.ok(update(["--interval", "120"]).kind === "report");
    assert.deepEqual(signals, ["SIGHUP", "SIGHUP"]);
    assert.ok(update(["--max-agents", "default"]).kind === "report");
    assert.deepEqual(signals, ["SIGHUP", "SIGHUP", "SIGHUP"]);
  });
});

test("bridge settings validates every numeric setting before writing", () => {
  for (const [option, value] of [
    ["--max-agents", "0"],
    ["--max-reviews", "x"],
    ["--interval", "59"],
  ]) {
    withConfig((environment, path) => {
      const result = runSettingsCommand(
        [option, value, "--trust-repository", "on", "--json"],
        environment,
        "/unused-home",
      );
      assert.ok(result.kind === "error");
      assert.equal(result.error.code, "usage");
      assert.match(result.error.message, new RegExp(option));
      assert.equal(existsSync(path), false);
    });
  }
});

test("a missing delegateUntargeted key reports off with its default flag", () => {
  withConfig((environment, path) => {
    writeSettings(path, JSON.stringify({ version: 1, trustRepository: true }));
    const result = runSettingsCommand(["--json"], environment, "/unused-home");
    assert.ok(result.kind === "report");
    assert.equal(result.report.delegate_untargeted, false);
    assert.equal(result.report.delegate_untargeted_default, true);
    assert.deepEqual(result.report.warnings, []);
  });
});

test("bridge settings --delegate-untargeted on and off store delegateUntargeted and report it", () => {
  withConfig((environment, path) => {
    const on = runSettingsCommand(["--delegate-untargeted", "on", "--json"], environment, "/unused-home");
    assert.ok(on.kind === "report");
    assert.equal(on.report.changed, true);
    assert.equal(on.report.delegate_untargeted, true);
    assert.equal(on.report.delegate_untargeted_default, false);
    assert.deepEqual(JSON.parse(readFileSync(path, "utf8")), { version: 1, delegateUntargeted: true });
    assert.match(settingsText(on.report), /\ndelegate untargeted: on\n/);
    const off = runSettingsCommand(["--delegate-untargeted", "off"], environment, "/unused-home");
    assert.ok(off.kind === "report");
    assert.equal(off.report.delegate_untargeted, false);
    assert.equal(off.report.delegate_untargeted_default, false);
    assert.deepEqual(JSON.parse(readFileSync(path, "utf8")), { version: 1, delegateUntargeted: false });
    assert.match(settingsText(off.report), /\ndelegate untargeted: off\n/);
  });
});

test("an invalid stored delegateUntargeted gives a warning and reads as off", () => {
  withConfig((environment, path) => {
    writeSettings(path, JSON.stringify({ version: 1, delegateUntargeted: "yes", maxAgents: 2 }));
    const read = readSettings(environment, "/unused-home");
    assert.equal(read.settings.delegateUntargeted, false);
    assert.equal(read.defaults.delegateUntargeted, true);
    assert.deepEqual(read.invalidSettings, ["delegateUntargeted"]);
    assert.equal(read.settings.maxAgents, 2);
    const result = runSettingsCommand(["--json"], environment, "/unused-home");
    assert.ok(result.kind === "report");
    assert.equal(result.report.delegate_untargeted, false);
    assert.equal(result.report.warnings.length, 1);
    assert.match(result.report.warnings[0] ?? "", /delegateUntargeted/);
  });
});

test("bridge settings rejects a --delegate-untargeted value other than on or off", () => {
  withConfig((environment, path) => {
    const result = runSettingsCommand(["--delegate-untargeted", "default", "--json"], environment, "/unused-home");
    assert.ok(result.kind === "error");
    assert.equal(result.error.code, "usage");
    assert.equal(existsSync(path), false);
  });
});

test("bridge settings sends SIGHUP when delegate_untargeted changes", () => {
  withConfig((environment) => {
    const signals: NodeJS.Signals[] = [];
    const notify = (signal: NodeJS.Signals): void => {
      signals.push(signal);
    };
    const update = (args: string[]) => runSettingsCommand(args, environment, "/unused-home", notify);
    assert.ok(update(["--delegate-untargeted", "on"]).kind === "report");
    assert.deepEqual(signals, ["SIGHUP"]);
    assert.ok(update(["--delegate-untargeted", "on"]).kind === "report");
    assert.deepEqual(signals, ["SIGHUP"]);
    assert.ok(update(["--delegate-untargeted", "off"]).kind === "report");
    assert.deepEqual(signals, ["SIGHUP", "SIGHUP"]);
  });
});

test("bridge settings reports the machine name from NAUTILUS_MACHINE, else the lowercased host name", () => {
  withConfig((environment) => {
    const given = runSettingsCommand(["--json"], { ...environment, NAUTILUS_MACHINE: "box-1" }, "/unused-home");
    assert.ok(given.kind === "report");
    assert.equal(given.report.machine, "box-1");
    const derived = runSettingsCommand([], environment, "/unused-home", undefined, () => "Box-2.Local");
    assert.ok(derived.kind === "report");
    assert.equal(derived.report.machine, "box-2.local");
  });
});

test("bridge settings with an invalid machine name still succeeds, reports null, and warns", () => {
  withConfig((environment, path) => {
    const bad = { ...environment, NAUTILUS_MACHINE: "Bad_Name" };
    const shown = runSettingsCommand(["--json"], bad, "/unused-home");
    assert.ok(shown.kind === "report");
    assert.equal(shown.report.machine, null);
    assert.equal(shown.report.warnings.length, 1);
    assert.match(shown.report.warnings[0] ?? "", /machine name 'Bad_Name'.*is not valid/);
    const set = runSettingsCommand(["--max-agents", "2"], bad, "/unused-home");
    assert.ok(set.kind === "report");
    assert.equal(set.report.machine, null);
    assert.equal(set.report.max_agents, 2);
    assert.equal(set.report.warnings.length, 1);
    assert.equal(JSON.parse(readFileSync(path, "utf8")).maxAgents, 2);
  });
});

test("bridge settings text names the machine, or says the name is not valid", () => {
  withConfig((environment) => {
    const valid = runSettingsCommand([], { ...environment, NAUTILUS_MACHINE: "box-1" }, "/unused-home");
    assert.ok(valid.kind === "report");
    assert.match(settingsText(valid.report), /^machine: box-1$/m);
    const invalid = runSettingsCommand([], { ...environment, NAUTILUS_MACHINE: "Bad_Name" }, "/unused-home");
    assert.ok(invalid.kind === "report");
    assert.match(settingsText(invalid.report), /^machine: not valid/m);
  });
});
