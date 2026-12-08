import { booleanOption, parseCommandArguments, stringOption, type ParsedOptions } from "../../shared/arguments.ts";
import { bridgeCommand } from "../../shared/commands.ts";
import type { Backend } from "../helm/backend.ts";
import { DEFAULT_WATCH_SETTINGS } from "../../shared/settings.ts";
import type { WatchLogOptions } from "./watch-log.ts";

// The arguments of `bridge watch` and its help.

export const DEFAULT_INTERVAL_SECONDS = DEFAULT_WATCH_SETTINGS.interval;
export const MINIMUM_INTERVAL_SECONDS = 60;
export const DEFAULT_MAX_AGENTS = DEFAULT_WATCH_SETTINGS.maxAgents;
export const DEFAULT_MAX_REVIEWS = DEFAULT_WATCH_SETTINGS.maxReviews;

export function usage(): string {
  return [
    "Usage: bridge watch [--backend <hc|herdr>] [--poll-now]",
    "       bridge watch --once",
    "       bridge watch --pause | --resume | --stop",
    "       bridge watch --status [--json]",
    "       bridge watch --log [--date <YYYY-MM-DD> | --follow] [--json]",
    "",
    "Runs in the foreground, in a Herdr TUI pane or a herdr-core terminal, until it is",
    "interrupted. On every poll it",
    "refreshes approved changes claimed by this machine or with no claim, and marks a change",
    "done when its merge request is merged and its plan and task list are approved.",
    "On the machine that holds a done change's worktree, it removes the Herdr workspace or",
    "ends the hc terminals, and removes the worktree and the local branch, unless they hold",
    "uncommitted or unpushed work. A change is cleaned up on the backend that started it.",
    "On herdr-core it never runs herdr: it removes the worktree with Git, keeps the",
    "repository space, and makes sure herdr-app has that space before each delegation.",
    "It skips changes in repositories Charts does not list during cleanup and delegation.",
    "Both steps log the skip once; delegation does not claim the change.",
    "Then it claims ready queued changes for this machine and delegates them, oldest task",
    "list approval first, while the machine holds fewer changes than its saved limit.",
    "A delegation that fails after its claim keeps the claim and is not tried again.",
    "A temporary failure, such as a host outage or a failed Logbook write, is retried for",
    "its change or host with backoff, from one interval up to 15 minutes, while the other",
    "changes go on. A missing login and other errors the change owner must fix stop it.",
    "The machine name is NAUTILUS_MACHINE, else the lowercased host name.",
    "It needs the Logbook, herdr or hc, and at least one of gh and glab logged in; it skips changes",
    "on the host of a missing one. One watcher runs per machine.",
    "Each event is one line in the pane and one JSON record in a daily watch-YYYY-MM-DD.jsonl",
    "file under ${XDG_STATE_HOME:-~/.local/state}/nautilus-bridge/; it keeps 14 UTC days.",
    "",
    "With --once, it runs the refresh of one poll and stops, without delegation or",
    "stale-claim checks. It does not need herdr or hc to start. Outside both, it asks hc",
    "first and herdr only when hc does not answer. It cleans up only when it takes the",
    "lock and herdr or hc answers, and holds the lock only while it cleans up; next to a",
    "running watcher it refreshes and leaves the cleanup to that watcher. It does not",
    "retry: it finishes the other changes and exits with code 4 when any change failed.",
    "",
    "--status, --stop, --pause, and --resume need no Herdr, Logbook, Charts, gh, or glab.",
    "--status prints watcher on or off, then delegation on or paused. --stop sends SIGTERM",
    "to this machine's running watcher, wherever it was started, and waits up to 10",
    "seconds until it has exited; with no watcher running it succeeds.",
    "",
    "--log prints today's daily file as the lines the watcher prints, or with --json the",
    "stored JSON records unchanged. --date prints a kept earlier UTC day; --follow keeps",
    "printing new events, also past UTC midnight, until it is interrupted. A broken line",
    "prints as <unreadable line N>. It needs no lock, Herdr, Logbook, Charts, gh, or glab.",
    "",
    "Options:",
    "  Watcher settings are changed with bridge settings.",
    "  --backend <hc|herdr>   Run the watcher with this backend.",
    "  --once                Run one poll without delegation, then stop.",
    "  --pause               Pause this machine's queued delegation.",
    "  --resume              Resume this machine's queued delegation.",
    "  --status              Show whether this machine's watcher runs and delegation is paused.",
    "  --json                With --status, print one JSON object; with --log, the stored records.",
    "  --stop                Stop this machine's running watcher and wait until it has exited.",
    "  --poll-now            Ask this machine's running watcher to poll at once.",
    "  --log                 Print today's watcher log.",
    "  --date <YYYY-MM-DD>   With --log, print this kept UTC day.",
    "  --follow              With --log, keep printing new events until interrupted.",
    "  -h, --help            Show this help.",
  ].join("\n");
}

