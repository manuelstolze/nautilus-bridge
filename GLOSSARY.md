# Nautilus Bridge

The Bridge is the Nautilus module that takes a change from the first idea to a delegated implementation. This glossary covers the terms of the Bridge and of Nautilus as a whole. Terms from other modules that the Bridge uses are defined here in the Bridge's own words.

## Language

**Change**:
One unit of work on one target repository. A change recorded in the Logbook is identified by its change ID.
_Avoid_: Work, ticket, feature

**Change ID**:
The repository key followed by a number that the Logbook counts per repository, for example `NBR-0001`. It is unique across the Logbook and never taken from a ticket.
_Avoid_: Change number, ticket number

**Change viewer**:
The Bridge's terminal view that lists the changes in the Logbook, together with unrecorded changes, shows each change's specification, plan, and task list, and shows each Logbook volume's sync status. Unless the change owner opts out, it starts the watcher on its machine when none runs, stops that watcher when it closes, stops no watcher it did not start, and shows the watcher log. It can turn the delegation pause on and off and change this machine's watcher settings through `bridge settings`, but writes nothing itself.
_Avoid_: Logbook viewer, dashboard, TUI

**Agent readiness**:
How well a repository supports an implementation agent: whether it has the instructions, checks, and structure that an agent needs to change it safely. The Lookout checks it for the repositories in Charts and saves the latest result as a readiness report, which `bridge-specify` may read to suggest a readiness request.

**Lookout**:
The Nautilus workflow module that checks the agent readiness of the repositories in Charts, reads them without changing them, and saves the latest readiness report. Its commands are `lookout check`, `lookout view`, `lookout show`, and `lookout suggest`, and its view can open a specify session with `bridge specify`.

**Harness check**:
A check, before a claim or a review, that the harness on this machine can run a turn: it is installed, can be found, and is logged in to a model.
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
The value used in commit headers, merge request titles, and suggested branch names for a recorded change. It is the ticket when set; otherwise `<ticket key>-0` when the repository has a ticket key, or the change ID. For an unrecorded change's branch, it is the ticket named by the change owner, else `<ticket key>-0`, else `<repository key>-0`. Commit headers outside a recorded change follow the same order as the branch and never use the module name.
_Avoid_: Ticket number, branch name

**Unrecorded change**:
A change that is not recorded in the Logbook. It is identified as `<repository-id>/<slug>`, and its documents last only until the computer restarts.
_Avoid_: Temporary change, draft change, local change

**Delegation**:
Giving an approved change to one implementation agent in its own worktree of the target repository. Resuming continues an earlier delegation.
_Avoid_: Handoff, dispatch

**Deck**:
The folder where Nautilus agent sessions start, with the Bridge's guide, templates, workflow skills, and session rules. It is a place on one machine, not a repository, and not a Herdr workspace, which is an open context in Herdr with tabs and panes.
_Avoid_: Workspace, Nautilus home

**Session rules**:
The rules every Nautilus agent session follows wherever it starts: only the change owner approves, delegate only on direct request, and the target repository's constitution comes first. The Bridge keeps its rules current; the change owner may add their own.
_Avoid_: usage constitution, deck constitution

**Specify session**:
An agent session that the Bridge opens for the change owner to clarify and draft one change.
_Avoid_: delegation, implementation agent

**Queued change**:
A recorded change with an approved task list that the change owner has flagged for the watcher. The change names a target machine, or it is an untargeted change. The change owner can remove the flag until the change is claimed. A queued change also records its harness model and review request.
_Avoid_: Auto change, scheduled change

**Target machine**:
The machine whose watcher alone may delegate a queued change. `bridge queue` targets the machine it runs on by default; the change owner may name another machine, or queue an untargeted change instead.
_Avoid_: pinned machine, assigned machine

**Untargeted change**:
A queued change with no target machine. A watcher delegates it only while its machine's `delegate_untargeted` setting is on; the setting is off by default, so that one change owner's queued change does not reach another developer's machine when several share a Logbook.
_Avoid_: unpinned change, any-machine change

**Watcher**:
The part of the Bridge that delegates queued changes on its own once their prerequisites are done, follows their merge requests, starts and ends reviews of merge requests with the review label, marks merged changes done, and cleans up their worktrees. One runs on each of the change owner's machines. It is the only watcher in Nautilus; record modules have none.
_Avoid_: Watchdog, daemon, scheduler

**Watcher settings**:
The per-machine limits, default harness, and `delegate_untargeted` choice that the watcher and delegation read, changed with `bridge settings`.

