---
name: security-and-hardening
description: Hardens code that runs external commands, calls the network, writes output from URLs or remotes, looks up keys in plain objects, decides from uncertain answers, publishes from CI, or runs git in tests. Use when adding or changing a child process or network call, a GitHub Actions or GitLab CI workflow that tags, releases, or deploys, an error or log message that includes a URL or remote, a lookup by user-provided name, or tests that run git or other tools that read user settings.
---

# Security and hardening

A repository's constitution, ADRs, and documented conventions win over this skill. If the repository says otherwise, for example that a supervisor enforces time limits, follow the repository.

## Every external call has a time limit

A child process, network request, or lock wait that can hang gets a time limit. A timed-out call counts as a failed call and is reported with its own message, such as `gh auth status did not answer within 10 s`.

```ts
const result = spawnSync("gh", ["auth", "status"], { encoding: "utf8", timeout: 10_000 });
if (result.error?.code === "ETIMEDOUT") return fail("gh auth status did not answer within 10 s");
```

Choose the limit from how long the call normally takes, and write that reason in a comment next to the constant.

## Uncertain answers fail closed

When code decides whether to remove, skip, or overwrite something, an answer it cannot read, such as empty output, text that is not a number, or an error it does not recognize, stops the operation. It does not count as "nothing to do" or as "safe".

- Parse the answer strictly: `rev-list --count` output that is not a whole number is a failure, not `0`.
- Match an expected failure exactly: the code **and** the subject, such as `entry-not-found` for this entry. A loose match lets unrelated failures through quietly.

## No credentials in output

A URL or git remote can hold a user name, password, or token (`https://user:token@host/…`). Before a URL appears in a message, log, file, or document, remove its user information. Errors from tools such as `git fetch` may quote the URL themselves: redact them too.

```ts
function redact(url: string): string {
  try {
    const parsed = new URL(url);
    parsed.username = "";
    parsed.password = "";
    return parsed.toString();
  } catch {
    return url.replace(/\/\/[^/@\s]+@/g, "//");
  }
}
```

## Lookups by name use own keys only

A name that comes from input, a file, or a user is never checked with `in` or looked up on a plain object: `"toString" in table` is true, and `__proto__` can replace the prototype. Use a `Map`, `Object.hasOwn(table, name)`, or an object made with `Object.create(null)`. Do not copy parsed data into a plain object with spread or assignment when keys come from input.

## CI publishing keeps every run

A workflow that tags, releases, or publishes for each push must not drop runs:

- Do not put such a job in a `concurrency` group. GitHub Actions keeps only the newest pending run of a group and cancels the others, even with `cancel-in-progress: false`, so a version can stay untagged.
- Let runs race instead, and make each one succeed when the result already exists: a tag that another run already pushed for the same commit is success, not failure.

## Tests do not inherit the user's settings

Tests that run git, or other tools that read user configuration, set their environment so the user's settings cannot change the result:

```ts
const env = {
  ...process.env,
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_DIR: undefined,
  GIT_WORK_TREE: undefined,
  GIT_AUTHOR_NAME: "Test",
  GIT_AUTHOR_EMAIL: "test@example.com",
  GIT_COMMITTER_NAME: "Test",
  GIT_COMMITTER_EMAIL: "test@example.com",
};
```

Settings such as `tag.gpgSign`, `commit.gpgSign`, or an inherited `GIT_DIR` otherwise make tests pass on one machine and fail on another, or act on the wrong repository.

## Before you finish

- [ ] Every new `spawn`, `spawnSync`, `exec`, `fetch`, or lock wait has a time limit, and a timeout is reported as a failure.
- [ ] Every new message or log that can contain a URL or remote redacts user information.
- [ ] No new `in` check or plain-object lookup by a name from input.
- [ ] No new `concurrency` group on a job that tags, releases, or publishes.
- [ ] New tests that run git set the environment above.
