import assert from "node:assert/strict";
import test from "node:test";
import { documentLink, webBase } from "../../src/shared/remote.ts";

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
  assert.equal(documentLink("https://user@github.com/a/b.git", COMMIT, "x/plan.md"), `https://github.com/a/b/blob/${COMMIT}/x/plan.md`);
});

test("webBase and documentLink give nothing for a remote of unknown form", () => {
  for (const remote of ["", "not a remote", "/srv/git/demo.git", "file:///srv/git/demo.git", "http://github.com/a/b.git"]) {
    assert.equal(webBase(remote), undefined, remote);
    assert.equal(documentLink(remote, COMMIT, SPEC), undefined, remote);
  }
});
