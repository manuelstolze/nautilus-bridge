# Prompt

{{opening}}
Without asking, edit files only in this worktree, run checks, and commit locally; never merge.

{{document_reading}}

Implement {{remaining}} in order. Before each, read the files its `Files:` line names first, and read another file only after a search shows the task needs it; never read the documents again. Never change the documents. Changing another file within the specification's scope, such as a test, a caller, or an entry point, is not a plan deviation.
{{resume_review}}
Install dependencies as the repository describes (or report that it names none), run the checks the plan and tasks name, and commit in small steps.
{{commits}}
{{constitution}}
Deviate from the plan without asking only if requirements and scope stay, you add no dependency, and change no shared rule or configuration (compiler, lint, CI). Otherwise, or if the specification does not fit the repository or a precondition fails (an unmerged prerequisite, a check failing on the base), stop and ask the change owner. Task-list "stop and ask" lines follow this rule.

Before pushing, pair each acceptance criterion with evidence: a check, test, or commit, or `needs change owner` for a manual check you cannot run. Missing evidence fails like a check: push nothing, open no merge request, ask the change owner.

Report changed files, marking each that no task's `Files:` line names with one reason, checks passed, failed, or skipped, this acceptance trace, and "Deviations from the plan" with reasons and commits, or "None". {{review}}

{{merge_request}}

# Opening: delegate

Implement the approved change in the worktree at `{{worktree_path}}`, on branch `{{branch}}` from base `{{base}}`.

# Opening: resume

Continue the approved change in the worktree at `{{worktree_path}}`, on branch `{{branch}}` from base `{{base}}`. Find the tasks already started from the `Task:` trailers in `git log`, and finish the last one before moving on.

# Resume: review

Read the review report of commit `{{review_commit}}`, verdict `{{review_verdict}}`: {{review_files}}. Fix the findings you agree with, in the task each belongs to, and add a "Review findings not addressed" report section listing each finding you leave with your reason, or "None".

# Constitution

The repository has a `CONSTITUTION.md`; follow it, adapting the change within the plan deviation limits below and reporting that as a deviation. If it cannot, stop and wait for the change owner: push nothing, open no merge request.

# Review

Add this warning:

> ⚠️ **Code review runs only on request.** Start an advisory review with `{{review_command}}`, then check the review report and the result against the approved specification {{spec_reference}}{{finish}}

# Review: label

Add this warning:

> ⚠️ **The code review is advisory.** While the merge request has the `nautilus-review` label, the watcher runs an advisory review of each new head commit and writes a review report. Check the review report and the result against the approved specification {{spec_reference}}{{finish}}

# Commits

Follow the repository's commit rules if it has them. Otherwise write `<emoji> <type>({{scope}}): <subject>`, an empty line, a body of one to three lines of at most 72 characters saying what changed, and why if the header does not, an empty line, and the trailers. Always end a commit with one `Task: <task-id>` trailer per task it touches, for example `Task: T03`; every commit names at least one task, and a plan deviation its own.
{{change_trailer}}

# Commits: unrecorded

Follow the repository's commit rules.

# Merge request

Before the report, and only when every check passes, push with `git push -u origin {{branch}}` and open the merge request; otherwise push nothing and ask the change owner.
{{host_steps}}
Title it "{{title}}". For the body, use the repository's template, `.github/pull_request_template.md` or `.gitlab/merge_request_templates/Default.md`, or else your report. {{document_links}}
If the push, a label creation, or the merge request creation fails, stop and report the error without retrying. If only the assignment fails, note it in your report and finish normally. Add the merge request link to your report.
{{review_label}}

# Merge request: gh

If a merge request for `{{branch}}` exists, run `gh pr edit {{branch}} --add-assignee @me` and leave its body unchanged. Otherwise run `gh label create nautilus --description "Opened by a Nautilus agent" --force`, then `gh pr create --draft --base {{base}} --head {{branch}} --label nautilus --assignee @me`. If that fails but `gh pr view {{branch}}` finds the merge request, the assignment failed.

# Merge request: glab

Read your username from the `username` field of `glab api user`. If a merge request for `{{branch}}` exists, run `glab mr update {{branch}} --assignee +<username>` and leave its body unchanged. Otherwise run `glab label create --name nautilus` unless `glab label list` shows it, then `glab mr create --draft --target-branch {{base}} --source-branch {{branch}} --label nautilus --assignee <username>`. If the lookup fails, skip `glab mr update` and `--assignee`, and treat it as a failed assignment.

# Merge request: unknown host

When the `origin` host is `github.com`: {{gh}}

On any other host: {{glab}}

# Merge request: document links

End a new merge request's body, also after a template, with this section, copied exactly, each item on its own line: the heading `## Nautilus`, then `Change: {{change_id}}`, then `- [Specification]({{spec_link}})`, `- [Plan]({{plan_link}})`, and `- [Task list]({{tasks_link}})`.

# Merge request: review label

Also add the label `nautilus-review`, so the watcher reviews the merge request. {{host_steps}} Unlike `nautilus`, a failure with this label does not stop you: note it in your report.

# Merge request: review label: gh

Run `gh label create nautilus-review --description "Reviewed by the Nautilus watcher" --force`, then add `--label nautilus-review` to `gh pr create`, or run `gh pr edit {{branch}} --add-label nautilus-review` on an existing merge request.

# Merge request: review label: glab

Run `glab label create --name nautilus-review` unless `glab label list` shows it, then add `--label nautilus-review` to `glab mr create`, or run `glab mr update {{branch}} --label nautilus-review` on an existing merge request.

# Merge request: no remote

No `origin` remote: skip the push and merge request, and report that.
{{review_label}}

# Merge request: review without remote

The watcher reviews only a recorded change's merge request, so say in your report that the change owner can start a review with `{{review_command}}`.
