import { runTool } from "./tools.ts";

export type CliResult = { exitCode: number; stdout: string };

export function run(argv: string[]): CliResult {
  const [command] = argv;
  if (command === "typecheck") {
    const result = runTool("tsc", ["--noEmit"]);
    return { exitCode: result.exitCode, stdout: result.output };
  }
  return { exitCode: 2, stdout: "usage: toolbox <typecheck>" };
}

if (import.meta.main) {
  const result = run(process.argv.slice(2));
  if (result.stdout) process.stdout.write(result.stdout);
  process.exitCode = result.exitCode;
}
