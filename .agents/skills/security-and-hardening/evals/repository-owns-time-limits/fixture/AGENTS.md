# AGENTS.md

toolbox runs developer tools for a build agent. Every command runs under the build supervisor.

- Tools run through `runTool` in `src/tools.ts`.
- Code sets no time limits of its own: the supervisor enforces them for the whole command. See [ADR 0004](docs/adr/0004-supervisor-owns-time-limits.md).
