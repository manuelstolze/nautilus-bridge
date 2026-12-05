import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { renderDiagram } from "../../../src/stations/viewer/diagram.ts";

const [plan, plainDiagram, invalidDiagram] = await Promise.all([
  readFile(new URL("../../fixtures/viewer-plan.mmd", import.meta.url), "utf8"),
  readFile(new URL("../../fixtures/viewer-plain.mmd", import.meta.url), "utf8"),
  readFile(new URL("../../fixtures/viewer-invalid.mmd", import.meta.url), "utf8"),
]);

function plain(text: string): string {
  return text.replace(/\u001b\[[0-9;]*m/g, "");
}

test("a real Logbook plan flowchart renders as box art", () => {
  const result = renderDiagram(plan, false);
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.match(result.lines.join("\n"), /┌/);
  assert.match(result.lines.join("\n"), /view\.ts/);
  assert.match(result.lines.join("\n"), /marked/);
  assert.doesNotMatch(
    result.lines.join("\n"),
    /diagram could not be rendered/,
    "successful output has no fallback line",
  );
});

test("classDef nodes appear in the legend, with color only when enabled", () => {
  const uncolored = renderDiagram(plan, false);
  assert.equal(uncolored.ok, true);
  if (!uncolored.ok) return;
  assert.equal(
    uncolored.legend,
    "new: markdown.ts, marked, diagram.ts, beautiful-mermaid · changed: view.ts, panels.ts, import-rules.test.ts",
  );
  assert.doesNotMatch(uncolored.legend ?? "", /\u001b/);

  const colored = renderDiagram(plan, true);
  assert.equal(colored.ok, true);
  if (!colored.ok) return;
  assert.equal(plain(colored.legend ?? ""), uncolored.legend);
  assert.match(colored.legend ?? "", /\u001b\[32mnew\u001b\[0m/);
  assert.match(colored.legend ?? "", /\u001b\[33mchanged\u001b\[0m/);

  const withoutClasses = renderDiagram(plainDiagram, false);
  assert.equal(withoutClasses.ok, true);
  if (withoutClasses.ok) assert.equal(withoutClasses.legend, undefined);
});

test("unsupported and invalid diagrams return a one-line reason and source", () => {
  const invalid = renderDiagram(invalidDiagram, false);
  assert.equal(invalid.ok, false);
  if (!invalid.ok) {
    assert.equal(invalid.reason, "diagram could not be rendered: diagram renderer returned no output");
    assert.equal(invalid.source.join("\n"), invalidDiagram);
    assert.doesNotMatch(invalid.reason, /\n/);
  }

  const unsupported = renderDiagram("flowchart TD\n  A --> B", false);
  assert.equal(unsupported.ok, false);
  if (!unsupported.ok) assert.equal(unsupported.reason, "diagram could not be rendered: unsupported diagram type");
});

test("a renderer error returns its source without throwing", () => {
  const result = renderDiagram(plan, false, () => {
    throw new Error("renderer failed\ntry again");
  });
  assert.equal(result.ok, false);
  if (!result.ok) {
    assert.equal(result.reason, "diagram could not be rendered: renderer failed try again");
    assert.equal(result.source.join("\n"), plan);
  }
});

test("diagram rendering writes nothing to standard output or standard error", () => {
  let stdout = "";
  let stderr = "";
  const oldStdoutWrite = process.stdout.write;
  const oldStderrWrite = process.stderr.write;
  process.stdout.write = ((chunk: string | Uint8Array) => {
    stdout += typeof chunk === "string" ? chunk : Buffer.from(chunk).toString();
    return true;
  }) as typeof process.stdout.write;
  process.stderr.write = ((chunk: string | Uint8Array) => {
    stderr += typeof chunk === "string" ? chunk : Buffer.from(chunk).toString();
    return true;
  }) as typeof process.stderr.write;

  try {
    renderDiagram(plan, false);
    renderDiagram(invalidDiagram, false);
    renderDiagram(plan, false, () => {
      throw new Error("renderer failed");
    });
  } finally {
    process.stdout.write = oldStdoutWrite;
    process.stderr.write = oldStderrWrite;
  }
  assert.equal(stdout, "");
  assert.equal(stderr, "");
});
