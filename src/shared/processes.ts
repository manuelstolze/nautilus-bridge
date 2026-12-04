// The boundary file for processes that run while the Bridge keeps working:
// the viewer starts the watcher and the pause toggle here, and runs module
// commands without blocking its screen. Other source files reach these
// processes only through the ports in types.ts (testing-boundaries skill).

import { execFile, spawn } from "node:child_process";
import type { LogbookRunner } from "./logbook.ts";
import type { ProcessHandle, ProcessStarter } from "./types.ts";

const COMMAND_TIMEOUT_MS = 30_000;
const COMMAND_MAX_BUFFER = 64 * 1024 * 1024;

// Starts a process without waiting for it, with the options the caller sets,
// such as `detached` for the watcher.
export function startProcess(...[command, args, options]: Parameters<ProcessStarter>): ProcessHandle {
  return spawn(command, args, options) as ProcessHandle;
}

// Runs a command without blocking the screen while the viewer waits for it.
// The signal stops a running command when the viewer quits; the timeout ends
// a hanging one, so later refreshes run again.
export function commandRunner(signal?: AbortSignal): LogbookRunner {
  return (command, args, env) =>
    new Promise((resolveResult) => {
      const options = {
        encoding: "utf8" as const,
        maxBuffer: COMMAND_MAX_BUFFER,
        env: { ...process.env, ...env },
        timeout: COMMAND_TIMEOUT_MS,
        signal,
      };
      execFile(command, args, options, (error, stdout, stderr) => {
        const code = error ? (typeof error.code === "number" ? error.code : 1) : 0;
        resolveResult({ code, stdout, stderr: error && !stderr ? error.message : stderr });
      });
    });
}
