import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

type SourceFile = { path: string; text: string };

type Token = { kind: "word" | "string" | "template" | "punctuation"; value: string; start: number };

function sourceTokens(text: string): Token[] {
  const tokens: Token[] = [];
  const canStartRegex = (): boolean => {
    const previous = tokens.at(-1);
    if (!previous) return true;
    if (previous.kind === "punctuation") return ![")", "]", "}", "++", "--"].includes(previous.value);
    return (
      previous.kind === "word" &&
      ["return", "throw", "case", "delete", "void", "typeof", "instanceof", "in", "of", "yield", "await"].includes(
        previous.value,
      )
    );
  };

  for (let index = 0; index < text.length;) {
    const character = text[index];
    if (/\s/.test(character)) {
      index += 1;
      continue;
    }
    if (text.startsWith("//", index)) {
      const end = text.indexOf("\n", index + 2);
      index = end < 0 ? text.length : end + 1;
      continue;
    }
    if (text.startsWith("/*", index)) {
      const end = text.indexOf("*/", index + 2);
      index = end < 0 ? text.length : end + 2;
      continue;
    }
    if (character === "'" || character === '"' || character === "`") {
      const quote = character;
      const start = index++;
      let value = "";
      let interpolated = false;
      while (index < text.length && text[index] !== quote) {
        if (text[index] === "\\" && index + 1 < text.length) {
          value += text[index + 1];
          index += 2;
        } else {
          if (quote === "`" && text.startsWith("${", index)) interpolated = true;
          value += text[index++];
        }
      }
      if (index < text.length) index += 1;
      tokens.push({ kind: quote === "`" && interpolated ? "template" : "string", value, start });
      continue;
    }
    if (character === "/" && canStartRegex()) {
      index += 1;
      let inClass = false;
      while (index < text.length && text[index] !== "\n") {
        if (text[index] === "\\") index += 2;
        else if (text[index] === "[") {
          inClass = true;
          index += 1;
        } else if (text[index] === "]") {
          inClass = false;
          index += 1;
        } else if (text[index] === "/" && !inClass) {
          index += 1;
          while (/[A-Za-z]/.test(text[index] ?? "")) index += 1;
          break;
        } else index += 1;
      }
      tokens.push({ kind: "punctuation", value: "<regex>", start: index });
      continue;
    }
    if (/[A-Za-z_$]/.test(character)) {
      const start = index++;
      while (/[A-Za-z0-9_$]/.test(text[index] ?? "")) index += 1;
      tokens.push({ kind: "word", value: text.slice(start, index), start });
      continue;
    }
    const punctuation =
      text.startsWith("=>", index) || text.startsWith("++", index) || text.startsWith("--", index)
        ? text.slice(index, index + 2)
        : character;
    tokens.push({ kind: "punctuation", value: punctuation, start: index });
    index += punctuation.length;
  }
  return tokens;
}

function importSpecifiers(text: string): string[] {
  const tokens = sourceTokens(text);
  const specifiers: string[] = [];
  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index];
    if (token.kind !== "word" || (token.value !== "import" && token.value !== "export")) continue;
    if (tokens[index - 1]?.value === ".") continue;

    let cursor = index + 1;
    if (token.value === "import") {
      if (tokens[cursor]?.value === ".") continue;
      if (tokens[cursor]?.value === "(" && tokens[cursor + 1]?.kind === "string") {
        specifiers.push(tokens[cursor + 1].value);
        continue;
      }
      if (tokens[cursor]?.kind === "string") {
        specifiers.push(tokens[cursor].value);
        continue;
      }
    } else {
      if (tokens[cursor]?.value === "type") cursor += 1;
      if (tokens[cursor]?.value !== "{" && tokens[cursor]?.value !== "*") continue;
    }

    for (; cursor < tokens.length && tokens[cursor].value !== ";"; cursor += 1) {
      if (tokens[cursor].kind === "word" && tokens[cursor].value === "from" && tokens[cursor + 1]?.kind === "string") {
        specifiers.push(tokens[cursor + 1].value);
        break;
      }
    }
  }
  return specifiers;
}

function packageName(specifier: string): string {
  const parts = specifier.split("/");
  return specifier.startsWith("@") ? parts.slice(0, 2).join("/") : parts[0];
}

