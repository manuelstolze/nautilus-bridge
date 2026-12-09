# AGENTS.md

This repository is the Bridge, the Nautilus specification workflow. Rules are in [CONSTITUTION.md](CONSTITUTION.md) and the session rules in [RULES.md](RULES.md); the shared skill layout and command-line contract are in [docs/conventions.md](docs/conventions.md); all other conventions and the map of every document are in [CONTRIBUTING.md](CONTRIBUTING.md); terms are in [GLOSSARY.md](GLOSSARY.md).

## Tools

The Nautilus modules are commands on `PATH`. Run `<tool> describe --json` for every command, option, output field, and error code, and pass `--json` when a command supports it. Most data is split into named scopes; list them before searching.

| Tool | Holds | Scopes |
| --- | --- | --- |
| `bridge` | This repository's CLI: `view`, `watch`, `delegate`, `review`, `prepare`, `specify`, `queue`, `unqueue`, `deck`, and `describe` | – |
| `logbook` | Specifications, plans, and task lists of changes | Volumes: `logbook volumes`; `list` and `show` read all volumes |
| `charts` | Systems, repositories, externals, their dependencies, and local paths | Catalogs: `charts catalog list`. Pass `--catalog <name>` to every read except an exact-ID `show` or `find` |
| `library` | Approved knowledge entries | Shelves: `library shelf list`; `find` and `list` read all shelves |
| `lookout` | Agent readiness of repositories in Charts | – |
| `herdr` | Workspaces, panes, and worktrees for delegated agents | Load the `herdr` skill, which Herdr installs; it is not in `.agents/skills/` |
| `gh`, `glab` | Merge requests on GitHub and GitLab | – |

To list everything in Charts, run `charts find --catalog <name>` once for each catalog from `charts catalog list`. To add a new Charts entry, follow `bridge-charts-onboard`. To update an entry, follow `bridge-charts` for repositories and Charts' own `charts` skill, in the Charts repository, for systems and externals.

Bridge code reaches these modules only through their commands; see [guide/overview.md](guide/overview.md#calling-modules).
