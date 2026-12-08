import { poll } from "./poll.ts";

export type CliResult = { exitCode: number; stdout: string; stderr: string };

export function run(argv: string[]): CliResult {
  const [command] = argv;
  if (command !== "watch") return { exitCode: 2, stdout: "", stderr: "usage: watcher watch" };
  const changes = poll();
  return { exitCode: 0, stdout: `polled ${changes} changes`, stderr: "" };
}

if (import.meta.main) {
  const result = run(process.argv.slice(2));
  if (result.stdout) console.log(result.stdout);
  if (result.stderr) console.error(result.stderr);
  process.exitCode = result.exitCode;
}