// The only imports allowed between stations: the Conn gives the helm its
// orders and asks the radio for merge requests (ADR 0020).
const ALLOWED_STATION_IMPORTS: Readonly<Record<string, readonly string[]>> = { conn: ["helm", "radio"] };

function importViolations(
  files: SourceFile[],
  sourceRoot: string,
  dependencies: ReadonlySet<string>,
  allowed: Readonly<Record<string, readonly string[]>> = ALLOWED_STATION_IMPORTS,
): string[] {
  const violations: string[] = [];
  for (const file of files) {
    const sourcePath = relative(sourceRoot, file.path).split(sep);
    const sourceStation = sourcePath[0] === "stations" ? sourcePath[1] : undefined;
    const isShared = sourcePath[0] === "shared";
    if (!sourceStation && !isShared) continue;

    for (const specifier of importSpecifiers(file.text)) {
      if (sourceStation) {
        if (specifier.startsWith("node:")) continue;
        if (!specifier.startsWith(".")) {
          if (dependencies.has(packageName(specifier))) continue;
          violations.push(`${file.path} imports non-Node module ${specifier}`);
          continue;
        }
        const target = relative(sourceRoot, resolve(dirname(file.path), specifier)).split(sep);
        if (target[0] === "shared" || (target[0] === "stations" && target[1] === sourceStation)) continue;
        if (target[0] === "stations" && allowed[sourceStation]?.includes(target[1])) continue;
        if (target[0] === "stations") {
          violations.push(`${file.path} imports station '${target[1]}' through ${specifier}`);
        } else {
          violations.push(`${file.path} imports code outside its station and shared folders through ${specifier}`);
        }
      } else if (specifier.startsWith(".")) {
        const target = relative(sourceRoot, resolve(dirname(file.path), specifier)).split(sep);
        if (target[0] === "stations") violations.push(`${file.path} imports station code through ${specifier}`);
      }
    }
  }
  return violations;
}

async function readTypeScriptFiles(folder: string): Promise<SourceFile[]> {
  const files: SourceFile[] = [];
  for (const entry of await readdir(folder, { withFileTypes: true })) {
    const path = join(folder, entry.name);
    if (entry.isDirectory()) files.push(...(await readTypeScriptFiles(path)));
    else if (entry.isFile() && path.endsWith(".ts")) files.push({ path, text: await readFile(path, "utf8") });
  }
  return files;
}

const repositoryRoot = resolve(fileURLToPath(new URL("../..", import.meta.url)));
const sourceRoot = join(repositoryRoot, "src");
const packageJson = JSON.parse(await readFile(join(repositoryRoot, "package.json"), "utf8")) as {
  dependencies?: Record<string, string>;
};
const declaredDependencies = new Set(Object.keys(packageJson.dependencies ?? {}));

const fixtures = (files: Array<{ path: string; text: string }>): SourceFile[] =>
  files.map((file) => ({ path: join(sourceRoot, file.path), text: file.text }));

test("stations do not import another station", () => {
  const violations = importViolations(
    fixtures([{ path: "stations/helm/helm.ts", text: 'import "../radio/watch.ts";' }]),
    sourceRoot,
    declaredDependencies,
  );
  assert.equal(violations.length, 1);
  assert.match(violations[0], /imports station 'radio'/);
});

test("shared code does not import a station", () => {
  const violations = importViolations(
    fixtures([{ path: "shared/modules.ts", text: 'import "../stations/helm/helm.ts";' }]),
    sourceRoot,
    declaredDependencies,
  );
  assert.equal(violations.length, 1);
  assert.match(violations[0], /imports station code/);
});

test("a station can import shared code and Node modules", () => {
  const violations = importViolations(
    fixtures([
      {
        path: "stations/helm/helm.ts",
        text: 'import "../../shared/json.ts"; import "node:fs"; import("node:path");',
      },
    ]),
    sourceRoot,
    declaredDependencies,
  );
  assert.deepEqual(violations, []);
});

test("a station can import a declared dependency and its subpath", () => {
  const violations = importViolations(
    fixtures([
      {
        path: "stations/viewer/view.ts",
        text: 'import "marked"; import "marked/lib/marked.esm.js";',
      },
    ]),
    sourceRoot,
    declaredDependencies,
  );
  assert.deepEqual(violations, []);
});

