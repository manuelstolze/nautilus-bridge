import { tmpdir } from "node:os";
import type { Logbook } from "../../shared/logbook.ts";
import type { Environment, Runner } from "../../shared/types.ts";
import type { AgentPane, Runtime } from "./agent-pane.ts";
import { detectBackend, type Backend } from "./backend.ts";
import { DELEGATE_TEMPLATE_PATH } from "./delegate-prompt.ts";
import { stop, type Report } from "./delegate-report.ts";
import { HARNESS_TYPE_NAMES, isHarnessType } from "./harness-types.ts";
import { agentPaneFor, DEFAULT_TIMEOUT_MS, delegate, realRuntime } from "./helm.ts";

// What the watcher asks `delegate` to do for a change it has claimed.
export type QueuedRequest = {
  changeId: string;
  branch: string;
  base: string;
  harnessType: string;
  repoPath: string;
  model?: string;
  review?: boolean;
  repositorySpaceChecked?: boolean;
  harnessChecked?: boolean;
  harnessProgram?: string;
};
export type QueuedContext = {
  runner: Runner;
  environment: Environment;
  homeDirectory: string;
  runtime?: Runtime;
  templatePath?: string;
  template?: string | undefined;
  agentPane?: AgentPane;
  backend?: Backend;
  hostname?: () => string;
};

// Delegates a change the watcher has claimed, as `bridge delegate` would with
// the recorded branch and harness type. It never resumes.
export async function delegateQueued(
  request: QueuedRequest,
  logbook: Logbook,
  context: QueuedContext,
): Promise<Report & { code?: string | undefined; claimed: boolean }> {
  if (!isHarnessType(request.harnessType)) {
    const report = stop(
      "usage",
      `the recorded harness type '${request.harnessType}' is not one of: ${HARNESS_TYPE_NAMES.join(", ")}.`,
      {
        change: request.changeId,
        claimed: false,
      },
    );
    return { ...report, code: report.error?.code, claimed: false };
  }
  const runtime = context.runtime ?? realRuntime;
  const report = await delegate(
    {
      changeId: request.changeId,
      branch: request.branch,
      base: request.base,
      repoPath: request.repoPath,
      repositorySpaceChecked: request.repositorySpaceChecked,
      harnessChecked: request.harnessChecked,
      harnessProgram: request.harnessProgram,
      harnessType: request.harnessType,
      harnessTypeGiven: true,
      model: request.model,
      review: request.review,
      resume: false,
      timeoutMs: DEFAULT_TIMEOUT_MS,
      json: false,
    },
    {
      runner: context.runner,
      environment: context.environment,
      homeDirectory: context.homeDirectory,
      templatePath: context.templatePath ?? DELEGATE_TEMPLATE_PATH,
      template: context.template,
      runtime,
      temporaryDirectory: tmpdir(),
      logbook,
      backend: context.backend,
      agentPane:
        context.agentPane ??
        agentPaneFor(context.backend ?? detectBackend(context.environment), context.runner, runtime),
      hostname: context.hostname,
    },
  );
  return {
    ...report,
    ...(report.error ? { code: report.error.code } : {}),
    claimed: report.claimed === true,
  };
}
