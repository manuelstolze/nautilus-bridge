# Prompt

{{opening}}
Use branch `{{branch}}` with base `{{base}}`.

This delegation approves implementing the change, editing files in the worktree, running the listed checks, and committing locally. Do not ask for routine confirmation.

{{document_reading}}

Read the specification and plan once in full, and the task list. Then, before each task, read only the requirements, acceptance criteria, plan sections, decisions, and files that its `Covers:`, `Plan:`, and `Files:` lines name. A task without these lines is implemented as before.

Implement {{remaining}} in order.
{{resume_review}}
Before running checks, install the worktree's dependencies as the target repository's
instructions describe, for example `npm ci` or `mvn install`. If the instructions
name no method, say so in your report.
Run the checks named in the plan and tasks.
Commit in small steps.
{{commits}}
Do not merge. Change files only inside this worktree.
{{constitution}}
You may make a plan deviation without asking when the specification's requirements and scope stay the same, you add no dependency, and you change no rule or configuration that others rely on, such as compiler, lint, or CI settings. Stop and ask the change owner when the specification does not fit the repository, when a needed plan deviation breaks one of these limits, or when a precondition about the base or other changes fails, for example a change this one depends on is not merged or a check fails on the base before any change. Other "stop and ask" lines in the task list follow the plan deviation rule. Never change these documents.

At the end, report the changed files, the checks that passed, failed, or were skipped, and a "Deviations from the plan" section that names each plan deviation, why you made it, and its commit, or says "None". {{review}}

{{merge_request}}

# Opening: delegate

Implement the approved change in the worktree at `{{worktree_path}}`.

# Opening: resume

Continue `tasks.md`, and check `git log` for the tasks already started. The `Task:` trailers name them when the commits have them; check that the last task named is finished before you move on.
Continue the approved change in the worktree at `{{worktree_path}}`.

# Resume: review

The change has a review report of commit `{{review_commit}}` with the verdict `{{review_verdict}}`. Read its axis files: {{review_files}}. Fix the findings you agree with, in the task each one belongs to. In your report, add a "Review findings not addressed" section that lists each finding you leave, with your reason, or says "None".

# Constitution

The target repository has a `CONSTITUTION.md`. Follow it. When the change conflicts with it, adapt the change within the plan deviation limits below and report the adaptation as a plan deviation. When the change cannot fit within those limits, stop and wait for the change owner: push nothing and open no merge request.

# Review

Then include this warning:

> ⚠️ **Code review is not automated yet.** Check the result against the approved specification {{spec_reference}}{{finish}}

# Review: label

Then include this warning:

> ⚠️ **The code review is advisory.** While the merge request has the `nautilus-review` label, the watcher runs an advisory review of each new head commit and writes a review report. Check the review report and the result against the approved specification {{spec_reference}}{{finish}}

# Commits

For a recorded change, follow the target repository's commit rules when it has them. Otherwise, use the header `<emoji> <type>({{scope}}): <subject>`, then an empty line, then a body of one to three lines that says what changed, and why when the header does not make it clear; keep each body line to 72 characters or fewer. Follow the body with an empty line, then the `Task:` trailers. Plan deviations follow the same layout.
End every commit message with one `Task: <task-id>` trailer for each task the commit touches, for example `Task: T03`, including when the target repository has its own commit rules. A commit that touches several tasks has one trailer for each task.
Every commit must name at least one task. A plan deviation names the task it belongs to.
{{change_trailer}}

# Commits: unrecorded

For an unrecorded change, follow the target repository's commit rules.

# Merge request

Before you write the report, open the merge request. Push and open it only when every check passes. Otherwise stop and ask the change owner, and push nothing.
Push the branch with `git push -u origin {{branch}}`. With `glab` for every host other than `github.com`, read your username from the `username` field that `glab api user` prints. If a merge request for `{{branch}}` already exists, for example on a resume, push, then add the account that `gh` or `glab` is logged in as, the change owner, as assignee without removing others: `gh pr edit {{branch}} --add-assignee @me` on `github.com`, and `glab mr update {{branch}} --assignee +<username>` on every other host; when the username lookup failed, skip `glab mr update`. Leave the body of an existing merge request unchanged. Otherwise open a draft merge request from `{{branch}}` into `{{base}}` with the label `nautilus`, assigned to that account. When the host of the `origin` remote is `github.com`, first make sure the label exists with `gh label create nautilus --description "Opened by a Nautilus agent" --force`, then run `gh pr create --draft --base {{base}} --head {{branch}} --label nautilus --assignee @me`. With `glab` for every other host, first run `glab label list`, create the label with `glab label create --name nautilus` when the list does not show it, then run `glab mr create --draft --target-branch {{base}} --source-branch {{branch}} --label nautilus --assignee <username>`; when the username lookup failed, leave out `--assignee`. Title it "{{title}}". For the body, use the target repository's merge request template, `.github/pull_request_template.md` or `.gitlab/merge_request_templates/Default.md`, when it has one, and otherwise your report. {{document_links}}
If the push, the label creation, or the merge request creation fails, for example because `gh` or `glab` is missing or not logged in, stop and report the error. Do not retry. When `gh pr create` fails, first check with `gh pr view {{branch}}` whether the merge request exists; if it does, treat the failure as a failed assignment. If the username lookup or the assignment fails, keep the merge request, note the failure in your report, and finish normally. Add the merge request link to your report.
{{review_label}}

# Merge request: document links

End the body of a new merge request with a section that links the approved documents, also after a template. Copy its heading, change ID, and links exactly as given here, without building or changing them, and put each item on its own line: the heading `## Nautilus`, then `Change: {{change_id}}`, then `- [Specification]({{spec_link}})`, `- [Plan]({{plan_link}})`, and `- [Task list]({{tasks_link}})`.

# Merge request: review label

Also give the merge request the label `nautilus-review`, so the watcher reviews it. Create the label in the same way as `nautilus`: on `github.com` with `gh label create nautilus-review --description "Reviewed by the Nautilus watcher" --force`, and with `glab` for every other host with `glab label create --name nautilus-review` when `glab label list` does not show it. On a new merge request, add `--label nautilus-review` to `gh pr create` or `glab mr create`. When the merge request already exists, add the label with `gh pr edit {{branch}} --add-label nautilus-review` on `github.com`, and `glab mr update {{branch}} --label nautilus-review` on every other host. Unlike the `nautilus` label, a failure to create or add `nautilus-review` does not stop you: note it in your report and finish normally.

# Merge request: no remote

The target repository has no `origin` remote. Skip the push and the merge request, and say so in your report.
{{review_label}}

# Merge request: review without remote

No automatic review can run for this change, because the watcher reviews only a recorded change's merge request. Say in your report that the change owner can start a review with `{{review_command}}`.
