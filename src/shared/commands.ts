import { describeCommandEvents } from "./command-log.ts";
import { jsonObject, noArguments, type BridgeCommand } from "./command-schema.ts";
import { SETUP_COMMANDS } from "./commands-setup.ts";
import { HARNESS_TYPE_NAMES } from "./harness-names.ts";
import { describeEvents } from "./watch-events.ts";

export type { BridgeCommand } from "./command-schema.ts";

export const BRIDGE_COMMANDS: BridgeCommand[] = [
  {
    name: "view",
    usage: ["[--no-watch]"],
    summary:
      'Shows recorded and unrecorded changes in a terminal viewer that writes nothing itself; its settings screen, opened with ",", changes this machine\'s watcher settings with Enter and resets one with r, each through bridge settings.',
    arguments: noArguments,
    options: jsonObject({
      "no-watch": { type: "boolean", description: "do not start a watcher" },
    }),
    output: {
      type: "object",
      fields: {
        error:
          "the view prints nothing on standard output and takes no --json; an error's message goes to standard error",
      },
    },
    errors: [
      "usage",
      "refused",
      "external",
      "logbook-unavailable",
      "module-version-unsupported",
      "unsupported-runtime",
    ],
  },
  {
    name: "watch",
    usage: [
      "[--backend <hc|herdr>] [--poll-now]",
      "--once",
      "--pause",
      "--resume",
      "--status [--json]",
      "--stop",
      "--log [--date <YYYY-MM-DD> | --follow] [--json]",
    ],
    summary: "Runs the watcher in the foreground and checks queued changes.",
    arguments: noArguments,
    options: jsonObject({
      "poll-now": { type: "boolean", description: "ask the running watcher to start a poll now" },
      backend: { type: "string", enum: ["hc", "herdr"], description: "backend for the watcher" },
      once: { type: "boolean", description: "run one poll without delegation" },
      pause: { type: "boolean", description: "pause this machine's queued delegation" },
      resume: { type: "boolean", description: "resume this machine's queued delegation" },
      status: { type: "boolean", description: "show whether this machine's watcher runs and its delegation is paused" },
      json: {
        type: "boolean",
        description: "with --status, print the status as JSON; with --log, print the stored JSON records unchanged",
      },
      stop: {
        type: "boolean",
        description: "stop this machine's running watcher, wherever it was started, and wait until it has exited",
      },
      log: { type: "boolean", description: "print today's watcher log as readable lines" },
      date: {
        type: "string",
        pattern: "^[0-9]{4}-[0-9]{2}-[0-9]{2}$",
        description: "with --log, print this kept UTC day instead of today",
      },
      follow: {
        type: "boolean",
        description: "with --log, keep printing new events, also past UTC midnight, until interrupted",
      },
    }),
    output: {
      type: "object",
      fields: {
        watcher_running: "with --status --json: whether a live watcher holds this machine's lock",
        delegation_paused:
          "with --status --json: whether this machine's queued delegation is paused; an unreadable or invalid pause file counts as paused",
        delegation_paused_since:
          "with --status --json: the ISO time the pause began, or null when not paused or unknown",
        agents_held: "with --status --json: the number of open changes this machine holds, or null if not available",
        max_agents: "with --status --json: the current maximum number of held changes",
        reviews_running: "with --status --json: the number of running reviews, or null if not available",
        max_reviews: "with --status --json: the current maximum number of running reviews",
        interval: "with --status --json: the current poll interval in seconds",
        delegate_untargeted:
          "with --status --json: whether this machine's watcher delegates queued changes that have no target machine",
        warnings: "with --status --json: why the pause or watcher state could not be read",
      },
    },
    events: describeEvents(),
    errors: [
      "usage",
      "refused",
      "external",
      "not-in-herdr",
      "logbook-unavailable",
      "module-version-unsupported",
      "unsupported-runtime",
    ],
  },
  {
    name: "delegate",
    usage: [
      "<change-id> --branch <branch> --base <ref> [options]",
      "<repository-id>/<slug> --unrecorded --branch <branch> --base <ref> [options]",
    ],
    summary: "Sends an approved change to an agent in a Herdr TUI or herdr-core worktree.",
    arguments: {
      type: "array",
      prefixItems: [
        {
          type: "string",
          title: "change-id",
          description: "a recorded change ID or an unrecorded <repository-id>/<slug>",
          pattern: "^(?:[A-Z][A-Z0-9]{2,4}-[0-9]{4}|[a-z0-9]+(?:-[a-z0-9]+)*/[a-z0-9]+(?:-[a-z0-9]+)*)$",
        },
      ],
      items: false,
      minItems: 1,
      maxItems: 1,
    },
    options: jsonObject(
      {
        branch: { type: "string", description: "the implementation branch" },
        base: { type: "string", description: "the target branch or ref" },
        "repo-path": { type: "string", description: "local path to the target repository" },
        "harness-type": { type: "string", enum: [...HARNESS_TYPE_NAMES], description: "agent harness" },
        resume: { type: "boolean", description: "resume an existing worktree" },
        model: { type: "string", description: "harness model from this machine's published list" },
        review: { type: "boolean", description: "have the agent add the nautilus-review label to the merge request" },
        "with-review": {
          type: "boolean",
          description: "with resume, give the agent the change's latest review report",
        },
        timeout: { type: "integer", minimum: 1, description: "seconds to wait for an agent" },
        unrecorded: { type: "boolean", description: "read an unrecorded change from the temporary folder" },
        backend: {
          type: "string",
          enum: ["hc", "herdr"],
          description: "delegate on this backend instead of the detected one, from any process",
        },
        json: { type: "boolean", description: "print the result as JSON" },
      },
      ["branch", "base"],
    ),
    output: {
      type: "object",
      fields: {
        ok: "whether the delegation prompt was sent",
        outcome: "delegated or resumed",
        message: "the result message",
        change: "the change ID",
        workspace: "the Herdr workspace ID, on Herdr TUI only",
        worktree: "the worktree path",
        branch: "the implementation branch",
        base: "the branch used as the base",
        agent: "the agent harness",
        agent_status: "the agent status after sending the prompt",
        trusted_repository: "the main checkout whose Claude or Copilot trust this run recorded, when the setting is on",
        trust_warning: "why Claude's trust could not be recorded, when the setting is on",
        warnings: "non-blocking warnings",
      },
    },
    events: describeCommandEvents(),
    errors: [
      "usage",
      "not-found",
      "volume-not-found",
      "change-not-found",
      "unrecorded-change-not-found",
      "refused",
      "not-approved",
      "prerequisites-open",
      "branch-mismatch",
      "worktree-exists",
      "ticket-mismatch",
      "external",
      "logbook-unavailable",
      "module-version-unsupported",
      "repository-unavailable",
      "not-in-herdr",
      "unsupported-runtime",
      "claim-held",
      "claim-raced",
      "push-rejected",
      "invalid-document",
      "approval-order",
      "remote-unreachable",
      "review-missing",
    ],
  },
  {
    name: "review",
    usage: ["<change-id> [options]", "<repository-id>/<slug> --unrecorded --branch <branch> [options]"],
    summary: "Starts an advisory review of a delegated change in its Herdr TUI or herdr-core worktree.",
    arguments: {
      type: "array",
      prefixItems: [
        {
          type: "string",
          title: "change-id",
          description: "a recorded change ID or an unrecorded <repository-id>/<slug>",
          pattern: "^(?:[A-Z][A-Z0-9]{2,4}-[0-9]{4}|[a-z0-9]+(?:-[a-z0-9]+)*/[a-z0-9]+(?:-[a-z0-9]+)*)$",
        },
      ],
      items: false,
      minItems: 1,
      maxItems: 1,
    },
    options: jsonObject({
      branch: { type: "string", description: "the change's branch when none is recorded" },
      base: { type: "string", description: "the base to compare with" },
      "repo-path": { type: "string", description: "local path to the target repository" },
      "harness-type": { type: "string", enum: [...HARNESS_TYPE_NAMES], description: "harness for the review agents" },
      unrecorded: { type: "boolean", description: "read an unrecorded change from the temporary folder" },
      json: { type: "boolean", description: "print the result as JSON" },
    }),
    output: {
      type: "object",
      fields: {
        ok: "whether every review agent received its prompt",
        message: "the result message",
        change: "the change ID",
        repository: "the repository ID",
        worktree: "the worktree path",
        workspace: "the Herdr workspace ID, on Herdr TUI only",
        branch: "the reviewed branch",
        base: "the base the branch is compared with",
        commit: "the reviewed head commit",
        merge_base: "the merge base of the commit and the base",
        uncommitted_changes: "whether the worktree had uncommitted changes, which are not reviewed",
        report: "the review report folder",
        tabs: "each review axis with its tab, pane, harness type, status, axis file, and outcome",
        trusted_repository:
          "the main checkout whose Claude or Copilot trust this review recorded, when the setting is on",
        trusted_in: "the harnesses whose trust this review recorded: Claude, Copilot, or both",
        warnings: "non-blocking warnings",
      },
    },
    events: describeCommandEvents(),
    errors: [
      "usage",
      "not-found",
      "volume-not-found",
      "change-not-found",
      "unrecorded-change-not-found",
      "refused",
      "branch-mismatch",
      "external",
      "logbook-unavailable",
      "module-version-unsupported",
      "repository-unavailable",
      "not-in-herdr",
      "unsupported-runtime",
      "unauthenticated",
      "remote-unreachable",
      "worktree-missing",
    ],
  },
  {
    name: "prepare",
    usage: ["<repository> [--unrecorded] [--repo-path <path>] [--json]"],
    summary: "Resolves a repository and reports the facts needed to specify a change.",
    arguments: {
      type: "array",
      prefixItems: [
        {
          type: "string",
          title: "repository",
          description: "a repository ID, name, or local path",
        },
      ],
      items: false,
      minItems: 1,
      maxItems: 1,
    },
    options: jsonObject({
      unrecorded: { type: "boolean", description: "skip repository key and Logbook checks" },
      "repo-path": { type: "string", description: "local path to use when Charts has no usable path" },
      json: { type: "boolean", description: "print the result as JSON" },
    }),
    output: {
      type: "object",
      fields: {
        repository:
          "the resolved repository ID, name, key from its Logbook key record, local path, and ticket key, or null",
        candidates: "repository IDs and names to choose from",
        volume: "the selected Logbook volume or null; omitted for unrecorded changes",
        instructions: "paths to existing instruction files, or null when a file is absent",
        logbook_check: "Logbook warnings; omitted for unrecorded changes or when Logbook is unavailable",
        needs_owner: "items that need a change owner, each with a code, message, and details",
      },
    },
    events: describeCommandEvents(),
    errors: ["usage", "external", "module-version-unsupported"],
  },
  {
    name: "specify",
    usage: [`<repository-id> --readiness [--harness-type <${HARNESS_TYPE_NAMES.join("|")}>] [--json]`],
    summary:
      "Opens an agent session that specifies a change with bridge-specify; --readiness asks it to make the repository agent-ready.",
    arguments: {
      type: "array",
      prefixItems: [
        {
          type: "string",
          title: "repository-id",
          description: "a repository ID that Charts lists",
        },
      ],
      items: false,
      minItems: 1,
      maxItems: 1,
    },
    options: jsonObject(
      {
        readiness: { type: "boolean", description: "ask the session to make the repository agent-ready; required" },
        "harness-type": {
          type: "string",
          enum: [...HARNESS_TYPE_NAMES],
          description: "harness for the session (default: claude)",
        },
        json: { type: "boolean", description: "print the result as JSON" },
      },
      ["readiness"],
    ),
    output: {
      type: "object",
      fields: {
        repository: "the repository ID",
        backend: "hc or herdr",
        harness_type: "the session's harness",
        space: "the herdr-app space on herdr-core, or the Herdr TUI workspace ID",
      },
    },
    events: describeCommandEvents(),
    errors: [
      "usage",
      "unknown-repository",
      "repository-unavailable",
      "deck-missing",
      "external",
      "not-in-herdr",
      "unsupported-runtime",
    ],
  },
  ...SETUP_COMMANDS,
];

// The command's entry in BRIDGE_COMMANDS, for the argument parser.
export function bridgeCommand(name: string): BridgeCommand {
  const command = BRIDGE_COMMANDS.find((item) => item.name === name);
  if (!command) throw new Error(`BRIDGE_COMMANDS has no ${name} command`);
  return command;
}
