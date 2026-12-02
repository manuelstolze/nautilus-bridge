# Nautilus Bridge

The Bridge is the Nautilus module that takes a change from the first idea to a delegated implementation. This glossary covers the Nautilus terms the Bridge uses, including terms owned by other modules, until those modules have their own glossaries.

## Language

**Change**:
One unit of work on one target repository. A change recorded in the Logbook is identified by its change ID.
_Avoid_: Work, ticket, feature

**Change ID**:
The repository key followed by a number that the Logbook counts per repository, for example `NBR-0001`. It is unique across the Logbook and never taken from a ticket.
_Avoid_: Change number, ticket number

**Change viewer**:
The Bridge's read-only terminal view that lists the changes in the Logbook, together with unrecorded changes, shows each change's specification, plan, and task list, and shows each Logbook volume's sync status. Unless the change owner opts out, it starts the watcher on its machine when none runs, stops that watcher when it closes, stops no watcher it did not start, and shows the watcher log. It can turn the delegation pause on and off, but writes nothing itself.
_Avoid_: Logbook viewer, dashboard, TUI

**Agent readiness**:
A status that shows whether a repository has the agreed files and guidance an agent needs to work there. The Lookout checks it.
_Avoid_: AI readiness, AI ready, repository health

**Lookout**:
The Nautilus module that checks and shows the agent readiness of repositories in Charts. The Bridge reads its suggestions for a readiness request.
_Avoid_: readiness tool

**Harness check**:
A check, before a claim or a review, that the harness on this machine can run a turn because it is installed, found on the Bridge's PATH, and logged in to a model.
_Avoid_: harness readiness, agent preflight

**Prerequisite**:
A recorded change that must be done before another recorded change may be delegated or resumed. It is recorded only on the change it blocks, and it may belong to another target repository. A prerequisite that is abandoned keeps blocking until the change owner removes it from the specification. Unrecorded changes neither have nor are prerequisites.
_Avoid_: Dependency, blocker, linked change

**Ticket**:
An issue in an external tracker that a change refers to. A change has at most one ticket, and many changes have none; when present, the ticket is the change's scope and uses its repository's ticket key when one applies.
_Avoid_: Issue, story

**Ticket key**:
The tracker key Charts resolves for tickets in a repository, using the repository's value before the system's value.
_Avoid_: Project key, repository key

**Scope**:
The value used in commit headers and suggested branch names for a recorded change. It is the ticket when set; otherwise `<ticket key>-0` when the repository has a ticket key, or the change ID. For an unrecorded change's branch, it is the ticket named by the change owner, else `<ticket key>-0`, else `<repository key>-0`. Commit headers of unrecorded changes do not use this scope.
_Avoid_: Ticket number, branch name

**Unrecorded change**:
A change that is not recorded in the Logbook. It is identified as `<repository-id>/<slug>`, and its documents last only until the computer restarts.
_Avoid_: Temporary change, draft change, local change

**Delegation**:
Giving an approved change to one implementation agent in its own worktree of the target repository. Resuming continues an earlier delegation.
_Avoid_: Handoff, dispatch

**Specify session**:
An agent session that the Bridge opens for the change owner to clarify and draft one change with `bridge-specify`.
_Avoid_: delegation, implementation agent

**Queued change**:
A recorded change with an approved task list that the change owner has flagged for the watcher. The change may name a target machine; without one, any watcher may delegate it. The change owner can remove the flag until the change is delegated. A queued change also records its harness model and review request.
_Avoid_: Auto change, scheduled change

**Target machine**:
The machine whose watcher alone may delegate a queued change. The change owner names it when they queue the change, and may leave it out so that any machine may.
_Avoid_: pinned machine, assigned machine

**Watcher**:
The part of the Bridge that delegates queued changes on its own once their prerequisites are done, follows their merge requests, starts and ends reviews of merge requests with the review label, marks merged changes done, and cleans up their worktrees. One runs on each of the change owner's machines. `bridge watch --stop` stops it on its machine, wherever it was started. It is the only watcher in Nautilus; record modules have none.
_Avoid_: Watchdog, daemon, scheduler

**Delegation pause**:
The change owner's choice that the watcher on one machine delegates no queued change until they lift it. The watcher keeps following merge requests, marking changes done, and cleaning up. Queued changes stay queued, and the pause lasts across watcher restarts.
_Avoid_: Auto-delegation off, watcher pause, paused queue

**Watcher log**:
The record of one machine's watcher events, one line per event, each about the watcher itself or about one change. It covers one day per part and keeps only the recent days.
_Avoid_: Watch log, radio log

**Viewer notice**:
A short message from the viewer about one of its own actions, such as a failed command, that lasts only for the viewer session and is not part of the watcher log.

