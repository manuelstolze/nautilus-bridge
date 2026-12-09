#!/usr/bin/env node
// Tags HEAD with v<version> from package.json and pushes the tag to origin,
// unless origin already has that tag on any commit (ADR 0017).
// Run it from the repository root. It uses only Node and Git.
import { spawnSync } from "node:child_process";
import { appendFileSync, readFileSync } from "node:fs";

// Remote Git operations normally finish well within this limit.
const GIT_TIMEOUT_MS = 30_000;

function git(args) {
  const result = spawnSync("git", args, { encoding: "utf8", timeout: GIT_TIMEOUT_MS });
  if (result.error || result.status !== 0) {
    const reason = redactCredentials(result.error ? result.error.message : result.stderr.trim());
    console.error(`git ${args.join(" ")} failed: ${reason}`);
    process.exit(1);
  }
  return result.stdout;
}

function redactCredentials(message) {
  return message.replace(/(https?:\/\/)[^/@\s]+@/g, "$1");
}

const { version } = JSON.parse(readFileSync("package.json", "utf8"));
if (typeof version !== "string" || version === "") {
  console.error("package.json has no version");
  process.exit(1);
}

const tag = `v${version}`;
let created = false;
if (git(["ls-remote", "--tags", "origin", `refs/tags/${tag}`]).trim() !== "") {
  console.log(`${tag} already exists on origin; nothing to do`);
} else {
  const localTag = spawnSync("git", ["rev-parse", "--verify", "--quiet", `${tag}^{commit}`], {
    encoding: "utf8",
    timeout: GIT_TIMEOUT_MS,
  });
  if (localTag.status === 0) {
    if (localTag.stdout.trim() !== git(["rev-parse", "HEAD"]).trim()) git(["tag", tag]);
  } else if (localTag.status === 1) {
    git(["tag", tag]);
  } else {
    const reason = redactCredentials(localTag.error ? localTag.error.message : localTag.stderr.trim());
    console.error(`git rev-parse --verify --quiet ${tag}^{commit} failed: ${reason}`);
    process.exit(1);
  }

  const pushed = spawnSync("git", ["push", "origin", `refs/tags/${tag}`], {
    encoding: "utf8",
    timeout: GIT_TIMEOUT_MS,
  });
  if (!pushed.error && pushed.status === 0) {
    created = true;
    console.log(`created and pushed ${tag}`);
  } else {
    const remoteTag = spawnSync("git", ["ls-remote", "--tags", "origin", `refs/tags/${tag}`], {
      encoding: "utf8",
      timeout: GIT_TIMEOUT_MS,
    });
    if (!remoteTag.error && remoteTag.status === 0 && remoteTag.stdout.trim() !== "") {
      console.log(`${tag} already exists on origin; nothing to do`);
    } else {
      const reason = redactCredentials(pushed.error ? pushed.error.message : pushed.stderr.trim());
      console.error(`git push origin refs/tags/${tag} failed: ${reason}`);
      process.exit(1);
    }
  }
}

if (process.env.GITHUB_OUTPUT !== undefined) {
  appendFileSync(process.env.GITHUB_OUTPUT, `created=${created}\ntag=${tag}\n`);
}
