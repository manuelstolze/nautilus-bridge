import assert from "node:assert/strict";
import { chmod, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { readdir, readFile } from "node:fs/promises";
import { join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { bridgeErrorOutput, errorExitCode } from "../../src/shared/errors.ts";
import { discoverModules, moduleFailure, moduleTransport } from "../../src/shared/modules.ts";

async function withFolder(run: (root: string) => Promise<void>): Promise<void> {
  const root = await mkdtemp(join(tmpdir(), "bridge-modules-test-"));
  try {
    await run(root);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

async function executable(path: string): Promise<void> {
  await mkdir(join(path, ".."), { recursive: true });
  await writeFile(path, "#!/bin/sh\nexit 0\n");
  await chmod(path, 0o755);
}

test("resolves module commands from PATH and ignores NAUTILUS_HOME", async () => {
  await withFolder(async (root) => {
    const path = join(root, "bin");
    await mkdir(path);
    await executable(join(path, "logbook"));
    await executable(join(path, "charts"));
    await executable(join(path, "lookout"));

    const modules = discoverModules({ PATH: path, NAUTILUS_HOME: join(root, "ignored") });

    assert.deepEqual(modules.logbook, { command: "logbook", args: [], available: true, overridden: false });
    assert.deepEqual(modules.charts, { command: "charts", args: [], available: true, overridden: false });
    assert.deepEqual(modules.lookout, { command: "lookout", args: [], available: true, overridden: false });
    assert.equal("library" in modules, false);
    assert.equal("home" in modules, false);
  });
});

test("uses a checkout script for a module override", async () => {
  await withFolder(async (root) => {
    const checkout = join(root, "custom-logbook");
    const script = join(checkout, "bin", "logbook.js");
    await mkdir(join(checkout, "bin"), { recursive: true });
    await writeFile(script, "process.exit(0);\n");

    const modules = discoverModules({
      PATH: "",
      NAUTILUS_LOGBOOK: checkout,
    });

    assert.deepEqual(modules.logbook, {
      command: process.execPath,
      args: [script],
      available: true,
      overridden: true,
    });
    assert.equal(modules.charts.available, false);
  });
});

test("runs PATH and checkout commands with JSON arguments and reads typed failures", async () => {
  await withFolder(async (root) => {
    const path = join(root, "path");
    const checkout = join(root, "checkout");
    const script = join(checkout, "bin", "logbook.js");
    await mkdir(path);
    await executable(join(path, "logbook"));
    await mkdir(join(checkout, "bin"), { recursive: true });
    await writeFile(script, "process.exit(0);\n");

    const onPath = discoverModules({ PATH: path }).logbook;
    const override = discoverModules({ NAUTILUS_LOGBOOK: checkout }).logbook;
    const calls: Array<{ command: string; args: string[] }> = [];
    const call = moduleTransport((command, args) => {
      calls.push({ command, args });
      return { code: 0, stdout: "{}", stderr: "" };
    });

    call(onPath, ["show", "NBR-0001"]);
    call(override, ["show", "NBR-0001"]);

    assert.deepEqual(calls, [
      { command: "logbook", args: ["show", "NBR-0001", "--json"] },
      { command: process.execPath, args: [script, "show", "NBR-0001", "--json"] },
    ]);
    assert.deepEqual(
      moduleFailure(
        {
          code: 1,
          stdout: JSON.stringify({
            error: {
              code: "claim-held",
              message: "another machine holds the claim",
              details: { change: "NBR-0001" },
            },
          }),
          stderr: "",
        },
        "logbook claim",
      ),
      {
        code: "claim-held",
        category: "refused",
        message: "another machine holds the claim",
        details: { change: "NBR-0001" },
      },
    );
  });
});

test("forwards an unknown Logbook code unchanged in --json output with exit code 4", () => {
  const failure = moduleFailure(
    {
      code: 1,
      stdout: JSON.stringify({
        error: { code: "volume-locked", message: "the volume is locked", details: { volume: "private" } },
      }),
      stderr: "",
    },
    "logbook queue",
  );

  assert.equal(failure.category, "external");
  assert.equal(errorExitCode(failure), 4);
  assert.deepEqual(JSON.parse(JSON.stringify(bridgeErrorOutput(failure))), {
    error: { code: "volume-locked", message: "the volume is locked", details: { volume: "private" } },
  });
});

test("reports commands as unavailable when they are not found", async () => {
  await withFolder(async (root) => {
    const path = join(root, "bin");
    await mkdir(path);
    await writeFile(join(path, "logbook"), "not executable\n");

    const modules = discoverModules({ PATH: path, NAUTILUS_HOME: root });

    assert.equal(modules.logbook.available, false);
    assert.equal(modules.charts.available, false);
    assert.equal(modules.logbook.overridden, false);
    assert.equal(modules.charts.overridden, false);
  });
});

test("expands a home-relative override path", async () => {
  await withFolder(async (root) => {
    const script = join(root, "checkout", "bin", "charts.js");
    await mkdir(join(root, "checkout", "bin"), { recursive: true });
    await writeFile(script, "process.exit(0);\n");

    const modules = discoverModules({ NAUTILUS_CHARTS: "~/checkout" }, root);

    assert.equal(modules.charts.command, process.execPath);
    assert.deepEqual(modules.charts.args, [resolve(script)]);
    assert.equal(modules.charts.available, true);
  });
});

test("NAUTILUS_LOOKOUT overrides a lookout on PATH, and a missing lookout is unavailable", async () => {
  await withFolder(async (root) => {
    const path = join(root, "bin");
    await executable(join(path, "lookout"));
    const checkout = join(root, "nautilus-lookout");
    const script = join(checkout, "bin", "lookout.js");
    await mkdir(join(checkout, "bin"), { recursive: true });
    await writeFile(script, "process.exit(0);\n");

    assert.deepEqual(discoverModules({ PATH: path, NAUTILUS_LOOKOUT: checkout }).lookout, {
      command: process.execPath,
      args: [script],
      available: true,
      overridden: true,
    });
    assert.deepEqual(discoverModules({ PATH: join(root, "empty") }).lookout, {
      command: "lookout",
      args: [],
      available: false,
      overridden: false,
    });
    // A missing Lookout leaves the other modules as they are.
    assert.equal(discoverModules({ PATH: path, NAUTILUS_LOOKOUT: join(root, "missing") }).lookout.available, false);
  });
});

test("no Bridge command runs lookout; only bridge-specify does", async () => {
  const root = fileURLToPath(new URL("../..", import.meta.url));
  const files: string[] = [];
  async function collect(folder: string): Promise<void> {
    for (const entry of await readdir(folder, { withFileTypes: true })) {
      const path = join(folder, entry.name);
      if (entry.isDirectory()) await collect(path);
      else if (entry.name.endsWith(".ts")) files.push(path);
    }
  }
  await collect(join(root, "src"));
  await collect(join(root, "scripts"));
  const callers: string[] = [];
  for (const file of files) {
    const text = await readFile(file, "utf8");
    if (/run\(\s*["']lookout["']|modules\.lookout|\.lookout\b/.test(text)) callers.push(relative(root, file));
  }
  assert.deepEqual(callers, []);
});
