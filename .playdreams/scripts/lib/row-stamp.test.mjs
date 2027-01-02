// @policy-exempt: unit test of lib/row-stamp.mjs
import assert from "node:assert/strict";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import {
  compareVersions,
  harnessVersionOf,
  inVersionRange,
  roleRevOf,
  rowStamp,
  withStamp,
} from "./row-stamp.mjs";
import { makeTempDir } from "./test-tmp.mjs";

const MARKER =
  "<!-- GENERATED from .playdreams/personas/civi/agent.md role=5835c23ab03e base=f9566b2308b5 deps=e3b0c44298fc -- do not edit -->";

function tree({ manifest, marker, agents = {} } = {}) {
  const root = makeTempDir("row-stamp-");
  mkdirSync(join(root, ".playdreams"), { recursive: true });
  if (manifest !== undefined)
    writeFileSync(join(root, ".playdreams", "template-manifest.json"), manifest);
  if (marker !== undefined)
    writeFileSync(join(root, ".playdreams", "harness-version.json"), marker);
  for (const [n, t] of Object.entries(agents)) {
    mkdirSync(join(root, ".agents/skills", n), { recursive: true });
    writeFileSync(join(root, ".agents/skills", n, "role.md"), t);
  }
  return root;
}

test("harnessVersion: the manifest's templateVersion, else the installed marker, else blank", () => {
  const a = tree({
    manifest: JSON.stringify({ schemaVersion: 1, templateVersion: "1.193.4", changelog: [] }),
    marker: JSON.stringify({ version: "1.180.0" }),
  });
  const b = tree({ marker: JSON.stringify({ version: "1.192.1" }) });
  const c = tree({ manifest: "{ not json", marker: "also not json" });
  try {
    assert.equal(harnessVersionOf(a), "1.193.4");
    assert.equal(harnessVersionOf(b), "1.192.1", "dev repo without a manifest field: the marker");
    assert.equal(harnessVersionOf(c), "", "unknowable is blank, never guessed");
  } finally {
    for (const r of [a, b, c]) rmSync(r, { recursive: true, force: true });
  }
});

test("harnessVersion of this checkout is a semver", () => {
  assert.match(harnessVersionOf(), /^\d+\.\d+\.\d+/);
});

test("roleRev: a persona's marker hash; legacy marker; none for unversioned agents", () => {
  const root = tree({
    agents: {
      civi: `---\nname: civi\n---\n${MARKER}\nbody`,
      old: "<!-- GENERATED from x -- do not edit -->",
      plain: "no marker",
      "pd-implementer": "<!-- GENERATED from .playdreams/workers/pd-implementer.md -- x -->",
    },
  });
  try {
    assert.equal(roleRevOf("civi", { root }), "5835c23ab03e");
    assert.equal(roleRevOf("dispatch:civi", { root }), "5835c23ab03e");
    assert.equal(roleRevOf("playdreams:civi", { root }), "5835c23ab03e");
    assert.equal(roleRevOf("old", { root }), "legacy");
    assert.equal(roleRevOf("plain", { root }), "none");
    assert.equal(roleRevOf("general-purpose", { root }), "none");
    assert.equal(roleRevOf("dispatch:pd-implementer", { root }), "none", "not a persona");
    assert.equal(roleRevOf(undefined, { root }), "none", "the main session");
    assert.equal(roleRevOf("../../etc/passwd", { root }), "none", "never a path");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("rowStamp/withStamp fill both fields; an explicit value is kept", () => {
  const root = tree({
    manifest: JSON.stringify({ templateVersion: "1.225.0-codex.1" }),
    agents: {
      jen: "<!-- GENERATED from x role=aaaaaaaaaaa1 base=aaaaaaaaaaa2 deps=aaaaaaaaaaa3 -->",
    },
  });
  const s = rowStamp("jen", { root });
  assert.match(s.harnessVersion, /^\d+\.\d+\.\d+/);
  assert.match(s.roleRev, /^[0-9a-f]{12}$/);
  const kept = withStamp({ role: "jen", roleRev: "aaaaaaaaaaaa", harnessVersion: "1.0.0" }, "jen");
  assert.equal(kept.roleRev, "aaaaaaaaaaaa");
  assert.equal(kept.harnessVersion, "1.0.0");
});

test("version range: since inclusive, until exclusive, unstamped rows predate every version", () => {
  assert.equal(compareVersions("1.193.0", "1.192.10"), 1);
  assert.equal(compareVersions("1.193.0", "1.193.0"), 0);
  assert.equal(compareVersions("x", "1.0.0"), null);
  const rows = [{ harnessVersion: "1.192.9" }, { harnessVersion: "1.193.0" }, {}, { v: 1 }];
  const after = rows.filter((r) => inVersionRange(r, { since: "1.193.0" }));
  const before = rows.filter((r) => inVersionRange(r, { until: "1.193.0" }));
  assert.deepEqual(after, [{ harnessVersion: "1.193.0" }]);
  assert.deepEqual(before, [{ harnessVersion: "1.192.9" }, {}, { v: 1 }]);
});
