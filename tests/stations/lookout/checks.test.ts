import assert from "node:assert/strict";
import test from "node:test";
import { checkReadiness, type RepositoryContents } from "../../../src/stations/lookout/checks.ts";

function read(files: Record<string, string>, adrFiles: string[] = []) {
  const contents: RepositoryContents = { files: new Map(Object.entries(files)), adrFiles };
  return checkReadiness({ kind: "read", contents });
}

function check(index: number, passed: boolean, result = read({})): void {
  assert.equal(result.checks[index]?.passed, passed);
}

test("checks each readiness condition from repository contents", () => {
  const complete = read({
    "README.md": "Project README",
    "CONTRIBUTING.md": "How to contribute",
    "AGENTS.md": "## Agent skills\nUse the skills.",
    "GLOSSARY.md": "Terms",
    "CONSTITUTION.md": "Rules",
  }, ["docs/adr/0001-choice.md"]);
  assert.deepEqual(complete.checks.map((item) => item.passed), [true, true, true, true, true, true, true]);

  check(0, false, read({
    "CONTRIBUTING.md": "How to contribute",
    "AGENTS.md": "## Agent skills",
  }));
  check(1, false, read({
    "README.md": "Project README",
    "CONTRIBUTING.md": "   ",
    "AGENTS.md": "## Agent skills",
  }));

  const agentsAlternative = read({
    "README.md": "Project README",
    "CONTRIBUTING.md": "How to contribute",
    "AGENTS.md": "## Agent skills",
  });
  check(2, true, agentsAlternative);
  const claudeAlternative = read({
    "README.md": "Project README",
    "CONTRIBUTING.md": "How to contribute",
    "CLAUDE.md": "## Agent skills  ",
  });
  check(2, true, claudeAlternative);
  check(3, true, claudeAlternative);

  const importedSkills = read({
    "README.md": "Project README",
    "CONTRIBUTING.md": "How to contribute",
    "CLAUDE.md": "@AGENTS.md",
    "AGENTS.md": "## Agent skills\nSkill list.",
  });
  check(3, true, importedSkills);
  check(3, false, read({
    "README.md": "Project README",
    "CONTRIBUTING.md": "How to contribute",
    "AGENTS.md": "# Agent skills",
  }));

  check(4, true, read({ "GLOSSARY-MAP.md": "Contexts" }));
  check(4, false, read({ "GLOSSARY.md": "" }));
  check(5, false, read({}, []));
  check(5, true, read({}, ["docs/adr/0001.md"]));
  check(6, false, read({ "CONSTITUTION.md": "" }));
});

test("required checks determine status and recommended checks only affect the count", () => {
  const ready = read({
    "README.md": "Project README",
    "CONTRIBUTING.md": "How to contribute",
    "AGENTS.md": "## Agent skills",
  });
  assert.equal(ready.status, "ready");
  assert.equal(ready.passed, 4);
  assert.equal(ready.total, 7);

  const partlyReady = read({
    "README.md": "Project README",
    "CONTRIBUTING.md": "How to contribute",
    "GLOSSARY.md": "Terms",
    "CONSTITUTION.md": "Rules",
  }, ["docs/adr/0001-choice.md"]);
  assert.equal(partlyReady.status, "partly ready");
  assert.equal(partlyReady.passed, 5);
  assert.equal(partlyReady.total, 7);

  const notReady = read({
    "GLOSSARY.md": "Terms",
    "CONSTITUTION.md": "Rules",
  }, ["docs/adr/0001-choice.md"]);
  assert.equal(notReady.status, "not ready");
});
