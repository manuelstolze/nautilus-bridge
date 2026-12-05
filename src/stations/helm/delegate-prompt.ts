import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { logbookShellCommand, type Logbook, type LogbookDocumentName } from "../../shared/logbook.ts";
import { documentLink, hostTool, type HostTool } from "../../shared/remote.ts";
import type { ModuleLocation } from "../../shared/types.ts";
import type { DelegateOptions } from "./helm.ts";

export const DELEGATE_TEMPLATE_PATH = join(dirname(fileURLToPath(import.meta.url)), "delegate-prompt.md");

export type UnrecordedPaths = { spec: string; plan: string; tasks: string };

export type PromptInputs = {
  template: string;
  options: DelegateOptions;
  scope: string;
  logbook: ModuleLocation;
  unrecordedPaths: UnrecordedPaths | undefined;
  specBody: string | undefined;
  // Whether the watcher can find the merge request of the recorded branch.
  trackable: boolean;
  origin: string | undefined;
  resumeReview: Record<string, string> | undefined;
  hasConstitution: boolean;
};

// The values the delegation and resume prompts are filled with, before the
// claim. Every section must exist in the template, whichever one is used.
export function delegatePromptValues(inputs: PromptInputs): Record<string, string> {
  const { template, options, scope, origin } = inputs;
  // Without a recorded branch, the watcher cannot find the merge request,
  // so the change owner marks the change done by hand.
  const nextStep = options.unrecorded ? NOTHING_TO_MARK_DONE : inputs.trackable ? WATCHER_STEP : LOGBOOK_STATUS_STEP;
  const slug = options.changeId.split("/").at(-1)!;
  const specText = options.unrecorded ? readFileSync(inputs.unrecordedPaths!.spec, "utf8") : inputs.specBody!;
  const title = specificationTitle(specText, options.unrecorded ? slug : options.changeId);
  const promptValues: Record<string, string> = {
    branch: options.branch,
    base: options.base,
    change_id: options.unrecorded ? "" : options.changeId,
    scope,
    change_trailer:
      options.unrecorded || scope === options.changeId
        ? ""
        : `Every commit must include a \`Change: ${options.changeId}\` trailer after the \`Task:\` trailers, including when the target repository has its own commit rules.`,
    document_reading: documentReading(
      inputs.logbook,
      options.changeId,
      options.unrecorded ? inputs.unrecordedPaths : undefined,
    ),
    spec_reference: options.unrecorded
      ? `at \`${inputs.unrecordedPaths!.spec}\``
      : `with \`${logbookShellCommand(inputs.logbook, ["show", options.changeId, "--document", "spec"])}\``,
    finish: `. ${nextStep}`,
    title: options.unrecorded || title === options.changeId ? title : `${options.changeId}: ${title}`,
    review_command: options.unrecorded
      ? `bridge review ${options.changeId} --unrecorded --branch ${options.branch}`
      : `bridge review ${options.changeId}`,
  };
  const resumeReviewSection = templateSection(template, RESUME_REVIEW_HEADING);
  if (!resumeReviewSection) throw new Error(`prompt template has no content for '${RESUME_REVIEW_HEADING}'`);
  promptValues.resume_review = inputs.resumeReview ? fillTemplate(resumeReviewSection, inputs.resumeReview) : "";
  promptValues.review_label = fillTemplate(
    reviewLabelSection(template, options.review === true, origin, !options.unrecorded && origin !== undefined),
    promptValues,
  );
  promptValues.commits = fillTemplate(commitSection(template, !options.unrecorded), promptValues);
  // The links need the volume commit after the claim, so the check uses
  // placeholders and the links are filled after the claim.
  const placeholder = documentLinksSection(template, options.changeId, {
    spec: "<link>",
    plan: "<link>",
    tasks: "<link>",
  });
  promptValues.document_links = options.unrecorded ? "" : placeholder;
  promptValues.merge_request = fillTemplate(mergeRequestSection(template, origin), promptValues);
  promptValues.constitution = constitutionSection(template, inputs.hasConstitution);
  return promptValues;
}

export function renderPrompt(template: string, mode: "delegate" | "resume", values: Record<string, string>): string {
  const content = templateSection(template, PROMPT_HEADING);
  if (!content) throw new Error(`prompt template has no content for '${PROMPT_HEADING}'`);
  const heading = `${OPENING_HEADING}${mode}`;
  const opening = templateSection(template, heading);
  if (!opening) throw new Error(`prompt template has no content for '${heading}'`);
  const review = fillTemplate(reviewWarning(template, values.review_label !== ""), values);
  return fillTemplate(content, {
    ...values,
    opening: fillTemplate(opening, values),
    remaining: mode === "delegate" ? "the tasks" : "the remaining tasks",
    review,
  });
}

// The delegation and resume prompts share one body; only the opening and the
// tasks to implement differ.
const PROMPT_HEADING = "# Prompt";
const OPENING_HEADING = "# Opening: ";

