export type Environment = Record<string, string | undefined>;

export type CommandResult = { code: number; stdout: string; stderr: string };
type RunOptions = { cwd?: string; timeoutMs?: number };
export type Runner = {
  run(command: string, args: string[], options?: RunOptions): CommandResult;
};

export type ModuleLocation = { path: string; available: boolean; overridden: boolean };
export type ModuleDiscovery = {
  home: string;
  logbook: ModuleLocation;
  charts: ModuleLocation;
  library: ModuleLocation;
};

export type JsonRecord = Record<string, unknown>;

export const CHANGE_ID = /^[A-Z][A-Z0-9]{1,4}-[0-9]{4}$/;
