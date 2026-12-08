import { COMMANDS } from "./commands.ts";
import { helpText } from "./help.ts";

export type CliResult = { exitCode: number; stdout: string };

export function run(argv: string[]): CliResult {
  const [name] = argv;
  if (!name || name === "--help") return { exitCode: name ? 0 : 2, stdout: helpText() };
  const command = COMMANDS.find((item) => item.name === name);
  if (!command) return { exitCode: 2, stdout: helpText() };
  return { exitCode: 0, stdout: command.run() };
}

if (import.meta.main) {
  const result = run(process.argv.slice(2));
  console.log(result.stdout);
  process.exitCode = result.exitCode;
}
