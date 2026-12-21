import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import test from "node:test";
import { launchMode, readMode, recordMode, startMsOf } from "./permission-mode.mjs";
import { makeTempDir } from "./test-tmp.mjs";

const tmp = () => makeTempDir("perm-");

test("record then read round-trips; a bad pid or mode records nothing", () => {
  const root = tmp();
  try {
    assert.equal(recordMode(root, 4242, "acceptEdits", { now: () => 1_000 }), true);
    assert.deepEqual(readMode(root, 4242), {
      mode: "acceptEdits",
      at: new Date(1_000).toISOString(),
      source: "hook",
      stale: false,
    });
    assert.equal(recordMode(root, 0, "default"), false);
    assert.equal(recordMode(root, 7, "rm -rf /"), false);
    assert.equal(readMode(root, 7), null);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a null mode keeps the recorded one and refreshes the stamp", () => {
  const root = tmp();
  try {
    recordMode(root, 5, "plan", { now: () => 1_000 });
    recordMode(root, 5, null, { source: "prompt", now: () => 9_000 });
    const r = readMode(root, 5);
    assert.equal(r.mode, "plan");
    assert.equal(r.source, "prompt");
    assert.equal(r.at, new Date(9_000).toISOString());
    recordMode(root, 6, null, { source: "prompt" });
    assert.equal(readMode(root, 6).mode, "unknown");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a record older than the live process start is stale (pid reuse)", () => {
  const root = tmp();
  try {
    recordMode(root, 9, "bypassPermissions", { now: () => Date.parse("2026-12-01T00:00:00Z") });
    // FILETIME for 2026-12-10T00:00:00Z
    const ft = (Date.parse("2026-12-10T00:00:00Z") + 11_644_473_600_000) * 10_000;
    assert.equal(readMode(root, 9, { identity: `win:${ft}` }).stale, true);
    const older = (Date.parse("2026-11-01T00:00:00Z") + 11_644_473_600_000) * 10_000;
    assert.equal(readMode(root, 9, { identity: `win:${older}` }).stale, false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("startMsOf reads win, ps and linux identities", () => {
  const t = Date.parse("2026-12-10T00:00:00Z");
  assert.equal(startMsOf(`win:${(t + 11_644_473_600_000) * 10_000}`), t);
  assert.ok(Number.isFinite(startMsOf("ps:Thu Dec 10 10:00:00 2026|/usr/bin/claude")));
  assert.equal(startMsOf("linux:abc:500", { btimeMs: 1_000 }), 6_000);
  assert.equal(startMsOf("linux:abc:500"), null);
  assert.equal(startMsOf("garbage"), null);
});

test("launchMode: match never yields bypass without allowBypass", () => {
  const rec = (mode, stale = false) => ({ mode, stale });
  assert.deepEqual(launchMode({}, rec("acceptEdits")), { mode: "acceptEdits", source: "match" });
  assert.equal(launchMode({}, rec("bypassPermissions")).mode, "acceptEdits");
  assert.equal(
    launchMode({ allowBypass: true }, rec("bypassPermissions")).mode,
    "bypassPermissions",
  );
  assert.equal(launchMode({}, rec("plan")).mode, "default");
  assert.equal(launchMode({}, rec("default")).mode, "default");
  assert.equal(launchMode({}, null).mode, "default");
  assert.equal(launchMode({}, rec("acceptEdits", true)).mode, "default");
});

test("launchMode: explicit modes; bypass is refused unless allowed", () => {
  assert.deepEqual(launchMode({ permissionMode: "plan" }), { mode: "plan", source: "config" });
  assert.equal(launchMode({ permissionMode: "bypass" }).refused, true);
  assert.equal(
    launchMode({ permissionMode: "bypass", allowBypass: true }).mode,
    "bypassPermissions",
  );
});
