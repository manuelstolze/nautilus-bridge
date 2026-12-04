import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// Imported for its effect: a test that runs `main` writes its state, such as
// the command log, into a temporary directory, never into the real one. HOME
// is set too, for the calls that pass their own environment, which fall back
// to the home directory.
const state = mkdtempSync(join(tmpdir(), "bridge-test-state-"));
process.env.XDG_STATE_HOME = join(state, "state");
process.env.HOME = state;
