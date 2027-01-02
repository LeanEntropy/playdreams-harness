// The offer lines: one question per proposed gap, one status line per accepted gap until it is done.
import assert from "node:assert/strict";
import { test } from "node:test";
import { personaIds } from "./roles.mjs";
import { briefPath, draftPath, offerLines, subagentFor } from "./skill-offers.mjs";

test("a proposed gap is offered once, by name, with the approve command", () => {
  const lines = offerLines(
    [{ id: "G-1", kind: "skill-gap", status: "proposed", proposedName: "hex-grid" }],
    { exists: () => false },
  );
  assert.equal(lines.length, 1);
  assert.match(lines[0], /\[skills\].*hex-grid.*skill-author\.mjs approve G-1 --by user/);
});

test("an accepted gap says what it still owes: a draft, an install, or completion", () => {
  const gap = { id: "G-2", kind: "skill-gap", status: "accepted-open", proposedName: "tile-spawn" };
  const [owed] = offerLines([gap], { exists: () => false });
  assert.match(owed, /draft owed.*skill-author\.mjs brief G-2/);
  const [staged] = offerLines([gap], { exists: (rel) => rel === draftPath("G-2") });
  assert.match(staged, /draft staged.*skill-install\.mjs install G-2/);
  const [done] = offerLines([{ ...gap, installed: { path: "x" } }], { exists: () => false });
  assert.match(done, /installed.*skill-install\.mjs install G-2/);
});

test("lessons, closed and rejected gaps are not offered; control characters never reach a line", () => {
  const lines = offerLines(
    [
      { id: "L-1", kind: "lesson", status: "proposed" },
      { id: "G-3", kind: "skill-gap", status: "closed", proposedName: "a" },
      { id: "G-4", kind: "skill-gap", status: "rejected", proposedName: "b" },
      { id: "G-5", kind: "skill-gap", status: "proposed", proposedName: "x\u001b[2Jy\nz" },
    ],
    { exists: () => false },
  );
  assert.equal(lines.length, 1);
  assert.match(lines[0], /x\[2Jy z/);
});

test("paths and subagents", () => {
  assert.equal(draftPath("G-1"), ".playdreams/var/skill-drafts/G-1/SKILL.md");
  assert.equal(briefPath("G-1"), ".playdreams/var/skill-drafts/G-1/brief.md");
  for (const r of personaIds()) assert.equal(subagentFor(r), r);
  for (const r of ["architect", "harness", "engineering", undefined])
    assert.equal(subagentFor(r), "general-purpose");
});
