import type { CommandResult, Runner } from "../../../src/shared/types.ts";

// A runner that answers the hc (herdr-core) commands the Bridge uses from a
// model of terminals, as hc 0.1.22 does: `run`, `ls`, `get`, `send`, `read`,
// `kill`, `server status`, and `--version`. Like hc, `ls` reports each terminal's
// absolute start folder as `cwd` but not its labels; `get` reports both. Time comes from the test's fake clock.
// Every other command goes to the fallback runner, or is an error. Every
// call is recorded.

// The `app` hc reports for an agent it recognizes.
const APPS: Record<string, string> = { claude: "claude-code", pi: "pi", copilot: "copilot" };

// hc recognizes an agent by its program's name, also when it runs by an
// absolute path.
function appOf(program: string): string {
  const name = program.split("/").at(-1) ?? program;
  return APPS[name] ?? program;
}

export type HcTerminal = {
  address: string;
  name?: string | undefined;
  cwd: string;
  argv: string[];
  labels: Record<string, string>;
  state: "live" | "finished";
  // The agent status hc reports as `status.state`; none for a plain program.
  status?: string | undefined;
  // Status changes, and the program's end, once the clock reaches `at`.
  changes: Array<{ at: number; status?: string; finished?: boolean }>;
  // Text `send` pasted.
  sent: string[];
  // What `read` prints.
  screen?: string;
  parent: string | null;
  // `run --keep` and `run --bg`.
  keep?: boolean;
  background?: boolean;
};

export type NewTerminal = Partial<Omit<HcTerminal, "address" | "sent">>;

export type HcCommand = "run" | "ls" | "get" | "label" | "send" | "read" | "kill" | "server status" | "--version";

// A refusal: hc's output and exit code, and how many calls it refuses (all
// by default).
export type HcFailure = { stdout?: string; stderr?: string; code?: number; times?: number };

function result(code: number, stdout: string, stderr = ""): CommandResult {
  return { code, stdout, stderr };
}

function json(value: unknown): CommandResult {
  return result(0, JSON.stringify(value));
}

// hc prints its errors on standard error.
function hcError(code: number, kind: string, message: string): CommandResult {
  return result(code, "", JSON.stringify({ error: { kind, message } }));
}

const VALUE_OPTIONS = new Set(["--name", "--cwd", "--on", "--label", "--parent", "--timeout", "--if"]);

// Splits hc's options from its positional arguments; for `run`, everything
// after the first positional argument is the program's argv.
function parse(
  args: string[],
  stopAtProgram: boolean,
): { options: Map<string, string[]>; flags: Set<string>; positional: string[] } {
  const options = new Map<string, string[]>();
  const flags = new Set<string>();
  const positional: string[] = [];
  for (let index = 0; index < args.length; index += 1) {
    const argument = args[index];
    if (stopAtProgram && positional.length > 0) {
      positional.push(argument);
    } else if (VALUE_OPTIONS.has(argument)) {
      options.set(argument, [...(options.get(argument) ?? []), args[index + 1]]);
      index += 1;
    } else if (argument.startsWith("--")) {
      flags.add(argument);
    } else {
      positional.push(argument);
    }
  }
  return { options, flags, positional };
}

function labelsOf(values: string[] | undefined): Record<string, string> {
  return Object.fromEntries(
    (values ?? []).map((value) => {
      const at = value.indexOf("=");
      return [value.slice(0, at), value.slice(at + 1)];
    }),
  );
}

export class InMemoryHc implements Runner {
  readonly calls: Array<{ command: string; args: string[] }> = [];
  readonly terminals: HcTerminal[] = [];
  readonly failures: Partial<Record<HcCommand, HcFailure>> = {};
  version = "0.1.22";
  // The agent status and changes of the next terminal `run` starts.
  newTerminal: NewTerminal = { status: "idle" };
  private nextId = 1;
  private readonly now: () => number;
  private readonly fallback?: Runner | undefined;

  constructor(now: () => number, fallback?: Runner) {
    this.now = now;
    this.fallback = fallback;
  }

  addTerminal(terminal: NewTerminal = {}): HcTerminal {
    const created: HcTerminal = {
      cwd: "/",
      argv: ["sh"],
      labels: {},
      state: "live",
      changes: [],
      parent: null,
      ...terminal,
      address: `t${this.nextId++}`,
      sent: [],
    };
    this.terminals.push(created);
    return created;
  }

  terminal(reference: string): HcTerminal | undefined {
    return (
      this.terminals.find((terminal) => terminal.address === reference) ??
      this.terminals.find((terminal) => terminal.name === reference && terminal.state === "live")
    );
  }

  hcCalls(): string[][] {
    return this.calls.filter((call) => call.command === "hc").map((call) => call.args);
  }

