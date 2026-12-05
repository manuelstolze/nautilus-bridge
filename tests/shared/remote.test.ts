import assert from "node:assert/strict";
import test from "node:test";
import { documentLink, hostTool, webBase } from "../../src/shared/remote.ts";
import { recordableRemote } from "../../src/stations/helm/repository.ts";

const COMMIT = "640b2197ab6cbedc57b6a3a92a237e491fca7a31";
const SPEC = "nautilus-bridge/NBR-0047-link-documents-in-merge-requests/spec.md";

test("documentLink pins a GitLab ssh:// remote with a port to the commit under /-/blob/", () => {
  assert.equal(
    documentLink("ssh://git@gitlab.example.com:2222/group/nautilus-logbook-volume.git", COMMIT, SPEC),
    `https://gitlab.example.com/group/nautilus-logbook-volume/-/blob/${COMMIT}/${SPEC}`,
  );
});

test("documentLink pins a GitHub user@host:path remote to the commit under /blob/", () => {
  assert.equal(documentLink("git@github.com:a/b.git", COMMIT, SPEC), `https://github.com/a/b/blob/${COMMIT}/${SPEC}`);
});

test("webBase drops the user, the port, and .git from every known form", () => {
  assert.equal(webBase("https://user@github.com/a/b.git"), "https://github.com/a/b");
  assert.equal(webBase("https://github.com/a/b"), "https://github.com/a/b");
  assert.equal(webBase("https://gitlab.example:8443/group/sub/b.git"), "https://gitlab.example/group/sub/b");
  assert.equal(webBase("ssh://git@GitHub.com:22/a/b.git"), "https://github.com/a/b");
  assert.equal(webBase("git@gitlab.example:group/b.git"), "https://gitlab.example/group/b");
  assert.equal(webBase("https://github.com/a/b.git/"), "https://github.com/a/b");
  assert.equal(webBase("git@gitlab.example:group/b/"), "https://gitlab.example/group/b");
  assert.equal(
    documentLink("https://user@github.com/a/b.git", COMMIT, "x/plan.md"),
    `https://github.com/a/b/blob/${COMMIT}/x/plan.md`,
  );
});

test("webBase and documentLink give nothing for a remote of unknown form", () => {
  for (const remote of [
    "",
    "not a remote",
    "/srv/git/demo.git",
    "file:///srv/git/demo.git",
    "http://github.com/a/b.git",
  ]) {
    assert.equal(webBase(remote), undefined, remote);
    assert.equal(documentLink(remote, COMMIT, SPEC), undefined, remote);
  }
});

// The delegation prompt picks its merge request commands with hostTool, and
// falls back to both tools when it returns nothing (NBR-0096).
test("hostTool names gh or glab for every remote form the queue records, and nothing for an unknown form", () => {
  const recorded: Array<[string, "gh" | "glab"]> = [
    ["https://github.com/a/b.git", "gh"],
    ["https://github.com/a/b", "gh"],
    ["ssh://git@github.com/a/b.git", "gh"],
    ["ssh://github.com:22/a/b.git", "gh"],
    ["git@github.com:a/b.git", "gh"],
    ["https://gitlab.example/group/sub/b.git", "glab"],
    ["https://gitlab.example:8443/group/b.git", "glab"],
    ["ssh://git@gitlab.example:2222/group/b.git", "glab"],
    ["git@gitlab.example:group/b.git", "glab"],
  ];
  for (const [remote, tool] of recorded) {
    assert.ok(recordableRemote(remote), remote);
    assert.equal(hostTool(remote), tool, remote);
  }
  for (const remote of ["/srv/git/demo.git", "file:///srv/git/demo.git", "alias:demo", "https://github.com"]) {
    assert.equal(hostTool(remote), undefined, remote);
  }
});
