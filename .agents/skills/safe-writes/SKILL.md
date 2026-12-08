---
name: safe-writes
description: Keeps a command that changes files, Git state, or other stored data safe when a later step fails, so nothing half-done stays staged, and running the command again finishes the job instead of reporting it as already done. Use when writing or changing a command that writes files and then commits, pushes, validates, or runs another step that can fail, or a command that reports "unchanged" or "already done".
---

# Safe writes

A repository's constitution, ADRs, and documented conventions win over this skill. If the repository says otherwise, for example that files are written in place with no undo, follow the repository.

## A failed step leaves nothing behind

When a command has changed files and a later step fails, such as a commit, push, or check, the command undoes its own changes before it reports the failure:

- Unstage what it staged. Otherwise the user's next commit takes the file along.
- Put back every file it changed, with its earlier bytes, and remove every file it added.
- If the undo itself fails, report that, never "nothing changed".

```ts
writeNote(dir, { ...note, status: "approved" });
const staged = git(dir, ["add", "--", path]);
const committed = staged.ok ? git(dir, ["commit", "-m", `approve ${id}`]) : staged;
if (committed.ok) return { ok: true };
git(dir, ["reset", "-q", "--", path]); // unstage
writeNote(dir, note); // the draft again, so a rerun sees the work as not done
return { ok: false, error: committed.error };
```

When the result can be checked before it is written, for example by checking a copy, do that instead: then there is nothing to undo.

## "Already done" looks at the finished result

A check that skips work because it is already done looks at what the command finishes with, such as the committed version, not at a file the command writes on the way there. Otherwise a run that wrote the file and then failed makes every later run report "unchanged", and the work is never finished.

## Before you finish

- [ ] For each step that can fail after a write, the files it wrote and staged are undone, or the next run finishes the job.
- [ ] Every "unchanged" or "already done" answer is true after a failed earlier run.
- [ ] A failed undo is reported.
