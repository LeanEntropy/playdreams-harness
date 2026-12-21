// C2/C3 flags never refuse; C4 finds exact store duplicates (lineage included); research notes are
// leak tokens.
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { findLeak, leakInventory } from "../lesson-leak.mjs";
import { claimRefusals } from "./field-knowledge-nomination.mjs";
import { fingerprintOf } from "./field-knowledge-record.mjs";
import { indexText, STORE_INDEX } from "./field-knowledge-store.mjs";
import { DECISION_PHRASES, flagsOf, storeDuplicate } from "./lesson-flags.mjs";
import { makeTempDir } from "./test-tmp.mjs";

const put = (root, rel, text) => {
  mkdirSync(dirname(join(root, rel)), { recursive: true });
  writeFileSync(join(root, rel), text);
};

test("C2: a balancing parameter with its row value flags tuned-value; alone it does not", () => {
  const root = makeTempDir("pd-flags-");
  put(
    root,
    "docs/balancing.csv",
    "system,parameter,value,unit,type,notes\ncombat,enemy_hp,120,hp,int,\n",
  );
  assert.deepEqual(flagsOf(root, "Set enemy hp to 120 so the second wave feels fair."), [
    "tuned-value",
  ]);
  assert.deepEqual(flagsOf(root, "Raise enemy_hp gradually so the second wave feels fair."), []);
  assert.deepEqual(
    flagsOf(root, "Three waves of 120 seconds feel right for a casual session."),
    [],
  );
  assert.deepEqual(flagsOf(makeTempDir("pd-flags-none-"), "enemy hp 120"), []);
});

test("C3: each decision phrase flags decision-wording and is never a refusal", () => {
  const root = makeTempDir("pd-flags-c3-");
  for (const p of DECISION_PHRASES) {
    const claim = `Short sessions work, ${p} keep it under five minutes for commuters.`;
    assert.deepEqual(flagsOf(root, claim), ["decision-wording"], p);
    assert.deepEqual(claimRefusals(claim), [], p);
  }
});

test("C4: a fingerprint in the store is a duplicate, a one-word change is not, lineage counts", () => {
  const root = makeTempDir("pd-flags-c4-");
  const r = {
    agent: "jen",
    scope: "universal",
    genre: null,
    engine: "any",
    kind: "rule",
    claim: "A limited palette keeps sprites readable at small sizes.",
  };
  const fp = fingerprintOf(r);
  const other = fingerprintOf({
    ...r,
    claim: "A limited palette keeps icons readable at small sizes.",
  });
  const lineage = "0123456789abcdef";
  const rel = ".playdreams/knowledge/jen/universal.jsonl";
  const text = `${JSON.stringify({ ...r, fingerprint: fp, fromFingerprints: [lineage] })}\n`;
  put(root, rel, text);
  put(root, STORE_INDEX, indexText({ [rel]: text }));
  assert.equal(storeDuplicate(root, fp), true);
  assert.equal(storeDuplicate(root, lineage), true);
  assert.equal(storeDuplicate(root, other), false);
  assert.equal(storeDuplicate(makeTempDir("pd-flags-c4-empty-"), fp), false);
});

test("a claim holding a research summary verbatim is a leak hit; the finding line is not a token", () => {
  const root = makeTempDir("pd-flags-research-");
  put(
    root,
    ".playdreams/var/dani/research/store-video-length.md",
    "question: How long should the store video be\nsummary: Casual store videos under thirty seconds keep viewers\nfinding: Short store videos convert better for casual titles. [src=1]\n\nbody\n",
  );
  const inv = leakInventory(root);
  const hit = findLeak(
    "We learned that Casual store videos under thirty seconds keep viewers watching.",
    inv.tokens,
  );
  assert.equal(hit?.kind, "research");
  assert.equal(findLeak("Short store videos convert better for casual titles.", inv.tokens), null);
  assert.equal(findLeak("See store-video-length for details.", inv.tokens)?.kind, "research");
});
