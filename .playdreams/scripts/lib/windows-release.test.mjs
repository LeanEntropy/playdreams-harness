// The release build end to end with stand-in programs: the .zip is made and kept whatever the checks
// find, each finding is a warning, and the release rules are the shared ones (release-policy.mjs).
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { runExport } from "../export-smoke.mjs";
import { recordUnverifiedPack } from "../newer-pack-allow.mjs";
import { SCOPE_STATE } from "../paths.mjs";
import { declareNoExternalArt } from "../placeholder-attest.mjs";
import { emptyLedger, writeLedger } from "../placeholder-ledger.mjs";
import { readRecords, recordOverride } from "../release-verify-record.mjs";
import { makeProject, PRESET_TEXT, spawnStandIn } from "./windows-build-testkit.mjs";
import { resolveWindowsPreset } from "./windows-preset.mjs";
import { releaseWindows } from "./windows-release.mjs";

// A project with no art must say so once; the release rules ask for it (placeholder-verify.mjs).
function artless(o) {
  const p = makeProject(o);
  const ledger = emptyLedger();
  declareNoExternalArt(ledger, { reason: "test project", by: "test" });
  writeLedger(p.dir, ledger);
  return p;
}
const { preset } = resolveWindowsPreset(PRESET_TEXT);
const START = { platform: "win32", cpu: "x64", spawnFn: spawnStandIn };

async function release(p, { startOpts = {}, ...o } = {}) {
  const lines = [];
  const r = await releaseWindows({
    godotBin: "godot",
    project: p.dir,
    root: p.dir,
    preset,
    log: (m) => lines.push(m),
    exportFn: (x) => runExport({ ...x, spawnFn: spawnStandIn }),
    startOpts: { ...START, ...startOpts },
    ...o,
  });
  return { ...r, lines: lines.join("\n") };
}
const zips = (p) => {
  const dir = path.join(p.dir, ".export/windows/zip");
  return existsSync(dir) ? readdirSync(dir) : [];
};
/** The .zip is there, and the findings say `re`. */
const warned = async (p, re, o) => {
  const r = await release(p, o);
  assert.equal(r.status, "pass", r.reason);
  assert.match(r.findings.join("\n"), re);
  assert.equal(zips(p).length, 2, "the .zip and its hash are kept");
  return r;
};

test("a clean project gives a .zip, its hash, and a start from the unpacked copy", async () => {
  const p = artless({ extra: { "x.dll": "d" } });
  const r = await release(p);
  assert.equal(r.status, "pass", `${r.reason}\n${r.lines}`);
  const name = "Tiny-Game-1.2-windows-x86_64.zip";
  assert.deepEqual(zips(p), [name, `${name}.sha256`]);
  assert.deepEqual(r.files, ["Tiny Game.exe", "Tiny Game.pck", "x.dll"]);
  assert.equal(readFileSync(`${r.zip}.sha256`, "utf8"), `${r.sha256}  ${name}\n`);
  const out = path.join(p.dir, ".export/windows");
  assert.match(readFileSync(path.join(out, "release-export.log"), "utf8"), /mode --export-release/);
  const cwd = /cwd (.+)/.exec(readFileSync(path.join(out, "release-start.log"), "utf8"))[1];
  assert.match(cwd, /pd-windows-zip-/, "started from the unpacked copy, not the build folder");
  assert.equal(existsSync(cwd), false, "which is removed afterwards");
  const rec = readRecords(p.dir).at(-1);
  assert.equal(rec.artifactHash, `sha256:${r.sha256}`);
  assert.equal(rec.platform, "windows");
  assert.equal(rec.packageAudit.ok, true);
  assert.equal(rec.placeholderGate.binding, "artifact");
});

test("only a build Godot could not make leaves no .zip, not even an earlier one", async () => {
  const p = artless();
  assert.deepEqual((await release(p)).findings, []);
  p.put(
    "plan.json",
    readFileSync(path.join(makeProject({ omit: "pck" }).dir, "plan.json"), "utf8"),
  );
  const r = await release(p);
  assert.equal(r.status, "fail");
  assert.match(r.reason, /Tiny Game\.pck is missing/);
  assert.deepEqual(zips(p), []);
});