**Delegation pause**:
The change owner's choice that the watcher on one machine delegates no queued change until they lift it. The watcher keeps following merge requests, marking changes done, and cleaning up. Queued changes stay queued, and the pause lasts across watcher restarts.
_Avoid_: Auto-delegation off, watcher pause, paused queue

**Watcher log**:
The record of one machine's watcher events, one structured record per event with an event name and a severity, each about the watcher itself, a host, or one change. It is kept as one daily log per day, and only the recent days are kept.
_Avoid_: Watch log, radio log

**Command log**:
The daily log of one machine's one-shot Bridge commands, with one record for each failed call to another module.
_Avoid_: Error log, audit log, command history

**Daily log**:
One day's file of a Bridge log in the state directory, with one record per line in the format of the watcher log. Each log keeps only its own recent days.
_Avoid_: Log file, day file

**Event name**:
The stable name of one kind of event of the watcher log or the command log, such as `bridge.watch.change.delegated` or `bridge.command.module_failed`. Readers of a log tell events apart by it, not by their wording.
_Avoid_: Event code, event type, phrase

**Viewer notice**:
A short message from the viewer about one of its own actions, such as a failed command, that lasts only for the viewer session and is not part of the watcher log.

**Conn**:
The Bridge station that keeps the watch: it runs the watcher, decides which merged changes are done and which worktrees to remove, and gives the helm its orders.
_Avoid_: Watch station, orchestrator

**Machine name**:
The name of one of the change owner's machines in claims and target machines. It is the lowercased host name unless the change owner sets another. `bridge settings` reports it, as `null` with a warning when it is not valid.
_Avoid_: Host name, machine ID

**State directory**:
The folder on one machine where the Bridge keeps the watcher's lock and state, the delegation pause, and the daily logs of the watcher log and the command log.
_Avoid_: Cache, data folder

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
The short uppercase code that starts the change ID of a recorded change, for example `NBR` for the Bridge; an unrecorded change has none. It has 3 to 5 characters, 3 preferred. It is recorded in the repository's Logbook key record, before or with the repository's first recorded change; an agent suggests it or the change owner chooses it, and the change owner always confirms it. It never changes after a recorded change uses it.
_Avoid_: Prefix, project key

**Stage**:
One of the Bridge's three stages for a change: specify and plan, tasks, and delegate. Each ends with an approval or, for delegation, a running implementation agent.
_Avoid_: Step, phase

**Delegation prompt**:
The instructions that a delegation or resume sends to the implementation agent: how to read the documents, commit, deviate from the plan, report, and open the merge request.
_Avoid_: Task prompt, agent instructions

**Base**:
The branch a change's branch starts from and its merge request targets. A new delegation starts from the base as the target repository's remote last showed it.
_Avoid_: Base ref, parent branch, target branch

**Default branch**:
The branch a repository's Charts entry names as its default, else the one `origin` points to, else `main`. The watcher's delegations use it as their base.
_Avoid_: main branch, trunk

**Backend**:
The terminal host in which the Bridge opens worktrees and starts agents: Herdr TUI or herdr-core. A change stays on the backend that started it.
_Avoid_: Runtime, host

**Herdr TUI**:
The Herdr terminal application with workspaces, tabs, and panes, run as `herdr`. It is one of the two backends, and the Bridge supports it until the change owner has moved to herdr-core.
_Avoid_: Herdr (unqualified, for this backend), Herdr Plus

**herdr-core**:
The Herdr terminal core that runs programs in persistent, labelled terminals, run as `hc`. It is the other backend.
_Avoid_: hc (in prose), Herdr core

**herdr-app**:
The optional interface over herdr-core that shows its terminals grouped into spaces. The Bridge never starts or calls it.
_Avoid_: Herdr app, herdr-core UI

**hc terminal**:
One persistent terminal in herdr-core, where an implementation agent, a review agent, or a repository space's shell runs.
_Avoid_: Pane (on herdr-core), hc session

**Herdr workspace**:
An open context in Herdr with one or more tabs and panes. It can be rooted at a repository's main checkout or at a Git worktree.
_Avoid_: Git worktree, checkout

**Repository space**:
The herdr-app space for a target repository's main checkout, under which herdr-app shows the spaces of the repository's changes.
_Avoid_: Repository workspace, for herdr-core

**Repository trust**:
Claude's per-repository answer that lets it start in that repository and its worktrees without asking. Claude records it for the main checkout; the Bridge may record it when the `trustRepository` setting is on, or with `bridge trust`. The Bridge records the same answer for the deck. For Copilot, the same trust is the main checkout in `trustedFolders` in Copilot's `config.json`.
_Avoid_: Folder trust, workspace trust

