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
      settings: { trustRepository: false },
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
    const result = runSettingsCommand(["--trust-repository", "on", "--json"], environment, "/unused-home");
    assert.equal(result.kind, "report");
    assert.ok(result.kind === "report");
    assert.equal(result.json, true);
    assert.deepEqual(result.report, {
      ok: true,
      path,
      trust_repository: true,
      deck: null,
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
    const shown = runSettingsCommand([], environment, "/unused-home");
    assert.ok(shown.kind === "report");
    assert.equal(shown.json, false);
    assert.equal(settingsText(shown.report), `settings: ${path}\ntrust repository: off\ndeck: not set\n`);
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
    assert.deepEqual(JSON.parse(readFileSync(path, "utf8")), { version: 1 });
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
