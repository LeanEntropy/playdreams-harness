// skill-anonymize: project tokens become placeholders (longest first), and the result is already a
// fixed point of the outbound scrub, so the sha256 recorded at nomination matches what arrives.
import assert from "node:assert/strict";
import { test } from "node:test";
import { findLeak } from "../lesson-leak.mjs";
import { scrubString } from "./outbound-scrub.mjs";
import {
  anonymizeSkill,
  MAX_NOMINATION_BYTES,
  nominatedName,
  PLACEHOLDERS,
} from "./skill-anonymize.mjs";
import { stripPaths } from "./telemetry-anonymize.mjs";

const TOKENS = [
  { token: "Game/", kind: "gameDir" },
  { token: "Aurora Drift", kind: "project" },
  { token: "board.tscn", kind: "asset" },
  { token: "board", kind: "asset" },
  { token: "combo-meter", kind: "feature" },
];

test("every token is replaced with its kind's placeholder, longest first, and counted", () => {
  const { text, replaced } = anonymizeSkill(
    "In aurora-drift, open Game/scenes/board.tscn; the board shows the combo-meter. AuroraDrift again.",
    TOKENS,
  );
  assert.equal(findLeak(text, TOKENS), null);
  assert.match(text, /<game-dir>\/scenes\/<asset>/);
  assert.match(text, new RegExp(`In ${PLACEHOLDERS.project}, open`));
  assert.match(text, /the <asset> shows the <feature>\./);
  assert.deepEqual(replaced, { project: 2, asset: 2, gameDir: 1, feature: 1 });
});

test("the result is a fixed point of stripPaths + scrubString", () => {
  const { text } = anonymizeSkill("Run ./tools/a.mjs and C:\\x\\y.md; mail me@x.io.", []);
  assert.equal(scrubString(stripPaths(text), {}), text);
  assert.doesNotMatch(text, /me@x\.io|C:\\/);
});

test("invisible characters cannot hide a token", () => {
  const { text } = anonymizeSkill("Aurora\u200b Drift", TOKENS);
  assert.equal(findLeak(text, TOKENS), null);
});

test("nominatedName drops the local- prefix, or hashes a slug that names the project", () => {
  assert.equal(nominatedName("local-hex-grid", TOKENS, "b"), "hex-grid");
  assert.match(nominatedName("local-aurora-drift-grid", TOKENS, "b"), /^nominated-[0-9a-f]{8}$/);
  assert.equal(MAX_NOMINATION_BYTES, 16384);
});
