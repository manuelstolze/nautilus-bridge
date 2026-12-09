# AGENTS.md

This folder is a Nautilus deck: the place where Nautilus agent sessions start. It is not a repository. The workflow skills are in `.agents/skills/`. `RULES.md` holds the session rules every session follows: the Bridge keeps its block current, and your own rules go below it. `guide/` explains how to use the Bridge, and `templates/` holds its prompt templates. `bridge deck init` set this folder up.

## Tools

The Nautilus modules are commands on `PATH`. Run `<tool> describe --json` for every command, option, output field, and error code, and pass `--json` when a command supports it. Most data is split into named scopes; list them before searching.

| Tool | Holds | Scopes |
| --- | --- | --- |
| `bridge` | The specification workflow: `view`, `watch`, `delegate`, `review`, `prepare`, `specify`, `queue`, `unqueue`, `deck`, and `describe` | – |
| `logbook` | Specifications, plans, and task lists of changes | Volumes: `logbook volumes`; `list` and `show` read all volumes |
| `charts` | Systems, repositories, externals, their dependencies, and local paths | Catalogs: `charts catalog list`. Pass `--catalog <name>` to every read except an exact-ID `show` or `find` |
| `library` | Approved knowledge entries | Shelves: `library shelf list`; `find` and `list` read all shelves |
| `lookout` | Agent readiness of repositories in Charts | – |
| `herdr` | Workspaces, panes, and worktrees for delegated agents | Load the `herdr` skill, which Herdr installs; it is not in `.agents/skills/` |
| `gh`, `glab` | Merge requests on GitHub and GitLab | – |

To list everything in Charts, run `charts find --catalog <name>` once for each catalog from `charts catalog list`. To add a new Charts entry, follow `bridge-charts-onboard`. To update an entry, follow `bridge-charts` for repositories and Charts' own `charts` skill for systems and externals.

## Starting a change

Ask for the change and name its target repository; `bridge-specify` clarifies it and drafts the specification and plan, and `bridge-tasks` drafts the task list. Only the change owner approves. Delegate only when the change owner asks, with `bridge-delegate`.

A target repository is a separate folder: find its local path through Charts. Its own constitution and instructions still apply when a session works there.
