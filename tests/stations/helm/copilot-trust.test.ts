import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  copilotTrustFiles,
  recordCopilotTrust,
  trustBeforeCopilot,
  trustFolderBeforeCopilot,
  type CopilotTrust,
  type CopilotTrustFiles,
} from "../../../src/stations/helm/copilot-trust.ts";
import type { SettingsRead } from "../../../src/shared/settings.ts";
import type { Runner } from "../../../src/shared/types.ts";

const COPILOT_FILE = "/home/me/.copilot/config.json";
const REPOSITORY = "/work/repository";
const COMMENTS = `// User settings belong in settings.json.
// This file is managed automatically.
{
  // the model
  "model": "gpt-5", // inline comment
  "banner": "never",
  "url": "https://example.com/a//b",
  "trustedFolders": [
    "/other"
  ],
  "nested": { "list": [1, { "deep": true }] }
}
`;

type MemoryFiles = CopilotTrustFiles & { contents: Map<string, string>; writes: string[] };

function memoryFiles(initial?: string, overrides: Partial<CopilotTrustFiles> = {}): MemoryFiles {
  const contents = new Map<string, string>();
  if (initial !== undefined) contents.set(COPILOT_FILE, initial);
  const writes: string[] = [];
  return {
    contents,
    writes,
    path: COPILOT_FILE,
    read(path) {
      const content = contents.get(path);
      if (content === undefined) throw Object.assign(new Error(`ENOENT: ${path}`), { code: "ENOENT" });
      return content;
    },
    write(path, content) {
      writes.push(path);
      contents.set(path, content);
    },
    rename(from, to) {
      const content = contents.get(from);
      if (content === undefined) throw new Error(`no ${from}`);
      contents.delete(from);
      contents.set(to, content);
    },
    remove(path) {
      contents.delete(path);
    },
    ...overrides,
  };
}

function text(files: MemoryFiles): string {
  return files.contents.get(COPILOT_FILE) ?? "";
}

// The file's text without its comment lines, parsed as JSON.
function parsed(content: string): Record<string, unknown> {
  const withoutComments = content
    .split("\n")
    .filter((line) => !line.trim().startsWith("//"))
    .map((line) => line.replace(/, \/\/ inline comment$/, ","))
    .join("\n");
  return JSON.parse(withoutComments) as Record<string, unknown>;
}

function temporaryFiles(files: MemoryFiles): string[] {
  return [...files.contents.keys()].filter((path) => path.endsWith(".tmp"));
}

function settings(trustRepository: boolean): SettingsRead {
  return {
    ok: true,
    settings: { trustRepository },
    defaults: {},
    warnings: ["a settings warning"],
    invalidSettings: [],
  } as unknown as SettingsRead;
}

function trustFor(files: MemoryFiles, trustRepository: boolean): CopilotTrust {
  return { settings: () => settings(trustRepository), files };
}

const gitRunner: Runner = {
  run(command, args) {
    if (command === "git" && args.includes("--git-common-dir"))
      return { code: 0, stdout: `${REPOSITORY}/.git\n`, stderr: "" };
    return { code: 1, stdout: "", stderr: "not a repository" };
  },
};

