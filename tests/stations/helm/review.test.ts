import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  REVIEW_TEMPLATE_PATH,
  renderReviewPrompt,
  reviewAxes,
  type ReviewPromptValues,
} from "../../../src/stations/helm/review.ts";

const TEMPLATE = readFileSync(REVIEW_TEMPLATE_PATH, "utf8");
const COMMIT = "a".repeat(40);
const MERGE_BASE = "c".repeat(40);

function values(axis: string, overrides: Partial<ReviewPromptValues> = {}): ReviewPromptValues {
  return {
    change: "NBR-0006",
    worktree_path: "/worktrees/feat-NBR-0006-sample",
    branch: "feat/NBR-0006-sample",
    base: "origin/main",
    commit: COMMIT,
    merge_base: MERGE_BASE,
    document_reading: "Read the specification, plan, and task list with these Logbook commands.",
    axis_file: `/tmp/nautilus-bridge/reviews/demo/NBR-0006/${COMMIT}/${axis}.md`,
    uncommitted_changes: false,
    ...overrides,
  };
}

test("the review axes are the template's Axis sections, Spec and Standards", () => {
  assert.deepEqual(reviewAxes(TEMPLATE), ["spec", "standards"]);
});

test("a third Axis section in the template yields a third axis", () => {
  const template = `${TEMPLATE}\n# Axis: security\n\nReview the diff against the security guide.\n`;
  assert.deepEqual(reviewAxes(template), ["spec", "standards", "security"]);
  assert.match(renderReviewPrompt(template, "security", values("security")), /security guide/);
});

test("the Spec prompt names the specification, plan, and task list and the plan deviation limits", () => {
  const prompt = renderReviewPrompt(TEMPLATE, "spec", values("spec"));
  assert.match(prompt, /approved specification, plan, and task list/);
  assert.match(prompt, /Read the specification, plan, and task list with these Logbook commands\./);
  assert.match(prompt, /requirements and scope stay the same, no dependency is added, and no rule or configuration that others rely on/);
  assert.match(prompt, /A departure from the plan within these limits is a note\. Anything else that does not match the specification, plan, or task list is a finding\./);
  assert.doesNotMatch(prompt, /CONTRIBUTING\.md/);
});

test("the Standards prompt names the repository's standards and no generic baseline", () => {
  const prompt = renderReviewPrompt(TEMPLATE, "standards", values("standards"));
  assert.match(prompt, /`CONSTITUTION\.md`/);
  assert.match(prompt, /`CONTRIBUTING\.md`/);
  assert.match(prompt, /Do not apply a generic baseline, code smell list, or personal preference/);
  assert.doesNotMatch(prompt, /plan deviation/i);
  assert.doesNotMatch(prompt, /long method|magic number|duplicat/i);
});

test("both prompts carry the read-only rule and name only their own axis file", () => {
  for (const axis of ["spec", "standards"]) {
    const prompt = renderReviewPrompt(TEMPLATE, axis, values(axis));
    assert.match(prompt, /Change no file in the worktree, commit nothing, and push nothing\./);
    assert.match(prompt, new RegExp(`The only file you may write is your axis file \`[^\`]*/${axis}\\.md\`\\.`));
    const other = axis === "spec" ? "standards" : "spec";
    assert.doesNotMatch(prompt, new RegExp(`/${other}\\.md`));
    assert.match(prompt, new RegExp(`axis: ${axis}`));
    assert.match(prompt, new RegExp(`commit: ${COMMIT}`));
  }
});

test("the prompt names the commit range and, with uncommitted changes, says they are not reviewed", () => {
  const clean = renderReviewPrompt(TEMPLATE, "spec", values("spec"));
  assert.match(clean, new RegExp(`diff ${MERGE_BASE} ${COMMIT}`));
  assert.doesNotMatch(clean, /uncommitted changes/);
  const dirty = renderReviewPrompt(TEMPLATE, "spec", values("spec", { uncommitted_changes: true }));
  assert.match(dirty, /The worktree has uncommitted changes\. Do not review them\./);
});

test("an axis without a section is refused", () => {
  assert.throws(() => renderReviewPrompt(TEMPLATE, "security", values("security")), /no section for axis 'security'/);
});