test("every other finding is a warning, and the release build does not wait for one", async () => {
  await warned(
    makeProject({ game: { error: "SCRIPT ERROR: boom" } }),
    /at start: SCRIPT ERROR: boom/,
  );
  const gateFn = async () => ({ post: async () => ({ failures: ["check F-ONE/x fail"] }) });
  await warned(makeProject(), /feature check: check F-ONE\/x fail/, { gateFn });
  await warned(makeProject(), /studied game/, { leakFn: () => "files of a studied game" });
  const order = [];
  await release(makeProject(), {
    gateFn: async () => ({
      post: async () => {
        order.push("checks");
        return { failures: [] };
      },
    }),
    exportFn: (x) => {
      order.push(x.release ? "release build" : "debug build");
      return runExport({ ...x, spawnFn: spawnStandIn });
    },
  });
  assert.deepEqual(order, ["release build", "checks", "debug build"]);
});

test("an error that only a debug build reports is a warning", async () => {
  const game = { debugError: "SCRIPT ERROR: Cannot call method on a null value." };
  await warned(makeProject({ game }), /the debug build failed: 1 error.*SCRIPT ERROR/);
});

test("a pack format too new to read: built, started, and one warning that it was not checked", async () => {
  const p = makeProject({ format: 5 });
  const r = await warned(p, /content was not checked.*format version 5/);
  assert.equal(r.start.status, "pass");
  assert.match(r.lines, /package audit: 0 item\(s\) checked, NOT CHECKED/);
  assert.match(r.findings.join(), /newer-pack-allow\.mjs record-unverified --artifact ".*\.zip"/);
  const yes = recordUnverifiedPack({ file: r.zip, reason: "played it", root: p.dir });
  assert.equal(yes.ok, true, yes.message);
  const again = await release(p);
  assert.equal(again.sha256, r.sha256);
  assert.deepEqual(again.findings, []);
  assert.match(again.lines, /not checked, allowed by the user \("played it"\)/);
});

test("without the debug template the scripts are not checked, and the warning says so", async () => {
  const debugTemplate = { ok: false, reason: "missing export template x.exe" };
  await warned(artless(), /script errors were not checked: missing export template x\.exe/, {
    debugTemplate,
  });
});

test("on another system: the .zip is made, and the warning says it was not started", async () => {
  await warned(artless(), /start not checked here/, { startOpts: { platform: "linux" } });
});

test("the pack is compared with the project: main scene, autoloads, folders that must stay out", async () => {
  await warned(makeProject({ packed: { "project.binary": "x" } }), /main-scene:main\.tscn/);
  await warned(
    makeProject({ godot: '\n[autoload]\nSave="*res://save.gd"\n' }),
    /autoload:save\.gd/,
  );
  const p = makeProject({ packed: { "main.tscn.remap": "x", "tools/edit.gdc": "x" } });
  p.put(
    ".playdreams/config.json",
    JSON.stringify({ release: { forbiddenPackagePaths: ["tools"] } }),
  );
  await warned(p, /forbidden:tools/);
  assert.equal(readRecords(p.dir).at(-1).packageAudit.ok, false, "and recorded as failed");
});

test("placeholder art is a warning for a production release and says nothing for testers", async () => {
  const packed = { "main.tscn.remap": "x", ".godot/imported/hero.png-1.ctex": "art" };
  await warned(makeProject({ packed }), /art file\(s\) without an approval/);
  const r = await release(makeProject({ packed }), { track: "internal" });
  assert.doesNotMatch(r.findings.join(), /without an approval/);
});

test("only the Windows smoke build counts; an owner's approval of a hash holds on a rebuild", async () => {
  const p = artless();
  p.put(SCOPE_STATE, JSON.stringify({ targets: ["windows", "ios"] }));
  const r = await warned(p, /export smoke.*run export-smoke\.mjs/);
  const override = {
    artifactHash: `sha256:${r.sha256}`,
    store: "windows",
    track: "production",
    approvedBy: "owner",
    requirements: ["exportSmoke"],
    reason: "checked by hand",
    expiresAt: "2999-01-01T00:00:00Z",
    acknowledgedRisk: true,
  };
  recordOverride({ artifactHash: override.artifactHash, override }, { root: p.dir });
  const again = await release(p);
  assert.deepEqual(again.findings, []);
  assert.equal(again.sha256, r.sha256);
});
