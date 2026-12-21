import assert from "node:assert/strict";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { designDocsFor, designProvenanceVerdict } from "./design-provenance.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";
import { initState } from "./scope-state.mjs";

// A minimal VALID measurement record, copied from reference-measurements.test.mjs's fixtures — a
// `layout` constant with its aspect + resolution, which validates under schemaVersion 2.
const LEDGER = {
  schemaVersion: 2,
  measurements: [
    {
      id: "M-001",
      what: "HUD band top",
      value: 120,
      kind: "layout",
      aspect: "20:9",
      resolution: "1080x2400",
      citation: { clip: "clip1", frame: 2661, extraction: "clip1-native-30fps", fps: 30 },
      evidenceImage: "evidence/M-001.png",
    },
  ],
};

function project({ brief, ledger = LEDGER }) {
  const root = makeTempDir("dp-");
  mkdirSync(join(root, "docs"), { recursive: true });
  mkdirSync(join(root, ".playdreams/var/reference"), { recursive: true });
  if (brief !== null) writeFileSync(join(root, "docs/game-brief.md"), brief);
  if (ledger)
    writeFileSync(
      join(root, ".playdreams/var/reference/measurements.json"),
      JSON.stringify(ledger),
    );
  return root;
}
const state = initState({ name: "K", mode: "reference", lane: "production" });

test("an untagged mechanics claim FAILS; a tagged one with a real id PASSES — through the real auditDocs", () => {
  const bad = project({ brief: "# Core loop\n- pieces circulate until matched\n" });
  const v = designProvenanceVerdict({ root: bad, state });
  assert.equal(v.status, "fail");
  assert.match(v.detail, /carries no provenance tag/);
  const good = project({
    brief:
      "# Core loop\n- pieces circulate until matched [observed M-001]\n- boosters exist [unknown-unfilmed]\n",
  });
  assert.equal(designProvenanceVerdict({ root: good, state }).status, "pass");
  for (const r of [bad, good]) rmSync(r, { recursive: true, force: true });
});

test("[observed] with a nonexistent id, or with NO ledger on disk, FAILS — the ledger is always supplied", () => {
  const ghost = project({ brief: "# Core loop\n- x [observed M-999]\n" });
  assert.match(designProvenanceVerdict({ root: ghost, state }).detail, /M-999.*does not contain/);
  const noLedger = project({ brief: "# Core loop\n- x [observed M-001]\n", ledger: null });
  assert.match(designProvenanceVerdict({ root: noLedger, state }).detail, /no measurement ledger/);
  for (const r of [ghost, noLedger]) rmSync(r, { recursive: true, force: true });
});

test("no design document is UNVERIFIABLE; an audit exception is UNVERIFIABLE (never pass)", () => {
  const empty = project({ brief: null });
  assert.equal(designProvenanceVerdict({ root: empty, state }).status, "unverifiable");
  const boom = project({ brief: "# Core loop\n- x [user-specified]\n" });
  assert.equal(
    designProvenanceVerdict({
      root: boom,
      state,
      audit: () => {
        throw new Error("EIO");
      },
    }).status,
    "unverifiable",
  );
  for (const r of [empty, boom]) rmSync(r, { recursive: true, force: true });
});

test("designDocsFor lists only existing docs/ files", () => {
  const root = project({ brief: "# b" });
  mkdirSync(join(root, "docs/features"), { recursive: true });
  writeFileSync(join(root, "docs/features/feature-a.md"), "# f");
  assert.deepEqual(designDocsFor({ root }), ["docs/features/feature-a.md", "docs/game-brief.md"]);
  rmSync(root, { recursive: true, force: true });
});