const REVIEW_HEADING = "# Review";
const REVIEW_LABEL_HEADING = "# Review: label";
const REVIEW_LABEL_MR_HEADING = "# Merge request: review label";
const REVIEW_LABEL_HOST_HEADING = "# Merge request: review label: ";
const REVIEW_NO_REMOTE_HEADING = "# Merge request: review without remote";
const RESUME_REVIEW_HEADING = "# Resume: review";
const COMMITS_HEADING = "# Commits";
const UNRECORDED_COMMITS_HEADING = "# Commits: unrecorded";
const MERGE_REQUEST_HEADING = "# Merge request";
const MERGE_REQUEST_HOST_HEADING = "# Merge request: ";
const UNKNOWN_HOST_HEADING = "# Merge request: unknown host";
const CONSTITUTION_HEADING = "# Constitution";
const NO_REMOTE_HEADING = "# Merge request: no remote";
const DOCUMENT_LINKS_HEADING = "# Merge request: document links";
const NOTHING_TO_MARK_DONE = "Nothing to mark done: the change is unrecorded.";

const WATCHER_STEP =
  "After the merge, a running watcher marks the change done; without one, run `bridge watch --once`.";
const LOGBOOK_STATUS_STEP = "After the merge, mark the change done with the `logbook-status` skill.";

// How the agent reads the change documents: Logbook commands for a recorded
// change, absolute paths for an unrecorded one. The review prompt reuses it.
export function documentReading(
  logbook: ModuleLocation,
  changeId: string,
  unrecordedPaths?: { spec: string; plan: string; tasks: string },
): string {
  return unrecordedPaths
    ? `Read the specification \`${unrecordedPaths.spec}\`, plan \`${unrecordedPaths.plan}\`, and task list \`${unrecordedPaths.tasks}\` once.`
    : recordedDocumentInstructions(logbook, changeId);
}

function recordedDocumentInstructions(logbook: ModuleLocation, changeId: string): string {
  return [
    "Read the specification, plan, and task list once with these Logbook commands.",
    "",
    "```sh",
    ...(["spec", "plan", "tasks"] as const).map((document) =>
      logbookShellCommand(logbook, ["show", changeId, "--document", document]),
    ),
    "```",
  ].join("\n");
}

// The review section follows the prompt and is never sent as a prompt itself.
// It is the same for every harness type (ADR 0022). With --review it names
// the review label. Both sections must exist, whichever one is used.
function reviewWarning(template: string, labelled: boolean): string {
  const sections = [REVIEW_HEADING, REVIEW_LABEL_HEADING].map((heading) => {
    const content = templateSection(template, heading);
    if (!content) throw new Error(`prompt template has no content for '${heading}'`);
    return content;
  });
  return labelled ? sections[1] : sections[0];
}

// With --review, the merge request step adds the review label, which the
// watcher follows only for a recorded change with an `origin` remote; any
// other change gets a pointer to `bridge review`. Every section must exist.
function reviewLabelSection(template: string, review: boolean, origin: string | undefined, watched: boolean): string {
  const sections = [REVIEW_LABEL_MR_HEADING, REVIEW_NO_REMOTE_HEADING].map((heading) => {
    const content = templateSection(template, heading);
    if (!content) throw new Error(`prompt template has no content for '${heading}'`);
    return content;
  });
  const steps = hostSteps(template, REVIEW_LABEL_HOST_HEADING, origin);
  if (!review) return "";
  return watched ? sections[0].replace("{{host_steps}}", () => steps) : sections[1];
}

// The host-specific steps under a heading prefix: the `gh` section for a
// github.com origin, the `glab` section for any other host, and both in the
// unknown-host section for a remote of unknown form (ADR 0010). Every section
// must exist, whichever one is used. The steps keep their placeholders.
function hostSteps(template: string, prefix: string, origin: string | undefined): string {
  const tools: HostTool[] = ["gh", "glab"];
  const [gh, glab] = tools.map((tool) => {
    const heading = `${prefix}${tool}`;
    const content = templateSection(template, heading);
    if (!content) throw new Error(`prompt template has no content for '${heading}'`);
    return content;
  });
  const unknown = templateSection(template, UNKNOWN_HOST_HEADING);
  if (!unknown) throw new Error(`prompt template has no content for '${UNKNOWN_HOST_HEADING}'`);
  const tool = origin === undefined ? undefined : hostTool(origin);
  if (tool === "gh") return gh;
  if (tool === "glab") return glab;
  return unknown.replace("{{gh}}", () => gh).replace("{{glab}}", () => glab);
}

function commitSection(template: string, recorded: boolean): string {
  const sections = [COMMITS_HEADING, UNRECORDED_COMMITS_HEADING].map((heading) => {
    const content = templateSection(template, heading);
    if (!content) throw new Error(`prompt template has no content for '${heading}'`);
    return content;
  });
  return recorded ? sections[0] : sections[1];
}

