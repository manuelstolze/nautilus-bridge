export type Environment = Record<string, string | undefined>;

export type CommandResult = { code: number; stdout: string; stderr: string };
type RunOptions = { cwd?: string; timeoutMs?: number; env?: NodeJS.ProcessEnv };
export type Runner = {
  run(command: string, args: string[], options?: RunOptions): CommandResult;
};

// A process started without waiting for it: its standard error, its exit,
// and a way to stop it.
export type ProcessHandle = {
  pid?: number | undefined;
  stderr: { on(event: "data", listener: (chunk: Buffer | string) => void): unknown } | null;
  once(event: "exit", listener: (code: number | null, signal: NodeJS.Signals | null) => void): unknown;
  once(event: "error", listener: (error: Error) => void): unknown;
  kill(signal: "SIGTERM"): boolean;
};
export type ProcessStartOptions = { stdio: ["ignore", "ignore", "pipe"]; detached?: true };
// The port for starting a process; the real one is in processes.ts.
export type ProcessStarter = (command: string, args: string[], options: ProcessStartOptions) => ProcessHandle;

export type ModuleLocation = {
  command: string;
  args: string[];
  available: boolean;
  overridden: boolean;
  unavailableReason?: string | undefined;
};
export type ModuleDiscovery = {
  logbook: ModuleLocation;
  charts: ModuleLocation;
  lookout: ModuleLocation;
};

export type JsonRecord = Record<string, unknown>;

export const CHANGE_ID = /^[A-Z][A-Z0-9]{2,4}-[0-9]{4}$/;
