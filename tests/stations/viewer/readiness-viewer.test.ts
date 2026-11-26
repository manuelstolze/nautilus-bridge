import assert from "node:assert/strict";
import test from "node:test";
import { READINESS_CHECK_NAMES, type ReadinessReport } from "../../../src/shared/readiness-file.ts";
import { applyReadinessRefresh, handleKey, readinessView, type ViewerOptions, type ViewState } from "../../../src/stations/viewer/view.ts";
import { readinessRows } from "../../../src/stations/viewer/readiness-screen.ts";
import { runViewer } from "../../../src/stations/viewer/ui/app.ts";
import { h } from "../../../src/stations/viewer/ui/parts.ts";
import { colorCode, setColorDepth, type Token } from "../../../src/stations/viewer/ui/palette.ts";
import { ReadinessScreen } from "../../../src/stations/viewer/ui/screens/readiness.ts";
import { createInMemoryLogbook } from "../../shared/in-memory-logbook.ts";
import { exampleReport, NOT_CHECKED_IDS, NOT_CHECKED_REASON } from "./readiness-fixture.ts";
import { renderLines, styledChars, stylesAt } from "./ui/render-lines.ts";

function report(): ReadinessReport {
  return {
    checked_at: new Date().toISOString(),
    totals: { ready: 1, partly_ready: 0, not_ready: 0, check_failed: 0, not_checked: 0 },
    repositories: [{
      id: "stored",
      status: "ready",
      passed: 3,
      total: 6,
      checks: READINESS_CHECK_NAMES.map((name, index) => ({
        name,
        kind: index < 3 ? "required" as const : "recommended" as const,
        passed: index < 3,
      })),
    }],
  };
}

async function runInTerminal(options: ViewerOptions, onRawMode: () => void): Promise<{ code: number; stdout: string; stderr: string }> {
  const saved = {
    inputTTY: process.stdin.isTTY,
    outputTTY: process.stdout.isTTY,
    inputRaw: process.stdin.isRaw,
    setRawMode: process.stdin.setRawMode,
    stdout: process.stdout.write,
    stderr: process.stderr.write,
  };
  let stdout = "";
  let stderr = "";
  process.stdin.isTTY = true;
  process.stdout.isTTY = true;
  process.stdin.setRawMode = ((mode: boolean) => {
    process.stdin.isRaw = mode;
    if (mode) onRawMode();
    return process.stdin;
  }) as typeof process.stdin.setRawMode;
  process.stdout.write = ((chunk: string | Uint8Array) => {
    stdout += String(chunk);
    return true;
  }) as typeof process.stdout.write;
  process.stderr.write = ((chunk: string | Uint8Array) => {
    stderr += String(chunk);
    return true;
  }) as typeof process.stderr.write;
  try {
    return { code: await runViewer(options), stdout, stderr };
  } finally {
    process.stdin.isTTY = saved.inputTTY;
    process.stdout.isTTY = saved.outputTTY;
    process.stdin.isRaw = saved.inputRaw;
    process.stdin.setRawMode = saved.setRawMode;
    process.stdout.write = saved.stdout;
    process.stderr.write = saved.stderr;
  }
}

test("the viewer reads the saved readiness result when opened and on refresh", async () => {
  const savedReport = report();
  let reads = 0;
  const resultPromise = runInTerminal({
    logbook: { command: "logbook", args: [], available: true, overridden: false },
    temporaryDirectory: "/nowhere/tmp",
    logbookApi: createInMemoryLogbook(),
    readReadiness: () => { reads += 1; return savedReport; },
  }, () => setTimeout(() => {
    process.stdin.emit("keypress", "r", { name: "r" });
    setTimeout(() => {
      process.stdin.emit("keypress", "\u001b", { name: "escape" });
      setTimeout(() => process.stdin.emit("keypress", "q", { name: "q" }), 50);
    }, 2_100);
  }, 0));

  const result = await resultPromise;

  assert.equal(result.code, 0);
  assert.ok(reads >= 3, `expected initial, open, and refresh reads; got ${reads}`);
  assert.match(result.stdout, /Agent readiness/);
  assert.match(result.stdout, /stored/);
  assert.match(result.stdout, /Repositories \(1\)/);
});

