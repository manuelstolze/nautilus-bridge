import type { HarnessModels, HarnessModelsResult } from "../../shared/harness-models.ts";
import type { SettingsReport } from "../../shared/settings.ts";
import type { CommandResult } from "../../shared/types.ts";
import type { ViewState } from "./view-state.ts";

// The settings screen's `bridge settings` calls: their arguments and how
// their results reach the state. The viewer writes no settings itself; every
// change is one call of the settings command (ADR 0047).

export type SettingsOutcome = { report: SettingsReport } | { error: string };

export type SettingsCallsOptions = {
  // Runs `bridge settings` with the arguments.
  run: (args: string[]) => Promise<CommandResult>;
  models: () => HarnessModelsResult;
  state: () => ViewState;
  update: (next: ViewState) => void;
};

// Returns the call of the settings screen: with flags it runs one change,
// then reads the settings again; without flags it only reads them. One call
// runs at a time: the keys start no change while settingsRunning is set, and
// a read asked for during a call is left to that call's report.
export function createSettingsCalls(options: SettingsCallsOptions): (flags?: string[]) => Promise<void> {
  let calling = false;
  return async (flags = []) => {
    if (calling) return;
    calling = true;
    options.update({ ...options.state(), settingsRunning: true });
    try {
      let earlierWarnings: string[] = [];
      if (flags.length > 0) {
        const changed = settingsOutcome(await options.run(settingsArguments(flags)));
        if ("error" in changed) {
          options.update(applySettingsOutcome(options.state(), changed));
          return;
        }
        earlierWarnings = changed.report.warnings;
      }
      const read = settingsOutcome(await options.run(settingsArguments()));
      const models = options.models();
      const warnings = [...earlierWarnings, ...models.warnings];
      options.update(applySettingsOutcome(options.state(), read, models.models, warnings));
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      options.update({ ...options.state(), settingsRunning: false, settingsMessage: message });
    } finally {
      calling = false;
    }
  };
}

// The arguments of one `bridge settings` call: a read without flags, or a
// change with the flags of one confirmed value.
export function settingsArguments(flags: string[] = []): string[] {
  return ["settings", ...flags, "--json"];
}

// A report on exit code 0, otherwise the JSON error's message, the last
// stderr line, or the exit code.
export function settingsOutcome(result: CommandResult): SettingsOutcome {
  const parsed = parseJson(result.stdout);
  if (result.code === 0 && isReport(parsed)) return { report: parsed };
  const message = errorField(parsed) ?? lastLine(result.stderr);
  if (result.code === 0) return { error: message ?? "bridge settings returned no settings report" };
  return { error: message ?? `bridge settings exited with code ${result.code}` };
}

// Applies a finished call: a report replaces the values and shows its
// warnings, then the other warnings, such as those of the change before it;
// an error keeps the values last reported and shows the error.
export function applySettingsOutcome(
  state: ViewState,
  outcome: SettingsOutcome,
  models?: HarnessModels,
  otherWarnings: string[] = [],
): ViewState {
  const next = { ...state, settingsRunning: false };
  if ("error" in outcome) return { ...next, settingsMessage: outcome.error };
  const warnings = [...new Set([...outcome.report.warnings, ...otherWarnings])];
  return {
    ...next,
    settings: outcome.report,
    settingsModels: models ?? state.settingsModels,
    settingsMessage: warnings.length ? warnings.join(" ") : undefined,
  };
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

function isReport(value: unknown): value is SettingsReport {
  if (!value || typeof value !== "object") return false;
  const report = value as Partial<SettingsReport>;
  return (
    report.ok === true &&
    typeof report.max_agents === "number" &&
    typeof report.max_reviews === "number" &&
    typeof report.interval === "number" &&
    typeof report.harness_type === "string" &&
    typeof report.harness_model === "string" &&
    typeof report.delegate_untargeted === "boolean" &&
    Array.isArray(report.warnings)
  );
}

function errorField(value: unknown): string | undefined {
  if (!value || typeof value !== "object" || !("error" in value)) return undefined;
  const error = (value as { error: unknown }).error;
  if (!error || typeof error !== "object" || !("message" in error)) return undefined;
  const message = (error as { message: unknown }).message;
  return typeof message === "string" && message ? message : undefined;
}

function lastLine(text: string): string | undefined {
  return text.trim().split(/\r?\n/).filter(Boolean).at(-1);
}
