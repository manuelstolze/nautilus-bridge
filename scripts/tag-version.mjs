#!/usr/bin/env node
// Tags HEAD with v<version> from package.json and pushes the tag to origin,
// unless origin already has that tag on any commit (ADR 0017).
// Run it from the repository root. It uses only Node and Git.
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";

function git(args) {
  const result = spawnSync("git", args, { encoding: "utf8" });
  if (result.error || result.status !== 0) {
    const reason = result.error ? result.error.message : result.stderr.trim();
    console.error(`git ${args.join(" ")} failed: ${reason}`);
    process.exit(1);
  }
  return result.stdout;
}

const { version } = JSON.parse(readFileSync("package.json", "utf8"));
if (typeof version !== "string" || version === "") {
  console.error("package.json has no version");
  process.exit(1);
}

const tag = `v${version}`;
if (git(["ls-remote", "--tags", "origin", `refs/tags/${tag}`]).trim() !== "") {
  console.log(`${tag} already exists on origin; nothing to do`);
} else {
  git(["tag", tag]);
  git(["push", "origin", `refs/tags/${tag}`]);
  console.log(`created and pushed ${tag}`);
}
