import assert from "node:assert/strict";
import { test } from "node:test";
import {
  formatStatus,
  gitReleaseVersion,
  readVersionState,
  resolveHarnessVersion,
} from "./harness-status.mjs";

// fsLike stub: a { relPathSuffix: text } map, matched by suffix so the joined absolute path works
// on both separators.
const fakeFs = (files) => ({
  readFileSync(p) {
    const hit = Object.keys(files).find((k) => String(p).replaceAll("\\", "/").endsWith(k));
    if (!hit) throw new Error(`ENOENT ${p}`);
    return files[hit];
  },
});

test("a clean install reports the version and says nothing about preservation", () => {
  const out = formatStatus({
    version: "1.97.0",
    commit: "abcdef1234567",
    updatedAt: "2026-07-20T10:00:00.000Z",
    preservedModules: [],
  });
  assert.match(out, /harness: v1\.97\.0 \(abcdef1\) — updated 2026-07-20/);
  assert.ok(!/customized|OLDER/.test(out), "silent when nothing was held back — the common case");
});

test("a mixed tree says so — the version number alone would be a false claim", () => {
  // Once an update deliberately preserves modules, "v1.97.0" describes a tree that is still
  // running the project's older code. That has to be inspectable rather than invisible.
  const out = formatStatus({
    version: "1.97.0",
    preservedModules: [".playdreams/scripts/emit-godot.mjs", ".playdreams/engine-maps/godot.json"],
  });
  assert.match(out, /2 harness module\(s\) you customized are running OLDER code/);
  assert.match(out, /\.playdreams\/scripts\/emit-godot\.mjs/);
  assert.match(out, /\.harness-new/, "and points at the sidecar that resolves it");
});

test("a long preserved list is truncated rather than flooding /game-status", () => {
  const many = Array.from({ length: 14 }, (_, i) => `.playdreams/scripts/m${i}.mjs`);
  const out = formatStatus({ version: "1.97.0", preservedModules: many });
  assert.match(out, /… and 4 more/);
  assert.equal(out.split("\n").filter((l) => l.includes("/m")).length, 10);
});

test("resolveHarnessVersion prefers the tracked manifest, then the install marker, then a release commit", () => {
  const git = () => "1.50.0";
  // a stale marker never outranks the manifest (the v1.177.0-vs-v1.180.1 banner bug)
  const both = fakeFs({
    "harness-version.json": JSON.stringify({ version: "1.177.0" }),
    "template-manifest.json": JSON.stringify({ templateVersion: "1.180.1" }),
  });
  assert.equal(resolveHarnessVersion("/p", { fsLike: both, git }), "1.180.1");
  // manifest absent -> the marker
  const markerOnly = fakeFs({ "harness-version.json": JSON.stringify({ version: "1.107.0" }) });
  assert.equal(resolveHarnessVersion("/p", { fsLike: markerOnly, git }), "1.107.0");
  // neither -> the newest chore(release) commit
  assert.equal(resolveHarnessVersion("/p", { fsLike: fakeFs({}), git }), "1.50.0");
});

test("resolveHarnessVersion is fail-soft: garbage, no git, and a throwing git all yield null", () => {
  const nullGit = () => null;
  assert.equal(resolveHarnessVersion("/p", { fsLike: fakeFs({}), git: nullGit }), null);
  // a corrupt marker/manifest must not throw — fall through, don't crash the banner
  const corrupt = fakeFs({
    "harness-version.json": "{not json",
    "template-manifest.json": "{nope",
  });
  assert.equal(resolveHarnessVersion("/p", { fsLike: corrupt, git: nullGit }), null);
  const boom = () => {
    throw new Error("git not on PATH");
  };
  assert.equal(resolveHarnessVersion("/p", { fsLike: fakeFs({}), git: boom }), null);
  // and a marker with no version field is not a version
  const noVersion = fakeFs({ "harness-version.json": JSON.stringify({ envKeysSeen: [] }) });
  assert.equal(resolveHarnessVersion("/p", { fsLike: noVersion, git: nullGit }), null);
});

test("gitReleaseVersion returns null off a repo instead of throwing", () => {
  assert.equal(gitReleaseVersion("/definitely/not/a/repo"), null);
});

test("an un-stamped project reports honestly instead of throwing", () => {
  assert.match(formatStatus(null), /version not recorded/);
  assert.equal(readVersionState("/definitely/not/a/project"), null);
  // A pre-Item-2 stamp simply has no preservedModules key.
  assert.match(formatStatus({ version: "1.90.0" }), /^harness: v1\.90\.0$/);
});
