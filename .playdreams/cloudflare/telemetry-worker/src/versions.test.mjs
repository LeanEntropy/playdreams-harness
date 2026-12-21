import assert from "node:assert/strict";
import { test } from "node:test";
import {
  currentRelease,
  maxVersion,
  minorsBehind,
  outdatedProjects,
  projectVersions,
} from "./versions.js";

test("currentRelease: the pinned var wins; else the max seen; else null", () => {
  assert.equal(currentRelease({ LATEST_VERSION: "v1.170.0" }, ["1.199.0"]), "1.170.0");
  assert.equal(currentRelease({ LATEST_VERSION: "garbage" }, ["1.9.0", "1.114.3", ""]), "1.114.3");
  assert.equal(currentRelease({}, ["", "unknown"]), null);
  assert.equal(maxVersion(["1.2.10", "1.10.0", "1.9.99"]), "1.10.0");
});

test("minorsBehind counts minors, a major step as 1000, and is null for an unknown version", () => {
  assert.equal(minorsBehind("1.114.3", "1.170.0"), 56);
  assert.equal(minorsBehind("1.170.2", "1.170.0"), 0);
  assert.equal(minorsBehind("0.99.0", "1.0.0"), 901);
  assert.equal(minorsBehind("", "1.170.0"), null);
});

test("a project on 1.114.3 when the release is 1.170 is flagged; 1.161 is not; unknown is", () => {
  const rows = [
    { project: "roguelike-game", version: "1.114.3", last_seen: "2026-10-01" },
    { project: "fresh", version: "1.161.0" },
    { project: "edge", version: "1.160.0" },
    { project: "ancient", version: "" },
    { project: "manifest-less", version: "unknown" },
  ];
  const out = outdatedProjects(rows, "1.170.0");
  assert.deepEqual(
    out.map((p) => [p.project, p.reason, p.behind]),
    [
      ["ancient", "unknown", null],
      ["manifest-less", "unknown", null],
      ["roguelike-game", "behind", 56],
      ["edge", "behind", 10],
    ],
  );
  assert.equal(out[0].version, "unknown");
  // no known release: only the unknown ones can be flagged
  assert.deepEqual(
    outdatedProjects(rows, null).map((p) => p.project),
    ["ancient", "manifest-less"],
  );
});

test("projectVersions adds legacy events-only projects not already covered by project_status", () => {
  const merged = projectVersions(
    [{ project: "a", project_id: "p1", version: "1.167.0" }],
    [
      { project: "a", version: "1.100.0" },
      { project: "old", version: "1.114.3" },
    ],
  );
  assert.deepEqual(
    merged.map((r) => [r.project, r.version]),
    [
      ["a", "1.167.0"],
      ["old", "1.114.3"],
    ],
  );
});