export type WatchArguments = {
  interval: number;
  maxAgents: number;
  maxReviews: number;
  once: boolean;
  backend?: Backend | undefined;
};
export type WatchToggle = { toggle: "pause" | "resume" | "status" | "stop" | "poll-now"; json: boolean };
const TOGGLES = {
  "--pause": "pause",
  "--resume": "resume",
  "--status": "status",
  "--stop": "stop",
  "--poll-now": "poll-now",
} as const;
const JSON_ONLY_WITH_STATUS = "--json can only be used with --status or --log";

export function parseArguments(
  args: string[],
): WatchArguments | WatchToggle | { log: WatchLogOptions } | { help: true } | { error: string } {
  const parsed = parseCommandArguments(bridgeCommand("watch"), args);
  if (!parsed.ok) {
    const removed = /unknown option: --(interval|max-agents|max-reviews)/.exec(parsed.message);
    return { error: removed ? `--${removed[1]} was removed; set it with bridge settings.` : parsed.message };
  }
  if (parsed.help) return { help: true };
  const { options } = parsed;
  if (booleanOption(options, "log")) return logArguments(options);
  if (Object.hasOwn(options, "date") || booleanOption(options, "follow"))
    return { error: "--date and --follow can only be used with --log" };
  const toggle = args.find((argument): argument is keyof typeof TOGGLES => Object.hasOwn(TOGGLES, argument));
  const json = booleanOption(options, "json");
  if (toggle) {
    const others = Object.keys(options).filter((name) => `--${name}` !== toggle);
    if (others.length === 1 && json) {
      if (toggle === "--status") return { toggle: "status", json };
      return { error: JSON_ONLY_WITH_STATUS };
    }
    if (others.length > 0) return { error: `${toggle} cannot be combined with any other option` };
    return { toggle: TOGGLES[toggle], json: false };
  }
  if (json) return { error: JSON_ONLY_WITH_STATUS };
  const once = booleanOption(options, "once");
  const backend = stringOption(options, "backend");
  return {
    interval: DEFAULT_INTERVAL_SECONDS,
    maxAgents: DEFAULT_MAX_AGENTS,
    maxReviews: DEFAULT_MAX_REVIEWS,
    once,
    backend: backend === "hc" || backend === "herdr" ? backend : undefined,
  };
}

// --log takes only --date, --follow, and --json; --date and --follow
// exclude each other, and --date must name a real calendar day.
function logArguments(options: ParsedOptions): { log: WatchLogOptions } | { error: string } {
  if (Object.keys(options).some((name) => !["log", "date", "follow", "json"].includes(name)))
    return { error: "--log takes only --date, --follow, and --json" };
  const date = stringOption(options, "date");
  const follow = booleanOption(options, "follow");
  if (date !== undefined && !validDay(date)) return { error: "--date needs a UTC day as YYYY-MM-DD" };
  if (date !== undefined && follow) return { error: "--date and --follow cannot be combined" };
  return { log: { follow, json: booleanOption(options, "json"), ...(date !== undefined ? { date } : {}) } };
}

function validDay(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}
