---
status: accepted
---

# Module commands are versioned commands on PATH

Partly replaces ADR 0006: its contract stays, and only its transport changes. Each Nautilus module offers one command on `PATH`, named after the module: `logbook`, `charts`, `library`, and `bridge`. Every caller runs that command directly: Bridge code, agent skills, implementation-agent prompts, and the change owner. npm installs a module but no longer runs its commands. Each module's `bin` runs with plain Node through its shebang, and `tsx` leaves the toolchain. The reason is the agents: `npm --prefix <path> run -s logbook -- …` is long, cannot be allowed precisely in a permission list, and does not tell an agent which commands exist.

The contract gains three parts:

- **Typed errors.** With `--json`, a failed command prints `{"error": {"code", "message", "details"}}` and exits with 1 for a usage error, 2 for not found, 3 for a refusal, and 4 for an external failure. Callers branch on `code`, never on the message.
- **`<module> describe --json`.** It lists the module's commands, flags, output shapes, and error codes. Skills point agents to it and do not copy command lines.
- **Versions.** Each module has a semver version, kept in `package.json` and as a Git tag, and `<module> --version --json` reports it. The version is the contract's version. A removed command, flag, `--json` field, or error code, or one that changes meaning, is a major change; an addition is minor. The Bridge declares a version range for each module it calls and checks it when `watch`, `view`, and `delegate` start.

A setup step links each `bin` into `~/.local/bin`, not through `npm link`, so the commands stay on `PATH` whichever Node version nvm has active. Each command checks the Node version when it starts and fails with the error code `unsupported-runtime` below the version that `engines` requires. `NAUTILUS_<NAME>` still overrides a module, for example to test against a worktree.

## Considered options

- **Keep npm scripts.** Rejected: the long form costs agents tokens and permission prompts, and npm adds output that is not part of the contract.
- **One `nautilus <module> …` command.** Rejected: it would need an owner, either a sixth repository or the Bridge, which ADR 0002 and ADR 0007 rule out. It would find modules through `$NAUTILUS_HOME` again and add a second process to every call.
- **An MCP server per module.** Rejected for now: implementation agents may run in Pi, which has no MCP. An MCP layer generated from `describe` can be added later without changing the contract.
- **Modules as services in containers.** Rejected for now: no module runs away from the change owner's machine, and the modules need the change owner's Git credentials, repositories, and Herdr. ADR 0006 keeps this path open.
- **Rewrite the modules in Rust.** Rejected for now: it fixes start-up time but not the contract, and it would break the "One stack" principle. A later trial may move Charts to Rust behind this contract.
- **`npm link`.** Rejected: with nvm, the link lives in the folder of the active Node version and disappears when the version changes.
- **Version the current state as `1.0.0` and typed errors as `2.0.0`.** Rejected: no caller relied on an unpublished version. Every module starts at `1.0.0` with the change that adds this contract.

## Consequences

- Follow-up changes: one in each of the Logbook, Charts, and the Library that adds `bin`, `--version`, `describe`, typed errors, the Node check, and `node --test`; then a Bridge change, with those three as prerequisites, that replaces `runModuleCommand` and `npmTransport` with one module transport, adds the version check, and updates the skills, prompts, `overview.md`, and the constitution's transport sentence. Removing `tsx` changes the shared toolchain, so it happens in the Bridge first.
- `CLAIM_REFUSALS` and the Charts "unknown entry ID" match go away. Until then, the wording of those messages stays part of the contract.
- The aliases in `overview.md` go away.
- The Bridge no longer finds modules through `$NAUTILUS_HOME`; `PATH` and `NAUTILUS_<NAME>` do. This settles ADR 0006's consequence about module discovery for one machine.
- A Linux machine has its own `bridge` command from iproute2. Rename only if that collision happens.
- These changes count toward the review that ADR 0007 sets after 5 cross-module changes.