test("stations cannot import scripts or undeclared external packages", () => {
  const violations = importViolations(
    fixtures([
      {
        path: "stations/helm/helm.ts",
        text: 'import "../../../scripts/bridge.ts"; import("typescript");',
      },
    ]),
    sourceRoot,
    declaredDependencies,
  );
  assert.equal(violations.length, 2);
  assert.match(violations[0], /outside its station and shared folders/);
  assert.match(violations[1], /non-Node module typescript/);
});

for (const target of ["helm", "radio"]) {
  test(`the Conn may import the ${target}`, () => {
    const violations = importViolations(
      fixtures([{ path: "stations/conn/watch.ts", text: `import "../${target}/worktree.ts";` }]),
      sourceRoot,
      declaredDependencies,
    );
    assert.deepEqual(violations, []);
  });
}

for (const [source, target] of [
  ["helm", "conn"],
  ["radio", "conn"],
  ["radio", "helm"],
  ["conn", "viewer"],
]) {
  test(`the ${source} may not import the ${target}`, () => {
    const files = fixtures([{ path: `stations/${source}/file.ts`, text: `import "../${target}/file.ts";` }]);
    const violations = importViolations(files, sourceRoot, declaredDependencies);
    assert.equal(violations.length, 1);
    assert.match(violations[0], new RegExp(`imports station '${target}'`));
    // Only the allow-list keeps the import out: widened, it allows it.
    const widened = { ...ALLOWED_STATION_IMPORTS, [source]: [...(ALLOWED_STATION_IMPORTS[source] ?? []), target] };
    assert.deepEqual(importViolations(files, sourceRoot, declaredDependencies, widened), []);
  });
}

test("source files follow the station import rules", async () => {
  const files = await readTypeScriptFiles(sourceRoot);
  assert.deepEqual(importViolations(files, sourceRoot, declaredDependencies), []);
});

// Only these source files may start processes directly; every other file
// reaches them through an injected port (testing-boundaries skill).
const BOUNDARY_FILES: readonly string[] = ["src/shared/processes.ts"];
const BOUNDARY_SKILL = ".agents/skills/engineering/testing-boundaries/SKILL.md";

function boundaryViolations(files: SourceFile[], boundaryFiles: readonly string[] = BOUNDARY_FILES): string[] {
  const violations: string[] = [];
  for (const file of files) {
    const path = relative(repositoryRoot, file.path).split(sep).join("/");
    if (!path.startsWith("src/") || boundaryFiles.includes(path)) continue;
    if (
      importSpecifiers(file.text).some(
        (specifier) => specifier === "node:child_process" || specifier === "child_process",
      )
    ) {
      violations.push(
        `${path} imports node:child_process but is not a boundary file; inject a port instead, as ${BOUNDARY_SKILL} says`,
      );
    }
  }
  return violations;
}

const repositoryFixtures = (files: Array<{ path: string; text: string }>): SourceFile[] =>
  files.map((file) => ({ path: join(repositoryRoot, file.path), text: file.text }));

test("a source file outside the boundary files may not import node:child_process", () => {
  const violations = boundaryViolations(
    repositoryFixtures([
      { path: "src/stations/viewer/view.ts", text: 'import { spawn } from "node:child_process";' },
      { path: "src/shared/json.ts", text: 'const { execFile } = await import("child_process");' },
    ]),
  );
  assert.equal(violations.length, 2);
  assert.match(violations[0], /src\/stations\/viewer\/view\.ts imports node:child_process/);
  assert.match(violations[0], /\.agents\/skills\/engineering\/testing-boundaries\/SKILL\.md/);
  assert.match(violations[1], /src\/shared\/json\.ts/);
});

test("boundary files, tests, scripts, and bin may import node:child_process", () => {
  const text = 'import { spawn } from "node:child_process";';
  assert.deepEqual(
    boundaryViolations(
      repositoryFixtures([
        { path: "src/shared/processes.ts", text },
        { path: "tests/stations/viewer/view.test.ts", text },
        { path: "scripts/bridge.ts", text },
        { path: "bin/bridge.js", text },
      ]),
    ),
    [],
  );
});

test("source files reach processes only through boundary files", async () => {
  const files = await readTypeScriptFiles(sourceRoot);
  const violations = boundaryViolations(files);
  assert.deepEqual(violations, [], violations.join("\n"));
});
