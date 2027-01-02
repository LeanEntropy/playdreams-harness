// skill-draft-gate: an approved gap with no draft blocks the turn ONCE with the full drafting dispatch,
// then never again; a staged draft or an install checkpoint owes no block.
import assert from "node:assert/strict";
import nodeFs, { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { readCandidate, writeCandidate } from "../scripts/lesson-events.mjs";
import { draftPath } from "../scripts/lib/skill-offers.mjs";
import { makeTempDir } from "../scripts/lib/test-tmp.mjs";
import { runSkillDraftGate } from "./skill-draft-gate.mjs";

const write = (root, rel, text) => {
  const p = join(root, rel);
  mkdirSync(dirname(p), { recursive: true });
  writeFileSync(p, text);
};

function acceptedGap(id, { withDraft = false, ...fields } = {}) {
  const root = makeTempDir("pd-draft-gate-");
  write(root, ".playdreams/config.json", "{}\n");
  writeCandidate(root, {
    id,
    kind: "skill-gap",
    status: "accepted-open",
    role: "civi",
    proposedName: "hex-grid",
    queryKey: "grid hex",
    acceptedAt: "2026-01-01T00:00:00.000Z",
    ...fields,
  });
  if (withDraft) write(root, draftPath(id), "---\nname: local-hex-grid\n---\n");
  return root;
}

const tier = () => "opus";

test("an installed-but-unfinished gap owes no draft block", () => {
  const root = acceptedGap("G-1", { installed: { path: "x", sha256: "y", at: "z" } });
  assert.equal(runSkillDraftGate({ cwd: root }).block, false);
});

test("an accepted gap with no draft blocks once, then never again", () => {
  const root = acceptedGap("G-1");
  const first = runSkillDraftGate({ cwd: root });
  assert.equal(first.block, true);
  assert.match(first.payload.reason, /skill-authoring/);
  assert.match(first.payload.reason, /G-1/);
  assert.equal(runSkillDraftGate({ cwd: root }).block, false);
});

test("a staged draft owes no block", () => {
  const root = acceptedGap("G-1", { withDraft: true });
  assert.equal(runSkillDraftGate({ cwd: root }).block, false);
});

test("the block carries the whole dispatch and stamps draftNudgedAt first", () => {
  const root = acceptedGap("G-2", { role: "jen" });
  const r = runSkillDraftGate({ cwd: root, resolveTier: tier, now: () => "2026-11-11T00:00:00Z" });
  assert.equal(r.gapId, "G-2");
  assert.equal(r.payload.decision, "block");
  for (const want of [
    /subagent: jen/,
    /model: opus/,
    /skill-drafts\/G-2\/brief\.md/,
    /skill-install\.mjs install G-2/,
  ])
    assert.match(r.payload.reason, want);
  assert.equal(readCandidate(root, "G-2").draftNudgedAt, "2026-11-11T00:00:00Z");
});

test("a router failure still blocks, naming the router command instead of a tier", () => {
  const root = acceptedGap("G-3");
  const r = runSkillDraftGate({
    cwd: root,
    resolveTier: () => {
      throw new Error("router down");
    },
  });
  assert.equal(r.block, true);
  assert.match(r.payload.reason, /model-router\.mjs implement/);
});

test("with stamp:false the gate reports but records nothing, so a stand-down loses no nudge", () => {
  const root = acceptedGap("G-4");
  assert.equal(runSkillDraftGate({ cwd: root, resolveTier: tier, stamp: false }).block, true);
  assert.equal(readCandidate(root, "G-4").draftNudgedAt, undefined);
  assert.equal(runSkillDraftGate({ cwd: root, resolveTier: tier }).block, true);
});

test("a store it cannot stamp fails open: no block", () => {
  const root = acceptedGap("G-5");
  const fsLike = {
    ...nodeFs,
    writeFileSync: () => {
      throw new Error("read-only");
    },
  };
  assert.equal(runSkillDraftGate({ cwd: root, resolveTier: tier, fsLike }).block, false);
});
