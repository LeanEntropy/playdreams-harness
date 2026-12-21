// Bench runs and scratch installs fold into one row per kind in every per-project list of the full
// central report; `all` (--all-projects) leaves them listed one by one.
import assert from "node:assert/strict";
import { test } from "node:test";
import { renderCentral } from "../telemetry-report.mjs";
import { foldCentralLists, foldGenerated, groupOf } from "./telemetry-groups.mjs";

const B1 = "20261201-075255-godot-2176b38";
const B2 = "20261124-155250-godot-1ed33b7";
const S1 = "proj-1.191.1-godot";
const S2 = "proj-1.191.1-web";

const remote = () => ({
  latestVersion: "1.200.0",
  outdated: [
    { project: "alpha", version: "1.114.3", reason: "behind", behind: 86, lastSeen: "2026-12-01" },
    { project: S1, version: "1.191.1", reason: "behind", behind: 9, lastSeen: "2026-11-22" },
    { project: S2, version: "", reason: "unknown", behind: null, lastSeen: "2026-11-23" },
  ],
  byProject: [
    { project: "alpha", n: 100, active_days: 9, last_seen: "2026-12-01" },
    { project: B1, n: 20, active_days: 1, last_seen: "2026-12-01" },
    { project: B2, n: 5, active_days: 1, last_seen: "2026-11-24" },
  ],
  reportingOff: [
    { project: S1, version: "1.191.1", off_since: "2026-11-22", last_seen: "2026-11-22" },
    { project: S1, version: "1.191.1", off_since: "2026-11-21", last_seen: "2026-11-22" },
    { project: S2, version: "1.191.1", off_since: "2026-11-23", last_seen: "2026-11-23" },
    { project: "quiet", version: "1.180.0", off_since: "2026-09-01", last_seen: "2026-09-01" },
    { project: "p-1.191.1-godot", version: "1.191.1", off_since: "2026-11-22", last_seen: "x" },
  ],
  insightRows: [
    {
      project: B1,
      version: "1.193.6",
      ts: "2026-12-01",
      category: "friction",
      severity: "info",
      observation: "o",
    },
  ],
});

test("groupOf names bench and scratch labels only", () => {
  assert.equal(groupOf(B1).label, "bench runs");
  assert.equal(groupOf(S1).label, "scratch installs");
  assert.equal(groupOf("my-game"), undefined);
  assert.equal(groupOf(undefined), undefined);
});

test("foldGenerated counts distinct labels, not rows", () => {
  const out = foldGenerated(remote().reportingOff, "project", () => ({}));
  assert.deepEqual(
    out.map((r) => r.project),
    ["quiet", "p-1.191.1-godot", "scratch installs (2)"],
  );
});

test("foldCentralLists folds outdated, per-project activity, reporting OFF and insight labels", () => {
  const f = foldCentralLists(remote());
  assert.deepEqual(f.outdated.at(-1), {
    project: "scratch installs (2)",
    version: "",
    reason: "behind",
    behind: 9,
    lastSeen: "2026-11-23",
  });
  assert.deepEqual(f.byProject.at(-1), {
    project: "bench runs (2)",
    n: 25,
    active_days: "-",
    last_seen: "2026-12-01",
  });
  assert.deepEqual(f.reportingOff.at(-1), {
    project: "scratch installs (2)",
    version: "1.191.1",
    off_since: "2026-11-21",
  });
  assert.equal(f.insightRows[0].project, "bench runs");
  assert.equal(foldCentralLists(remote(), { all: true }).byProject.length, 3, "all: untouched");
});

test("renderCentral folds every per-project list by default; all lists them; fixtures still counted", () => {
  const def = renderCentral(remote());
  assert.match(def, /OUTDATED \(2;/);
  assert.match(def, /scratch installs \(2\)\s+9\s+2026-11-23/);
  assert.match(def, /bench runs \(2\)\s+25\s+-\s+2026-12-01/);
  assert.match(def, /reporting OFF \(2 project\(s\)/);
  assert.ok(!def.includes(B1) && !def.includes(S1), "no generated label listed by default");
  assert.match(def, /\(1 upgrade-matrix fixture project\(s\) hidden/);
  const all = renderCentral(remote(), "game", { all: true });
  assert.match(all, /OUTDATED \(3;/);
  assert.match(all, new RegExp(`${B1}\\s+20`));
  assert.match(all, /reporting OFF \(4 project\(s\)/);
  assert.match(all, /\(1 upgrade-matrix fixture project\(s\) hidden/);
});
