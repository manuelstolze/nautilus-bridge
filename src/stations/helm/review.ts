import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { fillTemplate, templateSection } from "./helm.ts";

// `bridge review` starts an advisory review of a delegated change: one
// review agent per review axis, each in a fresh session in its own Herdr tab
// in the change's worktree (ADR 0023). It reads the change, finds the
// worktree, prepares the report folder, and sends each agent its axis
// prompt. It never claims, writes the Logbook, or touches a merge request.

export const REVIEW_TEMPLATE_PATH = join(dirname(fileURLToPath(import.meta.url)), "review-prompt.md");

const PROMPT_HEADING = "# Prompt";
const UNCOMMITTED_HEADING = "# Uncommitted changes";
const AXIS_HEADING = "# Axis: ";

// The review axes, in template order: one `# Axis: <name>` section each. A
// new axis is one more section, and its agent writes one more file.
export function reviewAxes(template: string): string[] {
  return template.split(/\r?\n/)
    .filter((line) => line.startsWith(AXIS_HEADING))
    .map((line) => line.slice(AXIS_HEADING.length).trim());
}

export type ReviewPromptValues = {
  change: string;
  worktree_path: string;
  branch: string;
  base: string;
  commit: string;
  merge_base: string;
  document_reading: string;
  axis_file: string;
  uncommitted_changes: boolean;
};

function axisTitle(axis: string): string {
  return `${axis.charAt(0).toUpperCase()}${axis.slice(1)}`;
}

// The prompt of one axis: the shared part with that axis's section.
export function renderReviewPrompt(template: string, axis: string, values: ReviewPromptValues): string {
  if (!reviewAxes(template).includes(axis)) throw new Error(`review prompt template has no section for axis '${axis}'`);
  const shared = templateSection(template, PROMPT_HEADING);
  if (!shared) throw new Error(`review prompt template has no content for '${PROMPT_HEADING}'`);
  const uncommitted = templateSection(template, UNCOMMITTED_HEADING);
  if (!uncommitted) throw new Error(`review prompt template has no content for '${UNCOMMITTED_HEADING}'`);
  const instructions = templateSection(template, `${AXIS_HEADING}${axis}`);
  if (!instructions) throw new Error(`review prompt template has no content for '${AXIS_HEADING}${axis}'`);
  const { uncommitted_changes: hasUncommitted, ...rest } = values;
  return fillTemplate(shared, {
    ...rest,
    axis,
    axis_title: axisTitle(axis),
    uncommitted: hasUncommitted ? uncommitted : "",
    axis_instructions: instructions,
  });
}
