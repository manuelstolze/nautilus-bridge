import { spawn as nodeSpawn } from "node:child_process";

export type ReadinessCheckChild = {
  stderr: { on(event: "data", listener: (chunk: Buffer | string) => void): unknown } | null;
  once(event: "exit", listener: (code: number | null, signal: NodeJS.Signals | null) => void): unknown;
  once(event: "error", listener: (error: Error) => void): unknown;
  kill(signal: "SIGTERM"): boolean;
};

export type ReadinessCheckSpawnOptions = { stdio: ["ignore", "ignore", "pipe"] };
export type ReadinessCheckState =
  | { status: "idle" | "checking" }
  | { status: "error"; reason: string };
export type ReadinessCheckControllerOptions = {
  command?: string;
  args?: string[];
  spawn?: (command: string, args: string[], options: ReadinessCheckSpawnOptions) => ReadinessCheckChild;
  kill?: (child: ReadinessCheckChild, signal: "SIGTERM") => void;
};
export type ReadinessCheckController = {
  start(): Promise<void> | undefined;
  state(): ReadinessCheckState;
  stop(): Promise<void>;
};

const MAX_ERROR_OUTPUT = 64 * 1024;

function defaultSpawn(command: string, args: string[], options: ReadinessCheckSpawnOptions): ReadinessCheckChild {
  return nodeSpawn(command, args, options) as ReadinessCheckChild;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function createReadinessCheckController(
  options: ReadinessCheckControllerOptions = {},
): ReadinessCheckController {
  const command = options.command ?? "bridge";
  const args = options.args ?? ["readiness", "--json"];
  const spawn = options.spawn ?? defaultSpawn;
  const kill = options.kill ?? ((child, signal) => { child.kill(signal); });
  let currentState: ReadinessCheckState = { status: "idle" };
  let child: ReadinessCheckChild | undefined;
  let exited = true;
  let stopping = false;
  let stderrOutput = "";
  let completion: Promise<void> | undefined;
  let resolveCompletion: (() => void) | undefined;

  const lastStderrLine = (): string | undefined => stderrOutput.trim().split(/\r?\n/).filter(Boolean).at(-1);
  const finish = (
    currentChild: ReadinessCheckChild,
    code: number | null,
    signal: NodeJS.Signals | null,
    error?: Error,
  ): void => {
    if (child !== currentChild || exited) return;
    exited = true;
    if (stopping) currentState = { status: "idle" };
    else if (!error && code === 0 && signal === null) currentState = { status: "idle" };
    else currentState = {
      status: "error",
      reason: lastStderrLine() ?? (error ? errorMessage(error) : `bridge readiness exited with ${signal ?? `code ${code}`}`),
    };
    resolveCompletion?.();
    resolveCompletion = undefined;
  };

  return {
    start() {
      if (child && !exited) return undefined;
      currentState = { status: "checking" };
      stopping = false;
      stderrOutput = "";
      exited = false;
      let nextChild: ReadinessCheckChild;
      try {
        nextChild = spawn(command, args, { stdio: ["ignore", "ignore", "pipe"] });
      } catch (error) {
        exited = true;
        currentState = { status: "error", reason: errorMessage(error) };
        return Promise.resolve();
      }
      child = nextChild;
      completion = new Promise<void>((resolve) => { resolveCompletion = resolve; });
      nextChild.stderr?.on("data", (chunk) => {
        if (child === nextChild) stderrOutput = `${stderrOutput}${String(chunk)}`.slice(-MAX_ERROR_OUTPUT);
      });
      nextChild.once("exit", (code, signal) => finish(nextChild, code, signal));
      nextChild.once("error", (error) => finish(nextChild, null, null, error));
      return completion;
    },
    state() {
      return currentState;
    },
    stop() {
      if (!child || exited) return Promise.resolve();
      if (!stopping) {
        stopping = true;
        try {
          kill(child, "SIGTERM");
        } catch (error) {
          currentState = { status: "error", reason: errorMessage(error) };
        }
      }
      return completion ?? Promise.resolve();
    },
  };
}
