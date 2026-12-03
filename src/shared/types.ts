export type Environment = Record<string, string | undefined>;

export type CommandResult = { code: number; stdout: string; stderr: string };
type RunOptions = { cwd?: string; timeoutMs?: number; env?: NodeJS.ProcessEnv };
export type Runner = {
  run(command: string, args: string[], options?: RunOptions): CommandResult;
};

export type ModuleLocation = {
  command: string;
  args: string[];
  available: boolean;
  overridden: boolean;
  unavailableReason?: string;
};
export type ModuleDiscovery = {
  logbook: ModuleLocation;
  charts: ModuleLocation;
  lookout: ModuleLocation;
};

export type JsonRecord = Record<string, unknown>;

export const CHANGE_ID = /^[A-Z][A-Z0-9]{2,4}-[0-9]{4}$/;
export const REPOSITORY_KEY = /^[A-Z][A-Z0-9]{2,4}$/;