**Conn**:
The Bridge station that keeps the watch: it runs the watcher, decides which merged changes are done and which worktrees to remove, and gives the helm its orders.
_Avoid_: Watch station, orchestrator

**Claim**:
The record that one machine has taken a change for delegation. A change has at most one claim, which counts only once every other machine can see it. Claims never expire; only the change owner releases one.
_Avoid_: Lock, lease, reservation

**Module command**:
The command a Nautilus module offers on the change owner's machine, named after the module. It is the only way another module or an agent reaches the module's data.
_Avoid_: npm script, module script

**Target repository**:
The repository a change modifies, identified by its repository ID.
_Avoid_: Project, repo

**Repository ID**:
The short name that identifies a target repository, taken from Charts or, when Charts has none, chosen by the change owner.

**Repository key**:
The short uppercase code that starts the change ID of a recorded change, for example `NBR` for the Bridge; an unrecorded change has none. It is listed in Charts or chosen by the change owner, and never changes after a recorded change uses it.
_Avoid_: Prefix, project key

**Stage**:
One of the Bridge's three stages for a change: specify and plan, tasks, and delegate. Each ends with an approval or, for delegation, a running implementation agent.
_Avoid_: Step, phase

**Base**:
The branch a change's branch starts from and its merge request targets. A new delegation starts from the base as the target repository's remote last showed it.
_Avoid_: Base ref, parent branch, target branch

**Default branch**:
The branch a repository's Charts entry names as its default, else the one `origin` points to, else `main`. The watcher's delegations use it as their base.
_Avoid_: main branch, trunk

**Herdr workspace**:
An open context in Herdr with one or more tabs and panes. It can be rooted at a repository's main checkout or at a Git worktree.
_Avoid_: Git worktree, checkout

**Repository space**:
The herdr-app space for a target repository's main checkout, under which herdr-app shows the spaces of the repository's changes.
_Avoid_: Repository workspace, for herdr-core

**Repository workspace**:
The Herdr workspace rooted at a target repository's main checkout. It groups worktree workspaces in Herdr TUI only.
_Avoid_: Main checkout, Git worktree

**Worktree**:
A separate Git checkout of the target repository for a branch. Herdr TUI may open it in a child workspace, and herdr-app shows it in a change's space; the checkout and its workspace are different things.
_Avoid_: Herdr workspace, workspace, sandbox

**Agent pane**:
The Herdr pane or hc terminal in a delegation's worktree where the implementation agent runs.
_Avoid_: Agent window, session

**Main checkout**:
The folder at the target repository's local path, from which delegations create worktrees. Delegations and merged-change cleanups move its default branch forward to the remote's, but only by fast-forward and only when nothing local is in the way.
_Avoid_: Repository path, main repo

**Merge request**:
A request on the target repository's host to merge a change's branch into its base, such as a GitLab merge request or a GitHub pull request. The implementation agent opens it as a draft assigned to the change owner. A merged merge request makes a recorded change done.
_Avoid_: Pull request, PR, MR (in prose)

**Review**:
The advisory check of one commit of a change's branch by review agents, separate from the implementation agent. The change owner starts it with `bridge review`, or the watcher starts it for each new head commit of a merge request with the review label; it never approves, marks ready, or merges a merge request.
_Avoid_: Code review (for this step), self-review

**Review label**:
The label `nautilus-review` on a merge request, which asks the watcher on the machine that holds the change for a review of each new head commit. The implementation agent adds it when the change is delegated with `--review`; the change owner can add or remove it on the host.
_Avoid_: Review tag, auto-review flag

**Review request**:
The change owner's recorded choice that a queued change's delegation adds the review label.

**Review axis**:
One independent perspective of a review: Spec, against the specification, plan, and task list, or Standards, against the target repository's documented coding standards.
_Avoid_: Review dimension, lens

**Review report**:
The record of one review of one commit: a folder in the temporary folder with one axis file per review axis, the verdict, findings, and notes.
_Avoid_: Review result, review log

**Finding**:
A problem in a review report that the change owner has to fix or decide on. It names the file and line, what is wrong, and the document its rule or requirement comes from.
_Avoid_: Issue, defect, comment

**Note**:
An informational remark in a review report that does not affect the verdict, such as a plan deviation within the limits.
_Avoid_: Warning, minor finding

**Verdict**:
The outcome of a review or of one review axis: `clean`, `findings`, or `incomplete`. A review is `incomplete` while an axis file is missing or unreadable.
_Avoid_: Result, status, score

**Plan deviation**:
A difference between an implementation and its plan that the implementation agent chose without asking, while still meeting the specification. Each one is reported to the change owner.
_Avoid_: Workaround, change of plan

