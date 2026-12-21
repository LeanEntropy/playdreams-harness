import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { stampCaptureSidecar } from "./capture-provenance.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";
import {
  acceptFile,
  fileProblem,
  loadManifest,
  recordPlacements,
  shotProvenanceItem,
} from "./store-shot-provenance.mjs";

const CLI = join(dirname(fileURLToPath(import.meta.url)), "store-shot-provenance.mjs");
const SPEC = {
  assets: [
    { key: "phoneScreenshots", dir: "images/phoneScreenshots" },
    { key: "icon", file: "images/icon.png" },
  ],
};

// A captured raw frame with its sidecar, placed (copied) into a fastlane slot and recorded.
function placed(origin, { name = "1.png" } = {}) {
  const project = makeTempDir("shot-prov-");
  const raw = join(project, "shots", "01.png");
  const dest = join(project, "fastlane", "images", "phoneScreenshots", name);
  mkdirSync(dirname(raw), { recursive: true });
  mkdirSync(dirname(dest), { recursive: true });
  writeFileSync(raw, "captured-bytes");
  if (origin) stampCaptureSidecar(raw, { origin, input: "posed", root: project });
  writeFileSync(dest, "flattened-bytes");
  recordPlacements(project, [{ dest, source: raw }]);
  const present = { assets: { phoneScreenshots: [{ path: dest }], icon: [{ path: "x" }] } };
  return { project, raw, dest, present };
}

test("an engine capture placed unchanged passes", () => {
  const { project, present } = placed("engine-capture");
  const item = shotProvenanceItem({ spec: SPEC, present, project });
  assert.equal(item.status, "ok");
  assert.equal(item.required, false);
  assert.deepEqual(item.problems, []);
});

test("concept, render and motion-reference origins warn, naming the fix and the owner override", () => {
  for (const origin of ["concept", "render", "motion-reference"]) {
    const { project, present } = placed(origin);
    const item = shotProvenanceItem({ spec: SPEC, present, project });
    assert.equal(item.status, "warn", origin);
    assert.equal(item.required, false, "a warning never blocks");
    assert.match(item.problems[0].problem, new RegExp(`origin is ${origin}, not gameplay`));
    assert.match(item.problems[0].override, /store-shot-provenance\.mjs accept .*1\.png --reason/);
    assert.match(item.detail, /marketing-shots\.mjs capture/);
  }
});

test("bytes changed after place, a missing sidecar, an absent record and a moved source each warn", () => {
  const a = placed("engine-capture");
  writeFileSync(a.dest, "edited-after-place");
  assert.match(shotProvenanceItem({ spec: SPEC, ...a }).problems[0].problem, /bytes changed/);

  const b = placed(null);
  assert.match(
    shotProvenanceItem({ spec: SPEC, ...b }).problems[0].problem,
    /no provenance sidecar/,
  );

  const c = placed("engine-capture");
  const other = join(dirname(c.dest), "2.png");
  writeFileSync(other, "copied-in-by-hand");
  c.present.assets.phoneScreenshots.push({ path: other });
  const item = shotProvenanceItem({ spec: SPEC, ...c });
  assert.equal(item.problems.length, 1);
  assert.match(item.problems[0].problem, /no provenance record/);

  const d = placed("engine-capture");
  writeFileSync(d.raw, "recaptured-over");
  recordPlacements(d.project, [{ dest: d.dest, source: d.raw }]);
  assert.match(shotProvenanceItem({ spec: SPEC, ...d }).problems[0].problem, /no longer matches/);
});

test("the owner override accepts a file at its current bytes; a later edit voids it", () => {
  const { project, dest, present } = placed("concept");
  assert.throws(() => acceptFile(project, dest, ""), /--reason is required/);
  acceptFile(project, dest, "key art approved as a marketing slide");
  assert.equal(shotProvenanceItem({ spec: SPEC, present, project }).status, "ok");
  writeFileSync(dest, "changed");
  assert.equal(shotProvenanceItem({ spec: SPEC, present, project }).status, "warn");
});

test("fileProblem: unknown origin warns; the manifest survives a corrupt file as empty", () => {
  assert.match(
    fileProblem({ sha256: "x", provenance: { origin: "unknown" } }, "x"),
    /origin unknown/,
  );
  const project = makeTempDir("shot-prov-corrupt-");
  mkdirSync(join(project, ".playdreams", "var", "dani"), { recursive: true });
  writeFileSync(join(project, ".playdreams", "var", "dani", "store-shot-provenance.json"), "{");
  assert.deepEqual(loadManifest(project), { version: 1, files: {} });
});

test("the CLI accept refuses without a reason and records with one", () => {
  const { project } = placed("render");
  const file = "fastlane/images/phoneScreenshots/1.png";
  const bad = spawnSync(process.execPath, [CLI, "accept", file, "--project", project], {
    encoding: "utf8",
    windowsHide: true,
  });
  assert.equal(bad.status, 2);
  assert.match(bad.stderr, /--reason is required/);
  const ok = spawnSync(
    process.execPath,
    [CLI, "accept", file, "--reason", "owner ok", "--project", project],
    { encoding: "utf8", windowsHide: true },
  );
  assert.equal(ok.status, 0, ok.stderr);
  assert.equal(loadManifest(project).files[file].accepted.reason, "owner ok");
});
