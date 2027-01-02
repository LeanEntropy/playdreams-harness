// A09: a required field holding {} or [] passed the presence checks, so "present" read as
// "populated". An empty container in a required field is refused like a missing one.
import assert from "node:assert/strict";
import { test } from "node:test";
import { citationProblems, recordProblems } from "./reference-measurements.mjs";

const cite = { clip: "clip1", frame: 2661, extraction: "clip1-native-30fps", fps: 30 };
const base = (over = {}) => ({
  id: "M-001",
  what: "tray slot width",
  value: 4,
  kind: "layout",
  aspect: "9:19.5",
  resolution: "1170x2532",
  citation: cite,
  evidenceImage: "evidence/M-001.png",
  ...over,
});
const empties = (r) => recordProblems(r, 0).filter((s) => /present but empty/.test(s));

test("the fixture's required fields, populated, raise no empty-field problem", () => {
  assert.deepEqual(empties(base()), []);
});

for (const field of ["what", "value", "evidenceImage", "aspect", "resolution"])
  for (const empty of [{}, []])
    test(`required \`${field}\` holding ${JSON.stringify(empty)} is refused`, () => {
      const found = empties(base({ [field]: empty }));
      assert.equal(found.length, 1, recordProblems(base({ [field]: empty }), 0).join("\n"));
      assert.match(found[0], new RegExp(`\`${field}\``));
    });

test("a timing record's sourceRegion and eventEdges may not be empty containers", () => {
  const r = base({ kind: "timing", sourceRegion: {}, eventEdges: [] });
  const found = empties(r).join("\n");
  assert.match(found, /`sourceRegion`/);
  assert.match(found, /`eventEdges`/);
});

test("a citation part holding {} or [] is refused like a missing one", () => {
  const p = citationProblems({ ...cite, clip: {}, extraction: [] }, "m").join("\n");
  assert.match(p, /citation is missing "clip"/);
  assert.match(p, /citation is missing "extraction"/);
});
