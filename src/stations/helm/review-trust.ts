import type { Runner } from "../../shared/types.ts";
import { trustBeforeClaude, type ClaudeTrust } from "./claude-trust.ts";
import { trustBeforeCopilot, type CopilotTrust } from "./copilot-trust.ts";
import type { HarnessType } from "./harness-types.ts";

// The trust step before a review's tabs open, with the trustRepository setting
// on: Claude's trust for Claude, Copilot's for Copilot, and both for the Herdr
// TUI picker, whose harness is not known yet. Pi needs none (ADR 0042,
// ADR 0050). A failure is a warning and the review goes on.
export function reviewTrust(
  runner: Runner,
  repositoryPath: string,
  harnessType: HarnessType | undefined,
  trust: { claude: ClaudeTrust; copilot: CopilotTrust },
): { warnings: string[]; repository?: string; tools: string[] } {
  const steps = [
    ...(harnessType === undefined || harnessType === "claude"
      ? [{ tool: "Claude", step: trustBeforeClaude(runner, repositoryPath, trust.claude) }]
      : []),
    ...(harnessType === undefined || harnessType === "copilot"
      ? [{ tool: "Copilot", step: trustBeforeCopilot(runner, repositoryPath, trust.copilot) }]
      : []),
  ];
  const result: { warnings: string[]; repository?: string; tools: string[] } = { warnings: [], tools: [] };
  for (const { tool, step } of steps) {
    for (const text of step.warnings) if (!result.warnings.includes(text)) result.warnings.push(text);
    if (step.trusted) {
      result.repository = step.trusted;
      result.tools.push(tool);
    }
  }
  return result;
}
