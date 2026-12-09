import { homedir } from "node:os";
import { BRIDGE_COMMANDS, type BridgeCommand } from "./commands.ts";
import { ERROR_CODES } from "./errors.ts";
import { harnessModels } from "./harness-models.ts";
import { MODULE_VERSION_RANGES } from "./versions.ts";

// A command as describe --json prints it: its usage forms in one help line.
export type DescribedCommand = Omit<BridgeCommand, "usage"> & { usage: string };

// The description that bridge describe prints, built from BRIDGE_COMMANDS.
export function describeBridge(
  version: string,
  environment: NodeJS.ProcessEnv = process.env,
  home = homedir(),
): {
  module: string;
  version: string;
  requires: typeof MODULE_VERSION_RANGES;
  errors: Array<{ code: string; category: string; exit_code: number; meaning: string }>;
  commands: DescribedCommand[];
  harness_models: ReturnType<typeof harnessModels>["models"];
  warnings: string[];
} {
  const modelList = harnessModels(environment, home);
  return {
    module: "bridge",
    version,
    requires: MODULE_VERSION_RANGES,
    errors: Object.entries(ERROR_CODES).map(([code, value]) => ({
      code,
      category: value.category,
      exit_code: value.exitCode,
      meaning: value.meaning,
    })),
    commands: BRIDGE_COMMANDS.map(describeCommand),
    harness_models: modelList.models,
    warnings: modelList.warnings,
  };
}

// The same description as prose: each command with its usage forms, then the
// error codes, the harness models, and any warnings.
export function describeBridgeText(description: ReturnType<typeof describeBridge>): string {
  const lines = [`${description.module} ${description.version}`, "", "Commands:"];
  for (const command of description.commands) lines.push("", ...describeCommandText(description.module, command));
  lines.push("", "Errors:");
  for (const error of description.errors) {
    lines.push(`  ${error.code} (${error.category}, exit ${error.exit_code}): ${error.meaning}`);
  }
  lines.push("", "Harness models:");
  for (const [harness, models] of Object.entries(description.harness_models))
    lines.push(`  ${harness}: ${models.join(", ")}`);
  for (const warning of description.warnings) lines.push(`warning: ${warning}`);
  return `${lines.join("\n")}\n`;
}

// Joins the usage forms with " | " and puts usage right after the name.
function describeCommand({ name, usage, ...rest }: BridgeCommand): DescribedCommand {
  return { name, usage: usage.join(" | "), ...rest };
}

function describeCommandText(module: string, command: DescribedCommand): string[] {
  const forms = BRIDGE_COMMANDS.find((item) => item.name === command.name)?.usage ?? [command.usage];
  const options = Object.keys((command.options.properties ?? {}) as Record<string, unknown>).map(
    (option) => `--${option}`,
  );
  const lines = [
    `  ${command.name}: ${command.summary}`,
    ...forms.map(
      (form, index) => `    ${index === 0 ? "Usage:" : "      "} ${module} ${command.name}${form ? ` ${form}` : ""}`,
    ),
  ];
  if (options.length > 0) lines.push(`    Options: ${options.join(", ")}`);
  lines.push(`    Output (${command.output.type}):`);
  for (const [field, meaning] of Object.entries(command.output.fields)) lines.push(`      ${field}: ${meaning}`);
  if (command.events) lines.push(`    Events: ${command.events.map((event) => event.name).join(", ")}`);
  lines.push(`    Errors: ${command.errors.join(", ")}`);
  return lines;
}