// The readiness screen with the change owner's example report.
function readinessState(overrides: Partial<ViewState> = {}): ViewState {
  return {
    screen: "readiness",
    watcher: { status: "off" },
    delegationPaused: false,
    delegationPauseRunning: false,
    logLines: [],
    logDate: "2026-11-24",
    logExists: false,
    logReturn: "list",
    logScroll: 0,
    readiness: exampleReport(),
    readinessSelected: null,
    readinessDetail: false,
    readinessDetailScroll: 0,
    readinessReturn: "list",
    readinessCheck: { status: "idle" },
    records: [],
    showAll: false,
    filter: "",
    filterEditing: false,
    selectedId: null,
    documentKind: "spec",
    documentText: "",
    documentFor: null,
    scroll: 0,
    raw: false,
    pan: 0,
    layout: (overrides.width ?? 160) >= 100 ? "split" : "single",
    width: 160,
    height: 40,
    color: false,
    ...overrides,
  };
}

function draw(current: ViewState): string[] {
  return renderLines(h(ReadinessScreen, { state: current }), current.width, current.height);
}

function plain(text: string): string {
  return text.replace(/\u001b\[[0-9;]*m/g, "");
}

function press(current: ViewState, ...keys: string[]): ViewState {
  return keys.reduce((next, key) => handleKey(next, key).state, current);
}

// The text of the list and of the detail of the split layout below their
// headings, without the detail's padding and trailing spaces.
function columns(lines: string[], left: number): { list: string[]; detail: string[] } {
  const rows = lines.map(plain);
  const top = rows.findIndex((line) => line.includes("Repositories ("));
  const body = rows.slice(top + 1, -1);
  return {
    list: body.map((line) => Array.from(line).slice(0, left).join("").trimEnd()),
    detail: body.map((line) => Array.from(line).slice(left + 1).join("").trimEnd()),
  };
}

// The left column at 160 columns, a third of the width.
const LEFT_160 = 53;

test("j moves from the last checked row into the second section, and g and G reach the ends", () => {
  const start = readinessState({ readinessSelected: "zigbee-bridge" });
  assert.equal(press(start, "j").readinessSelected, NOT_CHECKED_IDS[0]);
  assert.equal(press(start, "j", "k").readinessSelected, "zigbee-bridge");
  assert.equal(press(start, "down").readinessSelected, NOT_CHECKED_IDS[0]);
  assert.equal(press(start, "G").readinessSelected, NOT_CHECKED_IDS.at(-1));
  assert.equal(press(start, "G", "j").readinessSelected, NOT_CHECKED_IDS.at(-1));
  assert.equal(press(start, "g").readinessSelected, "backstage-templates");
  assert.equal(press(start, "g", "up").readinessSelected, "backstage-templates");
  const first = readinessState();
  assert.equal(press(first, "j").readinessSelected, "bambu-filament-import", "no stored ID starts at the first row");
});

test("PgUp and PgDn move the selection by the visible list height", () => {
  const current = readinessState({ width: 80, height: 24 });
  const view = readinessView(current);
  const page = view.list.height - 1;
  const rows = readinessRows(current.readiness);
  assert.equal(press(current, "pagedown").readinessSelected, rows[page].repository.id);
  assert.equal(press(current, "pagedown", "pageup").readinessSelected, rows[0].repository.id);
  assert.equal(press(current, "pagedown", "pagedown", "pagedown").readinessSelected, rows.at(-1)?.repository.id);
});

test("a refresh keeps the selected ID, or selects the first row when it is gone", () => {
  const current = readinessState({ readinessSelected: "herdr-config" });
  const reordered = exampleReport();
  const herdr = reordered.repositories.find((repository) => repository.id === "herdr-config");
  assert.ok(herdr);
  herdr.status = "partly ready";
  herdr.checks[3].passed = false;
  reordered.repositories.reverse();
  const kept = applyReadinessRefresh(current, reordered);
  assert.equal(kept.readinessSelected, "herdr-config");
  assert.notEqual(readinessRows(reordered).findIndex((row) => row.repository.id === "herdr-config"),
    readinessRows(current.readiness).findIndex((row) => row.repository.id === "herdr-config"));
  const removed = exampleReport();
  removed.repositories = removed.repositories.filter((repository) => repository.id !== "herdr-config");
  assert.equal(applyReadinessRefresh(current, removed).readinessSelected, "backstage-templates");
  assert.equal(applyReadinessRefresh(current, undefined).readinessSelected, null);
});

test("without a report the movement keys do nothing, and s does nothing while a check runs", () => {
  const empty = readinessState({ readiness: undefined });
  for (const key of ["j", "k", "down", "up", "pagedown", "pageup", "g", "G", "enter"]) {
    assert.deepEqual(handleKey(empty, key), { state: empty }, key);
  }
  const checking = readinessState({ readinessCheck: { status: "checking" } });
  assert.deepEqual(handleKey(checking, "s"), { state: checking });
  assert.deepEqual(handleKey(readinessState(), "s").effect, { type: "start-readiness" });
});

test("r, Esc, and q leave the list, and l opens the log", () => {
  for (const key of ["r", "escape", "q"]) {
    const result = handleKey(readinessState({ readinessReturn: "reader" }), key);
    assert.equal(result.state.screen, "reader", key);
    assert.equal(result.effect, undefined, key);
  }
  const log = handleKey(readinessState(), "l");
  assert.equal(log.state.screen, "log");
  assert.deepEqual(log.effect, { type: "load-log" });
});

test("the overview shows the status counts, the report time, and the per-check counts", () => {
  const checkedAt = new Date(Date.now() - 3 * 3_600_000).toISOString();
  const lines = draw(readinessState({ readiness: exampleReport(checkedAt) })).map(plain);
  const overview = lines.slice(1, lines.findIndex((line) => line.includes("Repositories ("))).join("\n");
  assert.match(lines[1], /^ Agent readiness/);
  const badges = ["[ready 9]", "[partly ready 11]", "[not ready 0]", "[check failed 0]", "[not checked 7]"].map((badge) => overview.indexOf(badge));
  assert.ok(badges.every((index) => index >= 0), overview);
  assert.deepEqual(badges, [...badges].sort((left, right) => left - right));
  assert.match(overview, new RegExp(`checked 3h ago · ${checkedAt.replace(/[.]/g, "\\.")}`));
  assert.match(overview, /Required: README 20\/20 · CONTRIBUTING 13\/20 · AGENTS\/CLAUDE 12\/20/);
  assert.match(overview, /Recommended: GLOSSARY 6\/20 · ADRs 5\/20 · CONSTITUTION 6\/20/);
  assert.match(overview, /█+▓+/);
});

test("the overview shows a running or failed check, and names s without a report", () => {
  const checking = draw(readinessState({ readinessCheck: { status: "checking" } })).map(plain);
  assert.match(checking.join("\n"), /Checking agent readiness… showing the last result\./);
  assert.match(checking.at(-1) ?? "", /^checking… · /);
  const failed = draw(readinessState({ readinessCheck: { status: "error", reason: "last error line" } })).map(plain).join("\n");
  assert.match(failed, /Readiness check failed: last error line/);
  const empty = draw(readinessState({ readiness: undefined })).map(plain);
  assert.match(empty.join("\n"), /No readiness result is stored\.[\s\S]*Press s to start a check\./);
  const { list, detail } = columns(empty, LEFT_160);
  assert.ok(list.every((line) => line === ""), list.join("\n"));
  assert.ok(detail.every((line) => line === ""), detail.join("\n"));
  const emptyChecking = draw(readinessState({ readiness: undefined, readinessCheck: { status: "checking" } })).map(plain).join("\n");
  assert.match(emptyChecking, /Checking agent readiness…/);
  assert.doesNotMatch(emptyChecking, /Press s/);
});

test("on a short screen the overview drops its per-check lines first", () => {
  const lines = draw(readinessState({ height: 16 })).map(plain).join("\n");
  assert.match(lines, /\[ready 9\] \[partly ready 11\]/);
  assert.doesNotMatch(lines, /Required:|Recommended:/);
  assert.match(lines, /Repositories \(27\)/);
});

test("the list has two sections, and rows in the second have no marks", () => {
  const { list } = columns(draw(readinessState({ height: 60 })), LEFT_160);
  assert.equal(list[0], " Checked");
  assert.match(list[1], /^> ◐ backstage-templates +●●○ ○○○$/);
  const herdr = list.findIndex((line) => line.includes("herdr-config"));
  const lastPartly = list.map((line) => line.includes("◐")).lastIndexOf(true);
  assert.ok(herdr > lastPartly);
  assert.match(list[herdr], /^  ● herdr-config +●●● ○○○$/);
  const other = list.indexOf(" Not checked or failed");
  assert.ok(other > herdr);
  const notChecked = list.slice(other + 1, other + 8);
  assert.deepEqual(notChecked, NOT_CHECKED_IDS.map((id) => `  – ${id}`));
});

test("a long ID is shortened with an ellipsis, and the list scrolls to the selection", () => {
  const report = exampleReport();
  report.repositories[5] = { ...report.repositories[5], id: "a-very-long-repository-identifier-of-forty" };
  const { list } = columns(draw(readinessState({ readiness: report })), LEFT_160);
  const long = list.find((line) => line.includes("a-very-long"));
  assert.ok(long);
  assert.match(long, /a-very-long-repository-identifier-of-f…/);
  assert.doesNotMatch(long, /forty/);
  assert.match(long, /●●○ ○○○$/);

  const short = readinessState({ height: 24 });
  const top = columns(draw(short), LEFT_160).list.join("\n");
  assert.match(top, /backstage-templates/);
  assert.doesNotMatch(top, /wiki-export/);
  const bottom = columns(draw(press(short, "G")), LEFT_160).list.join("\n");
  assert.match(bottom, /> – wiki-export/);
  assert.doesNotMatch(bottom, /backstage-templates/);
});

test("the detail shows a checked repository's counts, checks, and fix hints", () => {
  const lines = draw(readinessState({ readinessSelected: "herdr-config" }));
  assert.match(plain(lines.find((line) => plain(line).includes("Repositories (")) ?? "").slice(LEFT_160), /^ herdr-config +$/);
  const { detail } = columns(lines, LEFT_160);
  assert.equal(detail[0], "[ready]");
  assert.equal(detail[1], "Required 3/3 · Recommended 0/3");
  const recommended = detail.indexOf("Recommended");
  assert.ok(detail.indexOf("Required") < recommended);
  const hints = detail.map((line, index) => ({ line, index })).filter(({ line }) => line.startsWith("    "));
  assert.equal(hints.length, 3);
  assert.ok(hints.every(({ index }) => index > recommended));
  assert.deepEqual(hints.map(({ index }) => detail[index - 1]), [
    "✗ GLOSSARY.md or GLOSSARY-MAP.md",
    "✗ docs/adr/ contains a file",
    "✗ CONSTITUTION.md",
  ]);
  const required = detail.indexOf("Required");
  assert.deepEqual(detail.slice(required + 1, required + 4), ["✓ README.md", "✓ CONTRIBUTING.md", "✓ AGENTS.md or CLAUDE.md"]);
});

test("the detail shows the reason of a repository that was not checked", () => {
  const { detail } = columns(draw(readinessState({ readinessSelected: NOT_CHECKED_IDS[0] })), LEFT_160);
  assert.equal(detail[0], "[not checked]");
  assert.ok(detail.includes(NOT_CHECKED_REASON), detail.join("\n"));
  assert.ok(!detail.some((line) => line.startsWith("Required")), detail.join("\n"));
});

test("below 100 columns the list opens a full detail screen that scrolls and returns", () => {
  const list = readinessState({ width: 80, height: 24, readinessSelected: "herdr-config" });
  const listLines = draw(list).map(plain);
  assert.ok(!listLines.some((line) => line.includes("╮╭")), listLines.join("\n"));
  assert.ok(!listLines.some((line) => line.includes("Required 3/3")));
  assert.match(listLines.join("\n"), /> ● herdr-config/);

  const opened = handleKey(list, "enter").state;
  assert.equal(opened.readinessDetail, true);
  const detail = draw(opened).map(plain);
  assert.equal(detail[1].trimEnd(), " herdr-config");
  assert.match(detail.join("\n"), /Required 3\/3 · Recommended 0\/3/);
  assert.doesNotMatch(detail.join("\n"), /Agent readiness|Repositories/);

  for (const key of ["escape", "q"]) {
    const back = handleKey(opened, key).state;
    assert.equal(back.screen, "readiness", key);
    assert.equal(back.readinessDetail, false, key);
    assert.equal(back.readinessSelected, "herdr-config", key);
  }

  const short = handleKey(readinessState({ width: 80, height: 10 }), "enter").state;
  const before = draw(short).map(plain);
  const scrolled = press(short, "j");
  assert.equal(scrolled.readinessDetailScroll, 1);
  assert.notDeepEqual(draw(scrolled).map(plain), before);
  assert.equal(press(scrolled, "g").readinessDetailScroll, 0);
  assert.ok(press(short, "G").readinessDetailScroll > 1);
  assert.equal(press(short, "G", "j").readinessDetailScroll, press(short, "G").readinessDetailScroll);
  assert.equal(handleKey(readinessState(), "enter").state.readinessDetail, false, "Enter opens no detail in the split layout");
});

test("the help line names the keys of the list and the detail", () => {
  const split = plain(draw(readinessState()).at(-1) ?? "");
  assert.match(split, /^↑↓ j\/k select · s check · l log · r\/Esc back +\[watcher off\]/);
  const single = plain(draw(readinessState({ width: 80, height: 24 })).at(-1) ?? "");
  assert.match(single, /^↑↓ j\/k select · Enter detail · s check · l log · r\/Esc back/);
  const detail = readinessState({ width: 80, height: 24, readinessDetail: true });
  assert.match(plain(draw(detail).at(-1) ?? ""), /^↑↓ j\/k scroll · Esc\/q list/);
  for (const current of [readinessState(), readinessState({ width: 80, height: 24 }), detail]) {
    const checking = { ...current, readinessCheck: { status: "checking" as const } };
    assert.match(plain(draw(checking).at(-1) ?? ""), /^checking… · ↑↓ j\/k/);
  }
});

// The overview, list, and detail of the split layout, and the single
// layout's list and detail screen.
function readinessScreens(color: boolean): Array<{ name: string; lines: string[] }> {
  const shared = { color, readinessSelected: "herdr-config" };
  return [
    { name: "split", lines: draw(readinessState(shared)) },
    { name: "split not checked", lines: draw(readinessState({ ...shared, readinessSelected: NOT_CHECKED_IDS[0] })) },
    { name: "single list", lines: draw(readinessState({ ...shared, width: 80, height: 24 })) },
    { name: "single detail", lines: draw(readinessState({ ...shared, width: 80, height: 24, readinessDetail: true })) },
  ];
}

test("with colour the readiness screen draws pills, palette tones, and fills without borders", () => {
  const previous = setColorDepth(24);
  try {
    for (const { name, lines } of readinessScreens(true)) {
      const output = lines.join("\n");
      assert.match(output, /\u001b\[[0-9;]*48;2;/, name);
      assert.doesNotMatch(lines.map(plain).join("\n"), /[╭╮╰╯│─]/, name);
    }
    const bg = (token: Token) => colorCode(token, "bg", 24);
    const fg = (token: Token) => colorCode(token, "fg", 24);
    const split = draw(readinessState({ color: true, readinessSelected: "herdr-config" }));
    const line = (text: string) => split.find((candidate) => plain(candidate).includes(text)) ?? "";
    assert.ok(stylesAt(line(" ready 9 "), " ready 9 ")?.has(bg("success")), "the ready pill is filled in success");
    assert.ok(stylesAt(line(" partly ready 11 "), " partly ready 11 ")?.has(bg("warning")));
    assert.ok(stylesAt(line("Agent readiness"), "Agent readiness")?.has(bg("surface1")), "the overview is a surface");
    const bar = split.find((candidate) => /^ █+ *$/.test(plain(candidate))) ?? "";
    const tones = new Set(styledChars(bar).filter(({ char }) => char === "█").map(({ styles }) => [fg("success"), fg("warning"), fg("danger")].find((code) => styles.has(code))));
    assert.deepEqual([...tones], [fg("success"), fg("warning")], "the bar uses the success and warning tones");
    const selected = split.find((candidate) => plain(candidate).startsWith("▌ ● herdr-config")) ?? "";
    assert.ok(stylesAt(selected, "herdr-config")?.has(bg("surface2")), "the selected row is filled");
    assert.ok(stylesAt(selected, "▌")?.has(fg("accent")));
    const passed = styledChars(selected).filter(({ char }) => char === "●").slice(1);
    assert.ok(passed.every(({ styles }) => styles.has(fg("success"))), "passed checks are success");
    const failed = line("✗ GLOSSARY.md");
    assert.ok(stylesAt(failed, "✗")?.has(fg("danger")), "failed checks are danger");
    assert.ok(stylesAt(line("✓ README.md"), "✓")?.has(fg("success")));
    const listRow = line("backstage-templates");
    assert.ok(stylesAt(listRow, "backstage-templates")?.has(bg("surface0")));
    assert.ok(stylesAt(failed, "GLOSSARY")?.has(bg("base")), "the list and the detail sit on different surfaces");
  } finally {
    setColorDepth(previous);
  }
});

test("with NO_COLOR the readiness screen writes no escapes and keeps its shapes", () => {
  for (const { name, lines } of readinessScreens(false)) {
    assert.doesNotMatch(lines.join("\n"), /\u001b/, name);
  }
  const [split, notChecked, single, detail] = readinessScreens(false).map(({ lines }) => lines);
  for (const lines of [split, single]) {
    const text = lines.join("\n");
    for (const badge of ["[ready 9]", "[partly ready 11]", "[not ready 0]", "[check failed 0]", "[not checked 7]"]) {
      assert.ok(text.includes(badge), badge);
    }
    const selected = lines.filter((line) => line.startsWith("> "));
    assert.equal(selected.length, 1, text);
    assert.match(selected[0], /^> ● herdr-config +●●● ○○○/);
    assert.match(text, /◐ [a-z-]+ +●[●○]{2} [●○]{3}/);
  }
  assert.match(split.join("\n"), /– archive-legacy/);
  assert.match(split.join("\n"), /█+▓+/);
  assert.match(split.join("\n"), /\[ready\]/);
  assert.match(notChecked.join("\n"), /\[not checked\]/);
  assert.match(detail.join("\n"), /\[ready\][\s\S]*✓ README\.md[\s\S]*✗ CONSTITUTION\.md/);
});