test("the main checkout is added to trustedFolders, keeping every other key and the comments", () => {
  const files = memoryFiles(COMMENTS);
  assert.deepEqual(recordCopilotTrust(REPOSITORY, files), { result: "written" });

  const content = text(files);
  assert.match(
    content,
    /^\/\/ User settings belong in settings\.json\.\n\/\/ This file is managed automatically\.\n\{/,
  );
  assert.ok(content.includes("  // the model\n"));
  assert.ok(content.includes('"model": "gpt-5", // inline comment'));
  assert.ok(content.includes('"url": "https://example.com/a//b"'));
  const expected = parsed(COMMENTS);
  expected.trustedFolders = ["/other", REPOSITORY];
  assert.deepEqual(parsed(content), expected);
  assert.deepEqual(temporaryFiles(files), []);
});

test("a second run adds no duplicate and writes nothing", () => {
  const files = memoryFiles(COMMENTS);
  assert.deepEqual(recordCopilotTrust(REPOSITORY, files), { result: "written" });
  const first = text(files);
  const writes = files.writes.length;

  assert.deepEqual(recordCopilotTrust(REPOSITORY, files), { result: "already" });
  assert.equal(text(files), first);
  assert.equal(files.writes.length, writes);
  assert.equal((first.match(new RegExp(`"${REPOSITORY}"`, "g")) ?? []).length, 1);
});

test("a folder that is already listed is not written", () => {
  const files = memoryFiles(`{ "trustedFolders": ["${REPOSITORY}"] }`);
  assert.deepEqual(recordCopilotTrust(REPOSITORY, files), { result: "already" });
  assert.deepEqual(files.writes, []);
});

test("a file without trustedFolders gets the key, and an empty array gets the folder", () => {
  const withoutKey = memoryFiles('{\n  "model": "gpt-5"\n}\n');
  assert.deepEqual(recordCopilotTrust(REPOSITORY, withoutKey), { result: "written" });
  assert.deepEqual(parsed(text(withoutKey)), { model: "gpt-5", trustedFolders: [REPOSITORY] });

  const emptyArray = memoryFiles('{ "trustedFolders": [], "a": 1 }');
  assert.deepEqual(recordCopilotTrust(REPOSITORY, emptyArray), { result: "written" });
  assert.deepEqual(parsed(text(emptyArray)), { trustedFolders: [REPOSITORY], a: 1 });

  const emptyObject = memoryFiles("{}");
  assert.deepEqual(recordCopilotTrust(REPOSITORY, emptyObject), { result: "written" });
  assert.deepEqual(parsed(text(emptyObject)), { trustedFolders: [REPOSITORY] });
});

test("a missing or empty config file is created with only the trusted folder", () => {
  for (const files of [memoryFiles(), memoryFiles("")]) {
    assert.deepEqual(recordCopilotTrust(REPOSITORY, files), { result: "written" });
    assert.deepEqual(parsed(text(files)), { trustedFolders: [REPOSITORY] });
  }
});

test("a trailing comma and a block comment in the file are read and kept", () => {
  const files = memoryFiles('{\n  /* block */\n  "trustedFolders": ["/a", "/b",],\n  "x": 1,\n}\n');
  assert.deepEqual(recordCopilotTrust(REPOSITORY, files), { result: "written" });
  assert.ok(text(files).includes("/* block */"));
  assert.deepEqual(recordCopilotTrust("/a", files), { result: "already" });
  assert.deepEqual(recordCopilotTrust(REPOSITORY, files), { result: "already" });
});

test("the file is read again just before the write, so a change in between is kept", () => {
  const files = memoryFiles('{ "trustedFolders": [] }');
  let reads = 0;
  const read = files.read.bind(files);
  files.read = (path) => {
    reads += 1;
    if (reads === 2) files.contents.set(COPILOT_FILE, '{ "trustedFolders": ["/added/meanwhile"], "later": true }');
    return read(path);
  };
  assert.deepEqual(recordCopilotTrust(REPOSITORY, files), { result: "written" });
  assert.deepEqual(parsed(text(files)), { trustedFolders: ["/added/meanwhile", REPOSITORY], later: true });
});

test("a failing write is a failure with the file name, leaves no temporary file, and does not throw", () => {
  const files = memoryFiles(COMMENTS, {
    write() {
      throw new Error("disk full");
    },
  });
  const result = recordCopilotTrust(REPOSITORY, files);
  assert.equal(result.result, "failed");
  assert.match(
    result.result === "failed" ? result.reason : "",
    /cannot write \/home\/me\/\.copilot\/config\.json: disk full/,
  );
  assert.equal(text(files), COMMENTS);
  assert.deepEqual(temporaryFiles(files), []);
});

test("a failed read-back is a failure", () => {
  const files = memoryFiles(COMMENTS);
  const rename = files.rename.bind(files);
  files.rename = (from, to) => {
    rename(from, to);
    files.contents.set(COPILOT_FILE, COMMENTS);
  };
  const result = recordCopilotTrust(REPOSITORY, files);
  assert.equal(result.result, "failed");
  assert.match(result.result === "failed" ? result.reason : "", /does not list the folder after the write/);

  const unreadable = memoryFiles(COMMENTS);
  const renameOnly = unreadable.rename.bind(unreadable);
  unreadable.rename = (from, to) => {
    renameOnly(from, to);
    unreadable.read = () => {
      throw new Error("permission denied");
    };
  };
  const second = recordCopilotTrust(REPOSITORY, unreadable);
  assert.equal(second.result, "failed");
  assert.match(second.result === "failed" ? second.reason : "", /cannot verify .*permission denied/);
});

test("an unreadable, invalid, or oddly shaped config file is a failure and is not written", () => {
  const unreadable = memoryFiles(COMMENTS, {
    read() {
      throw Object.assign(new Error("permission denied"), { code: "EACCES" });
    },
  });
  for (const files of [
    unreadable,
    memoryFiles("{ not json"),
    memoryFiles("[1, 2]"),
    memoryFiles('{ "trustedFolders": "/a" }'),
    memoryFiles('{ "a": 1 } trailing'),
  ]) {
    const before = text(files);
    assert.equal(recordCopilotTrust(REPOSITORY, files).result, "failed");
    assert.deepEqual(files.writes, []);
    assert.equal(text(files), before);
  }
});

test("with trustRepository on, trustBeforeCopilot records the main checkout once and reports it", () => {
  const files = memoryFiles(COMMENTS);
  const first = trustBeforeCopilot(gitRunner, `${REPOSITORY}/sub`, trustFor(files, true));
  assert.equal(first.trusted, REPOSITORY);
  assert.equal(first.failure, undefined);
  assert.deepEqual(first.warnings, ["a settings warning"]);

  const second = trustBeforeCopilot(gitRunner, REPOSITORY, trustFor(files, true));
  assert.equal(second.trusted, undefined);
  assert.equal((text(files).match(new RegExp(`"${REPOSITORY}"`, "g")) ?? []).length, 1);
});

test("with trustRepository off, the Copilot file is neither read nor written", () => {
  const files = memoryFiles(COMMENTS, {
    read() {
      throw new Error("must not read");
    },
  });
  const step = trustBeforeCopilot(gitRunner, REPOSITORY, trustFor(files, false));
  assert.deepEqual(step, { warnings: ["a settings warning"] });
  assert.deepEqual(files.writes, []);
});

test("a failed write gives a warning that names the folder, and the step does not throw", () => {
  const files = memoryFiles(COMMENTS, {
    write() {
      throw new Error("disk full");
    },
  });
  const step = trustBeforeCopilot(gitRunner, REPOSITORY, trustFor(files, true));
  assert.equal(step.trusted, undefined);
  assert.match(step.failure ?? "", new RegExp(`could not record Copilot's trust for ${REPOSITORY}: cannot write`));
  assert.ok(step.warnings.includes(step.failure ?? ""));
});

test("a path outside Git is a warning, not a write", () => {
  const files = memoryFiles(COMMENTS);
  const outside: Runner = { run: () => ({ code: 128, stdout: "", stderr: "fatal" }) };
  const step = trustBeforeCopilot(outside, "/tmp/nowhere", trustFor(files, true));
  assert.match(
    step.failure ?? "",
    /could not record Copilot's trust for \/tmp\/nowhere: it is not in a Git repository/,
  );
  assert.deepEqual(files.writes, []);
});

test("a folder outside Git is trusted under its real path, and a missing folder is a failure", () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "bridge-copilot-trust-")));
  try {
    const deck = join(root, "deck");
    mkdirSync(deck);
    const files = memoryFiles(COMMENTS);
    const step = trustFolderBeforeCopilot(deck, trustFor(files, true));
    assert.equal(step.trusted, deck);
    assert.deepEqual(parsed(text(files)).trustedFolders, ["/other", deck]);

    const missing = trustFolderBeforeCopilot(join(root, "missing"), trustFor(memoryFiles(COMMENTS), true));
    assert.match(missing.failure ?? "", /could not record Copilot's trust for .*missing/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("the real files live in COPILOT_HOME, else ~/.copilot, and are created with their folder", () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "bridge-copilot-home-")));
  try {
    assert.equal(copilotTrustFiles({}, root).path, join(root, ".copilot", "config.json"));
    const copilotHome = join(root, "elsewhere");
    const files = copilotTrustFiles({ COPILOT_HOME: copilotHome }, root);
    assert.equal(files.path, join(copilotHome, "config.json"));

    assert.deepEqual(recordCopilotTrust(REPOSITORY, files), { result: "written" });
    assert.deepEqual(JSON.parse(readFileSync(files.path, "utf8")), { trustedFolders: [REPOSITORY] });

    writeFileSync(files.path, COMMENTS);
    assert.deepEqual(recordCopilotTrust(REPOSITORY, files), { result: "written" });
    assert.ok(readFileSync(files.path, "utf8").startsWith("// User settings belong in settings.json."));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
