import type { Logbook } from "../../shared/logbook.ts";
import type { Environment, ModuleDiscovery, Runner } from "../../shared/types.ts";
import type { ReviewTabs } from "./agent-pane.ts";
import { detectBackend, type Backend } from "./backend.ts";
import { review, reviewTabsFor, type ReviewReport } from "./review.ts";
import { REVIEW_TEMPLATE_PATH } from "./review-prompt.ts";

// What the watcher asks `review` to do for a change it holds.
export type WatcherReviewRequest = { changeId: string; repoPath: string; commit: string };
export type WatcherReviewContext = {
  runner: Runner;
  environment: Environment;
  homeDirectory: string;
  temporaryDirectory: string;
  templatePath?: string;
  template?: string | undefined;
  reviewTabs?: ReviewTabs;
  backend?: Backend;
  modules?: ModuleDiscovery | undefined;
};

// Starts a review of a recorded change for the watcher, as `bridge review`
// would, with the merge request's head commit and the watcher as starter.
export async function reviewForWatcher(
  request: WatcherReviewRequest,
  logbook: Logbook,
  context: WatcherReviewContext,
): Promise<ReviewReport> {
  return review(
    {
      changeId: request.changeId,
      unrecorded: false,
      repoPath: request.repoPath,
      json: false,
      startedBy: "watcher",
      commit: request.commit,
    },
    {
      runner: context.runner,
      environment: context.environment,
      homeDirectory: context.homeDirectory,
      templatePath: context.templatePath ?? REVIEW_TEMPLATE_PATH,
      template: context.template,
      temporaryDirectory: context.temporaryDirectory,
      logbook,
      modules: context.modules,
      backend: context.backend,
      reviewTabs:
        context.reviewTabs ?? reviewTabsFor(context.backend ?? detectBackend(context.environment), context.runner),
    },
  );
}
