---
name: testing-boundaries
description: Keep tests in memory and process calls behind boundary files. Use when writing or changing tests, adding a fake, or adding code that starts a process or calls another tool from source code.
---

# Testing boundaries

Tests run fast and offline, and source code reaches the outside world in few, named places. Follow these four rules.

1. **Tests never reach the outside world.** A test never calls a real module, Herdr, a Git remote, or a host such as GitHub or GitLab. It uses an in-memory fake instead: a stand-in for a module, tool, or process that keeps its state in memory. A test may create local Git repositories and files in a temporary folder.
2. **Each fake has its own test.** A fake is tested against the contract it replaces: the commands, arguments, output, and errors of the real thing. Without that test, a fake drifts and other tests pass against behavior that no longer exists.
3. **Only boundary files start processes.** In `src`, only the boundary files that the module's `CONTRIBUTING.md` names import `node:child_process`. Every other source file gets a port, such as a runner or a process starter, injected by its caller, and its tests inject a fake. Files in `scripts/`, `bin/`, and `tests/` are not bound. A test fails when another `src` file imports `node:child_process`.
4. **Tests follow the source layout.** Put a test where the module's source layout puts the code it tests: next to the same folder names when the module mirrors `src`, or by layer when the module tests by layer. Do not invent a new layout for one test.

## Adding a process call

1. Look for a port that already does what you need, such as a runner or a process starter, and inject it.
2. If none fits, add the port's type next to the existing ports, put the real implementation in a boundary file, and wire it in at the entry point.
3. Give the port a fake in the tests and test the fake against the real contract.
4. Adding a new boundary file changes the module's `CONTRIBUTING.md` and the list in the boundary test, in the same change.
