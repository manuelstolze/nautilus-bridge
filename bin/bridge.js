#!/usr/bin/env node
// Check the Node version before loading the TypeScript Bridge.

import { readFileSync, realpathSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(realpathSync(fileURLToPath(import.meta.url))), "..");

/**
 * Return the lowest Node version allowed by a `>=X`, `>=X.Y`, or `>=X.Y.Z` range.
 * @param {string} range
 * @returns {string}
 */
export function minimumNodeVersion(range) {
  const match = /^>=\s*(\d+)(?:\.(\d+))?(?:\.(\d+))?$/.exec(range.trim());
  if (match === null) throw new Error(`engines.node must have the form >=X.Y.Z, not '${range}'`);
  return [match[1], match[2] ?? "0", match[3] ?? "0"].join(".");
}

/**
 * Return true when `running` is at least `minimum`.
 * @param {string} running
 * @param {string} minimum
 * @returns {boolean}
 */
export function atLeast(running, minimum) {
  /** @param {string} version */
  const parts = (version) =>
    version
      .split("-")[0]
      .split(".")
      .map((part) => Number(part) || 0);
  const have = parts(running);
  const need = parts(minimum);
  for (let index = 0; index < 3; index += 1) {
    const difference = (have[index] ?? 0) - (need[index] ?? 0);
    if (difference !== 0) return difference > 0;
  }
  return true;
}

/** @returns {{ name: string, version: string, engines: { node: string } }} */
function manifest() {
  return JSON.parse(readFileSync(resolve(ROOT, "package.json"), "utf8"));
}

/** The `engines.node` range from this Bridge's package.json. */
export function enginesRange() {
  return String(manifest().engines.node);
}

/**
 * Return the runtime error when Node is below the project's minimum.
 * @param {string} running
 * @param {string} range
 * @returns {{ code: "unsupported-runtime", message: string, details: { required: string, running: string } } | null}
 */
export function runtimeError(running, range) {
  const required = minimumNodeVersion(range);
  if (atLeast(running, required)) return null;
  return {
    code: "unsupported-runtime",
    message: `bridge needs Node ${required} or later, but this is Node ${running}`,
    details: { required, running },
  };
}

/**
 * Check Node, answer --version, then load and run the Bridge once.
 * @param {string[]} argv
 * @returns {Promise<number>}
 */
async function run(argv) {
  /** @param {{ code: string, message: string, details: object }} error */
  const fail = (error) => {
    if (argv.includes("--json")) process.stdout.write(`${JSON.stringify({ error })}\n`);
    else process.stderr.write(`ERROR: ${error.message}\n`);
    return 4;
  };

  try {
    const version = manifest();
    const error = runtimeError(process.versions.node, String(version.engines.node));
    if (error !== null) return fail(error);
    if (argv.includes("--version")) {
      process.stdout.write(
        argv.includes("--json")
          ? `${JSON.stringify({ module: "bridge", version: version.version })}\n`
          : `bridge ${version.version}\n`,
      );
      return 0;
    }
    const { main } = await import("../scripts/bridge.ts");
    return await main(argv);
  } catch (error) {
    return fail({
      code: "external",
      message: error instanceof Error ? error.message : String(error),
      details: {},
    });
  }
}

if (process.argv[1] && realpathSync(resolve(process.argv[1])) === realpathSync(fileURLToPath(import.meta.url))) {
  void run(process.argv.slice(2)).then((code) => {
    process.exitCode = code;
  });
}
