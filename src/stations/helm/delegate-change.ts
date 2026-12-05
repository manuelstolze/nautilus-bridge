import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { readFrontmatter } from "../../shared/frontmatter.ts";
import type { Change } from "../../shared/logbook.ts";
import { machineName } from "../../shared/machine.ts";
import { isDirectory } from "../../shared/modules.ts";
import { pathIsWithin, unsafeUnrecordedPath } from "../../shared/paths.ts";
import { blockedMessage, blockingPrerequisites } from "../../shared/prerequisites.ts";
import { latestReview } from "../../shared/review-report.ts";
import type { ModuleDiscovery } from "../../shared/types.ts";
import { addWarnings, forward, stop, type Report } from "./delegate-report.ts";
import type { UnrecordedPaths } from "./delegate-prompt.ts";
import { HARNESS_TYPE_NAMES, isHarnessType } from "./harness-types.ts";
import type { DelegateOptions, Dependencies } from "./helm.ts";

// What a delegation reads of its change before anything else: an unrecorded
// change's approved files, or a recorded change, its approval, prerequisites,
// and specification. A recorded harness type replaces the default one.
export type DelegatedChange = {
  repositoryId: string;
  recordedChange: Change | undefined;
  machine: string;
  recordedSpecBody: string | undefined;
  unrecordedPaths: UnrecordedPaths | undefined;
};

// Reads the change, or returns the report that stops the delegation.
export async function readDelegatedChange(
  options: DelegateOptions,
  dependencies: Dependencies,
  modules: ModuleDiscovery,
  baseDetails: Partial<Report>,
): Promise<DelegatedChange | Report> {
  let repositoryId: string;
  let recordedChange: Change | undefined;
  let machine = "";
  let recordedSpecBody: string | undefined;
  let unrecordedPaths: UnrecordedPaths | undefined;
  if (options.unrecorded) {
    const temporaryRoot = resolve(dependencies.temporaryDirectory ?? tmpdir(), "nautilus-bridge");
    repositoryId = options.changeId.split("/")[0];
    const changePath = resolve(temporaryRoot, options.changeId);
    if (!pathIsWithin(temporaryRoot, changePath)) {
      return stop("refused", "The unrecorded change path is outside the temporary folder.", baseDetails);
    }
    if (!isDirectory(changePath)) {
      return stop(
        "unrecorded-change-not-found",
        `The unrecorded change was not found at ${changePath}. Unrecorded changes do not survive a restart.`,
        baseDetails,
      );
    }
    const unsafe = unsafeUnrecordedPath(temporaryRoot, changePath);
    if (unsafe) {
      return stop("refused", `The unrecorded change folder is not safe to read: ${unsafe}.`, baseDetails);
    }
    unrecordedPaths = {
      spec: join(changePath, "spec.md"),
      plan: join(changePath, "plan.md"),
      tasks: join(changePath, "tasks.md"),
    };
    for (const name of ["spec", "plan", "tasks"] as const) {
      if (readFrontmatter(unrecordedPaths[name])?.status !== "approved") {
        return stop("not-approved", `${name}.md must be approved before delegation.`, {
          ...baseDetails,
          documents: [name],
        });
      }
    }
  } else {
    if (!modules.logbook.available) {
      return stop(
        "logbook-unavailable",
        "Logbook is required but was not found. Its command is not available on PATH or through NAUTILUS_LOGBOOK. For an unrecorded change, pass --unrecorded.",
        baseDetails,
      );
    }

    // A failed read stops here, so a resume never falls back to Pi in place
    // of the recorded harness type.
    const showResult = await dependencies.logbook.show(options.changeId);
    addWarnings(baseDetails, showResult.warnings);
    if (!showResult.ok)
      return forward(
        showResult.failure?.code ?? "external",
        `${showResult.error.replace(/\.$/, "")}. Nothing was delegated.`,
        { ...baseDetails, ...showResult.failure?.details },
      );
    const change = showResult.value;
    if (!options.harnessTypeGiven && change.harnessType !== null) {
      if (!isHarnessType(change.harnessType)) {
        return stop(
          "usage",
          `The recorded harness type '${change.harnessType}' is not one of: ${HARNESS_TYPE_NAMES.join(", ")}. Pass --harness-type. Nothing was delegated.`,
          baseDetails,
        );
      }
      options.harnessType = change.harnessType;
      baseDetails.agent = change.harnessType;
    }
    repositoryId = change.repository.trim();
    for (const name of ["spec", "plan", "tasks"] as const) {
      if (change.documents[name] !== "approved") {
        return stop("not-approved", `${name}.md must be approved before delegation.`, {
          ...baseDetails,
          documents: [name],
        });
      }
    }
    const blockedBy = blockingPrerequisites(change.prerequisites);
    if (blockedBy.length > 0) {
      return stop("prerequisites-open", blockedMessage(options.changeId, blockedBy), {
        ...baseDetails,
        blocked_by: blockedBy,
      });
    }
    const name = machineName(dependencies.environment, dependencies.hostname);
    if (!name.ok) return stop("usage", name.error, baseDetails);
    machine = name.name;
    const specification = await dependencies.logbook.document(options.changeId, "spec");
    addWarnings(baseDetails, specification.warnings);
    if (!specification.ok)
      return forward(specification.failure?.code ?? "external", specification.error, {
        ...baseDetails,
        ...specification.failure?.details,
      });
    if (specification.value.status !== "approved") {
      return stop("not-approved", "spec.md must be approved before delegation.", {
        ...baseDetails,
        documents: ["spec"],
      });
    }
    recordedSpecBody = specification.value.body;
    recordedChange = change;
  }
  return { repositoryId, recordedChange, machine, recordedSpecBody, unrecordedPaths };
}

// The latest review report of a change, for --with-review: no report, or an
// incomplete one, stops the delegation before the claim.
export function latestReviewValues(
  changeId: string,
  unrecorded: boolean,
  repositoryId: string,
  dependencies: Pick<Dependencies, "temporaryDirectory">,
  baseDetails: Partial<Report>,
): { ok: true; values: Record<string, string> } | { ok: false; report: Report } {
  const changeKey = unrecorded ? changeId.split("/")[1] : changeId;
  const latest = latestReview(dependencies.temporaryDirectory ?? tmpdir(), repositoryId, changeKey);
  if (!latest) {
    const message = `${changeId} has no review report on this machine. Start one with bridge review, or resume without --with-review. Nothing was delegated.`;
    return { ok: false, report: stop("review-missing", message, baseDetails) };
  }
  if (latest.verdict === "incomplete") {
    const message = `The latest review of ${changeId}, of commit ${latest.record.commit}, is incomplete: ${latest.folder}. Nothing was delegated.`;
    return { ok: false, report: stop("review-missing", message, { ...baseDetails, report: latest.folder }) };
  }
  return {
    ok: true,
    values: {
      review_commit: latest.record.commit,
      review_verdict: latest.verdict,
      review_files: latest.axes.map((axis) => `\`${axis.path}\``).join(", "),
    },
  };
}