// The merge request step depends on whether the target repository has an
// `origin` remote, and its commands on that remote's host. Every section must
// exist, whichever one is used.
export function mergeRequestSection(template: string, origin: string | undefined): string {
  const sections = [MERGE_REQUEST_HEADING, NO_REMOTE_HEADING].map((heading) => {
    const content = templateSection(template, heading);
    if (!content) throw new Error(`prompt template has no content for '${heading}'`);
    return content;
  });
  const steps = hostSteps(template, MERGE_REQUEST_HOST_HEADING, origin);
  return origin === undefined ? sections[1] : sections[0].replace("{{host_steps}}", () => steps);
}

// The `## Nautilus` section that links the approved documents at the end of
// the merge request body. The section must exist whether or not it is used.
function documentLinksSection(template: string, changeId: string, links: Record<LogbookDocumentName, string>): string {
  const content = templateSection(template, DOCUMENT_LINKS_HEADING);
  if (!content) throw new Error(`prompt template has no content for '${DOCUMENT_LINKS_HEADING}'`);
  return fillTemplate(content, {
    change_id: changeId,
    spec_link: links.spec,
    plan_link: links.plan,
    tasks_link: links.tasks,
  });
}

const NO_DOCUMENT_LINKS = "so the merge request has no document links";

// Reads the change again after its claim, so the links pin the volume commit
// that holds the claim (ADR 0009). An unrecorded change, a volume without a
// remote, and a Logbook without `remote_location` give no section and no
// warning; a remote of unknown form or a failed read gives a warning.
export async function documentLinks(
  logbook: Logbook,
  changeId: string,
  template: string,
): Promise<{ section: string; warning?: string; readWarnings: string[] }> {
  const shown = await logbook.show(changeId);
  const readWarnings = shown.warnings;
  if (!shown.ok)
    return { section: "", warning: `${shown.error.replace(/\.$/, "")}, ${NO_DOCUMENT_LINKS}.`, readWarnings };
  const location = shown.value.remoteLocation;
  if (!location) return { section: "", readWarnings };
  const link = (name: LogbookDocumentName) => documentLink(location.remote, location.commit, location.paths[name]);
  const spec = link("spec");
  const plan = link("plan");
  const tasks = link("tasks");
  if (!spec || !plan || !tasks) {
    return {
      section: "",
      warning: `The Logbook volume remote ${location.remote} has a form the Bridge cannot read, ${NO_DOCUMENT_LINKS}.`,
      readWarnings,
    };
  }
  return { section: documentLinksSection(template, changeId, { spec, plan, tasks }), readWarnings };
}

// The constitution instruction applies only when the target repository has a
// CONSTITUTION.md, in its checkout or at the base. The section must exist
// either way.
function constitutionSection(template: string, hasConstitution: boolean): string {
  const content = templateSection(template, CONSTITUTION_HEADING);
  if (!content) throw new Error(`prompt template has no content for '${CONSTITUTION_HEADING}'`);
  return hasConstitution ? content : "";
}

// A section runs from its heading line to the next `# ` heading.
export function templateSection(template: string, heading: string): string {
  const lines = template.split(/\r?\n/);
  const start = lines.findIndex((line) => line.trimEnd() === heading);
  if (start < 0) throw new Error(`prompt template is missing '${heading}'`);
  const next = lines.findIndex((line, index) => index > start && line.startsWith("# "));
  return lines
    .slice(start + 1, next < 0 ? lines.length : next)
    .join("\n")
    .trim();
}

// The merge request title is the specification's title. A document without a
// heading falls back to the given name.
function specificationTitle(text: string, fallback: string): string {
  const lines = text.split(/\r?\n/);
  let start = 0;
  if (lines[0]?.trim() === "---") start = lines.findIndex((line, index) => index > 0 && line.trim() === "---") + 1;
  let fenced = false;
  const headings: string[] = [];
  for (const line of lines.slice(start)) {
    if (/^\s*(```|~~~)/.test(line)) fenced = !fenced;
    else if (!fenced && line.startsWith("# ")) headings.push(line.slice(2).trim());
  }
  const title =
    headings.find((heading) => heading.startsWith("Specification:"))?.replace(/^Specification: */, "") ?? headings[0];
  return title?.trim() || fallback;
}

export function fillTemplate(content: string, values: Record<string, string>): string {
  return content.replace(/\{\{([a-z_]+)\}\}/g, (match, key: string) => {
    const value = values[key];
    if (value === undefined) throw new Error(`prompt template uses unknown value ${match}`);
    return value;
  });
}

export function oneLinePrompt(prompt: string): string {
  return prompt.replace(/\s+/g, " ").trim();
}

export function readDelegateTemplate(): string {
  try {
    return readFileSync(DELEGATE_TEMPLATE_PATH, "utf8");
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    throw new Error(`cannot read the prompt template ${DELEGATE_TEMPLATE_PATH}: ${reason}`, { cause: error });
  }
}