  run(
    command: string,
    args: string[],
    options?: { cwd?: string; timeoutMs?: number; env?: NodeJS.ProcessEnv },
  ): CommandResult {
    this.calls.push({ command, args });
    if (command !== "hc") {
      return this.fallback
        ? this.fallback.run(command, args, options)
        : result(2, "", `unexpected command: ${command}`);
    }
    this.applyChanges();
    const name = (args[0] === "server" ? `server ${args[1]}` : args[0]) as HcCommand;
    const failure = this.failures[name];
    if (failure && failure.times !== 0) {
      if (failure.times !== undefined) failure.times -= 1;
      return result(failure.code ?? 1, failure.stdout ?? "", failure.stderr ?? "");
    }
    const rest = args.slice(name === "server status" ? 2 : 1);
    switch (name) {
      case "--version":
        return result(0, `hc ${this.version}\n`);
      case "server status":
        return json({
          core: { id: "core", name: "test" },
          live: this.terminals.filter((item) => item.state === "live").length,
          version: this.version,
        });
      case "run": {
        const { options: values, flags, positional } = parse(rest, true);
        if (positional.length === 0) return hcError(1, "usage", "nothing to run");
        const wanted = values.get("--name")?.[0];
        if (wanted && this.terminals.some((item) => item.name === wanted && item.state === "live")) {
          return hcError(1, "name_taken", `a live terminal is named ${wanted}`);
        }
        const { changes, ...fresh } = this.newTerminal;
        const terminal = this.addTerminal({
          ...fresh,
          changes: [...(changes ?? [])],
          name: wanted,
          cwd: values.get("--cwd")?.[0] ?? "/",
          argv: positional,
          labels: labelsOf(values.get("--label")),
          parent: flags.has("--no-parent") ? null : "t0",
          keep: flags.has("--keep"),
          background: flags.has("--bg"),
        });
        return json({
          address: terminal.address,
          agent: positional[0],
          cwd: terminal.cwd,
          name: terminal.name,
          state: "live",
          turn: 0,
        });
      }
      case "ls": {
        const { options: values, flags } = parse(rest, false);
        const wanted = labelsOf(values.get("--label"));
        const matching = this.terminals.filter((terminal) =>
          Object.entries(wanted).every(([key, value]) => terminal.labels[key] === value),
        );
        const shown = flags.has("--all") ? matching : matching.filter((terminal) => terminal.state === "live");
        return json({
          hidden_finished: matching.length - shown.length,
          terminals: shown.map((terminal) => ({
            address: terminal.address,
            agent: appOf(terminal.argv[0]),
            cwd: terminal.cwd,
            name: terminal.name,
            state: terminal.state,
            ...(terminal.state === "live" && terminal.status ? { status: terminal.status } : {}),
            turn: 0,
          })),
        });
      }
      case "get": {
        const terminal = this.terminal(parse(rest, false).positional[0] ?? "");
        if (!terminal) return hcError(3, "not_found", `no terminal "${rest[0]}"`);
        return json({
          address: terminal.address,
          argv: terminal.argv,
          cwd: terminal.cwd,
          keep: terminal.keep ?? false,
          labels: terminal.labels,
          name: terminal.name,
          parent: terminal.parent,
          state: terminal.state,
          status:
            terminal.state === "live" && terminal.status
              ? { app: appOf(terminal.argv[0]), state: terminal.status }
              : null,
          turn: terminal.sent.length,
        });
      }
      case "label": {
        const { positional } = parse(rest, false);
        const terminal = this.terminal(positional[0] ?? "");
        if (!terminal) return hcError(3, "not_found", `no terminal "${positional[0]}"`);
        if (terminal.state === "finished") return hcError(1, "finished", `${terminal.address} has finished`);
        for (const assignment of positional.slice(1)) {
          const at = assignment.indexOf("=");
          if (at < 1) return hcError(1, "usage", `invalid label "${assignment}"`);
          terminal.labels[assignment.slice(0, at)] = assignment.slice(at + 1);
        }
        return json({ address: terminal.address, labels: terminal.labels });
      }
      case "send": {
        const { positional } = parse(rest, false);
        const terminal = this.terminal(positional[0] ?? "");
        if (!terminal) return hcError(3, "not_found", `no terminal "${positional[0]}"`);
        if (terminal.state === "finished") return hcError(1, "finished", `${terminal.address} has finished`);
        if (terminal.status === "blocked") return hcError(1, "blocked", `${terminal.address} is blocked`);
        terminal.sent.push(positional[1] ?? "");
        const before = terminal.status;
        if (terminal.status) terminal.status = "working";
        return json({ started: true, status: before ?? "unknown", turn: terminal.sent.length - 1 });
      }
      case "read": {
        const terminal = this.terminal(parse(rest, false).positional[0] ?? "");
        if (!terminal) return hcError(3, "not_found", `no terminal "${rest[0]}"`);
        return result(0, terminal.screen ?? "");
      }
      case "kill": {
        const terminal = this.terminal(parse(rest, false).positional[0] ?? "");
        if (!terminal) return hcError(3, "not_found", `no terminal "${rest[0]}"`);
        terminal.state = "finished";
        return json({ address: terminal.address, reason: "killed", state: "finished" });
      }
      default:
        return result(2, "", `unexpected hc command: ${args.join(" ")}`);
    }
  }

  private applyChanges(): void {
    const now = this.now();
    for (const terminal of this.terminals) {
      while (terminal.changes.length > 0 && terminal.changes[0].at <= now) {
        const change = terminal.changes.shift()!;
        if (change.status !== undefined) terminal.status = change.status;
        if (change.finished) terminal.state = "finished";
      }
    }
  }
}
