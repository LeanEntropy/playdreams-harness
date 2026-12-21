// Offer delivery: an unanswered offer is named once per channel; a status line repeats until done.
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { lessonBanner, writeCandidate } from "../lesson-events.mjs";
import { deliverOffers, OFFER_STATE } from "./skill-offer-state.mjs";
import { makeTempDir } from "./test-tmp.mjs";

test("SessionStart delivers an unanswered offer once, Stop once, status lines every time", () => {
  const root = makeTempDir("pd-offers-");
  const gaps = [
    { id: "G-1", kind: "skill-gap", status: "proposed", proposedName: "hex-grid" },
    { id: "G-2", kind: "skill-gap", status: "accepted-open", proposedName: "tile-spawn" },
  ];
  for (const g of gaps) writeCandidate(root, g);
  const first = lessonBanner(root);
  assert.ok(first.some((l) => /hex-grid/.test(l)));
  const second = lessonBanner(root);
  assert.equal(second.filter((l) => /hex-grid/.test(l)).length, 0, "the offer is not repeated");
  assert.equal(second.filter((l) => /tile-spawn/.test(l)).length, 1, "a draft-owed line repeats");
  assert.equal(deliverOffers(root, gaps, "stop").filter((l) => /hex-grid/.test(l)).length, 1);
  assert.equal(deliverOffers(root, gaps, "stop").filter((l) => /hex-grid/.test(l)).length, 0);
});

test("a corrupt offer-state file never throws", () => {
  const root = makeTempDir("pd-offers-bad-");
  const p = join(root, OFFER_STATE);
  mkdirSync(dirname(p), { recursive: true });
  writeFileSync(p, "{not json");
  assert.doesNotThrow(() => deliverOffers(root, [], "sessionStart"));
  const gap = { id: "G-1", kind: "skill-gap", status: "proposed", proposedName: "hex-grid" };
  assert.equal(deliverOffers(root, [gap], "stop").length, 1);
  assert.equal(
    deliverOffers(root, [gap], "stop").length,
    1,
    "a broken file repeats, never crashes",
  );
});

test("an unknown channel is refused", () => {
  assert.throws(() => deliverOffers(makeTempDir("pd-offers-ch-"), [], "banner"), /channel/);
});