**Repository workspace**:
The Herdr workspace rooted at a target repository's main checkout. It groups worktree workspaces in Herdr TUI only. Whether ADR 0030 should say so is an open follow-up in the ADR index.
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
The advisory check of one commit of a change's branch by review agents, separate from the implementation agent. The change owner starts it, or the watcher starts it for each new head commit of a merge request with the review label; it never approves, marks ready, or merges a merge request.
_Avoid_: Code review (for this step), self-review

**Review label**:
The label `nautilus-review` on a merge request, which asks the watcher on the machine that holds the change for a review of each new head commit. The implementation agent adds it when its delegation asks for a review; the change owner can add or remove it on the host.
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
A difference between an implementation and its plan that the implementation agent chose without asking, while still meeting the specification. Each one is reported to the change owner. Changing a file that no task's `Files:` line names is not one while the change stays within the specification's scope.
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

**Shared conventions**:
The command-line contract and skill layout in `docs/conventions.md` that every Nautilus module follows. Each module owns its copy: a change may start in any module, and the same change follows in every other module's copy. Other contributing rules, such as branches, commits, and checks, are in each module's `CONTRIBUTING.md`.
_Avoid_: Module conventions, house rules

## Modules and catalogs

**Module**:
One part of Nautilus with its own repository, named after a part of a ship, for example the Bridge or the Logbook.
_Avoid_: Component, service, package

**Workflow module**:
A module that drives work across other modules: the Bridge, the Lookout, and Sonar. Only workflow modules call other modules.
_Avoid_: Orchestrator, hub

**Station**:
One part of a workflow module with its own job, named after a station on a ship, for example the helm or the Conn in the Bridge. Record modules have no stations. A station is a part of a module; a stage is a step in a change.
_Avoid_: Submodule, component, stage

**Helm**:
The Bridge station that delegates and resumes changes, queues them, starts reviews, and opens specify sessions.
_Avoid_: Delegation station, executor

**Radio**:
The Bridge station that talks to target repositories' hosts and finds merge requests for the Conn.
_Avoid_: Host client, merge request station

**Chart table**:
The Bridge station that resolves repository facts before a change is specified.
_Avoid_: Prepare station, lookup

**Boundary file**:
A source file allowed to reach the outside world directly, such as by starting a process. Each module's `CONTRIBUTING.md` names its boundary files; every other source file gets an injected port.
_Avoid_: Adapter file, I/O file

**Fake**:
An in-memory stand-in for a module, tool, or process, tested against the contract it replaces.
_Avoid_: Mock, stub, double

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

**Named catalog**:
One independent catalog in Charts with its own name and history, for example one per organization. Every Charts entry belongs to one.
_Avoid_: Catalog (unqualified), root catalog

**Library**:
The module that holds short knowledge entries on shelves; the change owner approves each before it counts as knowledge.
_Avoid_: Knowledge base, wiki

**Shelf**:
An independent set of Library entries with its own history and remote, named by the change owner.
_Avoid_: Volume, catalog, folder

**Sonar**:
The planned workflow module for research spikes, which sends their results to the Library. It has no release yet.
_Avoid_: Research tool, spike runner

**System**:
A named bundle of repositories in Charts that together form one product or platform.

**Entry**:
One record in a module's catalog, such as a repository in Charts or a piece of knowledge in the Library.

## People and agents

**Change owner**:
The one person who drives a change: they clarify it, approve its documents, confirm its delegation, and close it.
_Avoid_: Owner (unqualified), user, requester, approver

**Repository owner**:
The team or person responsible for a repository, recorded in Charts.
_Avoid_: Owner (unqualified), maintainer

**Module owner**:
The person who approves changes to a module's mandatory rules.
_Avoid_: repository owner (for this meaning), owner (unqualified)

**Bridge agent**:
The coding agent, for example Pi, Claude, or Copilot, that runs the Bridge skills with the change owner and drafts the documents.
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
The program that runs the implementation agent: Pi, Claude, or Copilot. The change owner chooses it per delegation, or when queuing a change, which records it in the Logbook. A queued change also records its harness model and review request.
_Avoid_: Agent (for this choice), agent kind

**Harness picker**:
The prompt in a new Herdr TUI worktree's first pane where the harness type is chosen: Pi, Claude, or Copilot. A delegation answers it for the change owner.
_Avoid_: Agent picker, agent menu, launcher
