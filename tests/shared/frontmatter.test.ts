import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { readFrontmatter } from "../../src/shared/frontmatter.ts";

function withFolder(run: (folder: string) => void): void {
  const folder = mkdtempSync(join(tmpdir(), "bridge-frontmatter-"));
  try {
    run(folder);
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}

test("readFrontmatter reads the fields between the first two --- lines", () => {
  withFolder((folder) => {
    const path = join(folder, "spec.md");
    writeFileSync(path, "---\nstatus: approved # set by the owner\nbranch: 'chore/x'\n---\n# Title\n");
    assert.deepEqual(readFrontmatter(path), { status: "approved", branch: "chore/x" });
  });
});

test("readFrontmatter gives undefined for a missing document", () => {
  withFolder((folder) => {
    assert.equal(readFrontmatter(join(folder, "missing.md")), undefined);
  });
});

test("readFrontmatter throws a read failure other than a missing document", () => {
  withFolder((folder) => {
    const path = join(folder, "spec.md");
    mkdirSync(path);
    assert.throws(() => readFrontmatter(path), { code: "EISDIR" });
  });
});