**Acceptance trace**:
The list in an implementation agent's report that pairs each acceptance criterion with the evidence that it is met: a check, a test, or a commit. It is not a review.
_Avoid_: Self-review, acceptance check

**Specification**:
What a change must achieve and why, recorded as `spec.md`.
_Avoid_: Spec (in prose), requirements document

**Plan**:
How a change will be made and checked, recorded as `plan.md`.

**Task list**:
The ordered tasks that implement a plan, each with an observable check, recorded as `tasks.md`.
_Avoid_: Todo list, backlog

**Task**:
One step in a task list with one outcome and one observable check.
_Avoid_: Step, todo, subtask

**Task ID**:
A task's number in its task list, for example `T03`. It is unique only within its change, so it stands alone only next to the change ID.
_Avoid_: Task number

**Requirement ID**:
An ID for a requirement in a specification, such as `R1`. It stays the same after approval; removed items leave gaps.
_Avoid_: Requirement number

**Acceptance criterion ID**:
An ID for an acceptance criterion, such as `AC1`, that names the requirement IDs it shows.
_Avoid_: Acceptance test ID

**Covers line**:
A task-list line that names the requirement and acceptance criterion IDs a task covers.
_Avoid_: Scope line

**Approval**:
The change owner's explicit confirmation of a document in the current session. Only the change owner approves; agents draft and edit, but never approve.

**Constitution**:
The mandatory rules of one repository, which every change to that repository must follow. Each module has its own, and a target repository may have one.
_Avoid_: Charter, principles, rules file

## Modules and catalogs

**Module**:
One part of Nautilus with its own repository, named after a part of a ship, for example the Bridge or the Logbook.
_Avoid_: Component, service, package

**Workflow module**:
A module that drives work across other modules, for example the Bridge or Sonar. Only workflow modules call other modules.
_Avoid_: Orchestrator, hub

**Station**:
One part of a workflow module with its own job, named after a station on a ship, for example the helm or the Conn in the Bridge. Record modules have no stations. A station is a part of a module; a stage is a step in a change.
_Avoid_: Submodule, component, stage

**Record module**:
A module that keeps only its own data and knows no other module: Charts, the Logbook, and the Library.
_Avoid_: Catalog module, data module

**Overview**:
The one document that describes Nautilus as a whole: its modules, how they connect, its limitations, and its open points. The Bridge keeps it.
_Avoid_: Root README, Nautilus README

**Logbook**:
The module that records the specification, plan, and task list of a change, with their statuses and approvals. Without it, a change is an unrecorded change.

**Volume**:
An independent set of recorded changes with its own history, named by the change owner, for example `work`. All changes of one target repository live in the same volume.
_Avoid_: Shelf, store, space

**Charts**:
The module that catalogs systems, repositories, externals, and their dependencies, and resolves local paths.
_Avoid_: Catalog (unqualified)

**Library**:
The module that holds short knowledge entries on shelves; the owner approves each before it counts as knowledge.
_Avoid_: Knowledge base, wiki

**System**:
A named bundle of repositories in Charts that together form one product or platform.

**Entry**:
One record in a module's catalog, such as a repository in Charts or a piece of knowledge in the Library.

## People and agents

**Change owner**:
The one person who drives a change: they clarify it, approve its documents, confirm its delegation, and close it.
_Avoid_: Owner (unqualified), user, requester, approver

**System owner**:
The team or person responsible for a system, recorded in Charts.
_Avoid_: Owner (unqualified), maintainer

**Repository owner**:
The team or person responsible for a repository, recorded in Charts.
_Avoid_: Owner (unqualified), maintainer

**Module owner**:
The person who approves changes to a module's mandatory rules.
_Avoid_: repository owner (for this meaning), owner (unqualified)

**Bridge agent**:
The coding agent, for example Pi or Claude, that runs the Bridge skills with the change owner and drafts the documents.
_Avoid_: Assistant, drafting agent

**Implementation agent**:
The one agent a delegation starts in the worktree to implement the task list.
_Avoid_: Worker, coder, sub-agent

**Review agent**:
An agent that reviews one review axis in a fresh session, in its own Herdr tab or hc terminal in the change's worktree. It is read-only and writes only its own axis file.
_Avoid_: Reviewer (for the agent), sub-agent

**Harness model**:
The model the harness runs for a delegated change, chosen per harness type from the Bridge's list on the machine. `default` means the harness's own default.

**Harness type**:
The program that runs the implementation agent, Pi or Claude. The change owner chooses it per delegation, or when queuing a change, which records it in the Logbook. A queued change also records its harness model and review request.
_Avoid_: Agent (for this choice), agent kind

**Harness picker**:
The prompt in a new worktree's first pane where the harness type is chosen, Pi or Claude. `bridge delegate --harness-type` answers it.
_Avoid_: Agent picker, agent menu, launcher
