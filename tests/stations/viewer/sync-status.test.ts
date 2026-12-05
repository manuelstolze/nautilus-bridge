import assert from "node:assert/strict";
import test, { after, before } from "node:test";
import { syncItems } from "../../../src/stations/viewer/sync-status.ts";
import type { LogbookVolume } from "../../../src/shared/logbook.ts";
import { colorCode, setColorDepth, type Tone } from "../../../src/stations/viewer/ui/palette.ts";
import { stylesAt } from "./ui/render-lines.ts";

let previousDepth: ReturnType<typeof setColorDepth>;
before(() => {
  previousDepth = setColorDepth(24);
});
after(() => {
  setColorDepth(previousDepth);
});

const synced = (lastFetchSecondsAgo: number): LogbookVolume => ({
  name: "private",
  sync: { state: "synced", ahead: 0, behind: 0, lastFetchSecondsAgo },
});

const ahead: LogbookVolume = { name: "work", sync: { state: "ahead", ahead: 1, behind: 0, lastFetchSecondsAgo: 0 } };

function plain(text: string): string {
  return text.replace(/\u001b\[[0-9;]*m/g, "");
}

function hasPill(text: string, label: string, tone: Tone): boolean {
  return Boolean(stylesAt(text, label)?.has(colorCode(tone, "bg", 24)));
}

test("sync items keep volume order and show synced and ahead states as pills", () => {
  const colored = syncItems([synced(12), ahead], { color: true, width: 80 });
  assert.equal(plain(colored), " private ✓ <1m   work ↑1 ");
  assert.ok(hasPill(colored, "private ✓ <1m", "success"), colored);
  assert.ok(hasPill(colored, "work ↑1", "warning"), colored);
  assert.equal(syncItems([synced(12), ahead], { color: false, width: 80 }), "[private synced <1m] [work ahead 1]");
});

test("sync items omit volumes without sync and state none", () => {
  assert.equal(
    syncItems([{ name: "private" }, { name: "none", sync: { state: "none" } }], { color: true, width: 80 }),
    "",
  );
});

test("sync items show each supported state in its tone", () => {
  const volumes: LogbookVolume[] = [
    { name: "behind", sync: { state: "behind", behind: 2 } },
    { name: "split", sync: { state: "diverged" } },
    { name: "disabled", sync: { state: "off" } },
  ];
  const colored = syncItems(volumes, { color: true, width: 80 });
  assert.equal(plain(colored), " behind ↓2   split ⚠ diverged   disabled off ");
  assert.ok(hasPill(colored, "behind ↓2", "warning"));
  assert.ok(hasPill(colored, "split ⚠ diverged", "danger"));
  assert.ok(hasPill(colored, "disabled off", "neutral"));
  assert.equal(syncItems(volumes, { color: false, width: 80 }), "[behind behind 2] [split diverged] [disabled off]");
});

test("synced ages use whole minutes and hours with <1m below a minute", () => {
  const cases: Array<[number | undefined, string]> = [
    [0, "<1m"],
    [59, "<1m"],
    [60, "1m"],
    [119, "1m"],
    [3599, "59m"],
    [3600, "1h"],
    [undefined, "?"],
  ];
  for (const [seconds, label] of cases) {
    const volume: LogbookVolume = {
      name: "private",
      sync: { state: "synced", ahead: 0, behind: 0, lastFetchSecondsAgo: seconds },
    };
    assert.equal(plain(syncItems([volume], { color: true, width: 80 })), ` private ✓ ${label} `, `${seconds}`);
    assert.equal(syncItems([volume], { color: false, width: 80 }), `[private synced ${label}]`, `${seconds}`);
  }
});

test("a negative synced age counts as zero", () => {
  assert.equal(syncItems([synced(-5)], { color: false, width: 80 }), "[private synced <1m]");
});

test("sync items shorten before dropping volumes from the right", () => {
  const volumes = [synced(12), ahead];
  assert.equal(plain(syncItems(volumes, { color: true, width: 25 })), " private ✓ <1m   work ↑1 ");
  assert.equal(plain(syncItems(volumes, { color: true, width: 21 })), " private ✓   work ↑1 ");
  assert.equal(plain(syncItems(volumes, { color: true, width: 12 })), " private ✓ ");
  assert.equal(syncItems(volumes, { color: true, width: 8 }), "");
});

test("syncing replaces the sync items while a forced read runs", () => {
  assert.equal(syncItems([synced(12), ahead], { color: true, width: 20, syncing: true }), "syncing…");
  assert.equal(syncItems([synced(12)], { color: true, width: 5, syncing: true }), "");
});
