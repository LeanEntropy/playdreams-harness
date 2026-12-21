// THE STRUCTURAL LEAK CHECK: every token class by name (asset families, ledger features, the
// game dir, the project name), every WRITTEN field, the bounded inventory and its truncation
// (unverifiable, never a pass). Promotion itself is in lesson-promote.test.mjs.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { addCandidate } from "./lesson-add.mjs";
import { approve } from "./lesson-apply.mjs";
import { recordPreview } from "./lesson-approve.mjs";
import { readCandidate, recordEvent, writeCandidate } from "./lesson-events.mjs";
import {
  assertNoLeak,
  clearLeakCache,
  findLeak,
  leakInventory,
  leakTokens,
} from "./lesson-leak.mjs";
import { promote, promotedEvent } from "./lesson-promote.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";
import { HARNESS_INSIGHTS, TELEMETRY_LOG } from "./paths.mjs";
import { clearIdentityCache } from "./project-identity.mjs";

const NOW = () => "2026-09-03T12:00:00.000Z";
const EVENT = "gate:B_gdd:pending>approved";
const okRun = (argv) => ({ ok: true, argv, output: "" });

const write = (root, rel, text) => {
  mkdirSync(join(root, rel, ".."), { recursive: true });
  writeFileSync(join(root, rel), text);
};

/** A project with a name, a game dir, a feature doc and engine files — every token class. */
function project() {
  const root = makeTempDir("pd-lesson-promote-");
  clearLeakCache();
  clearIdentityCache();
  write(root, ".playdreams/config.json", JSON.stringify({ gameDir: "Game", engine: "godot" }));
  write(
    root,
    ".playdreams/var/state/scope-state.json",
    JSON.stringify({ project: { name: "Aurora Drift" }, feature: { id: "f-12" } }),
  );
  write(root, "docs/features/near-win-continue.md", "# feature\n");
  write(root, "Game/scenes/tilebag.tscn", "[gd_scene]\n");
  write(root, "Game/scripts/moonwell.gd", "extends Node\n");
  write(root, "Game/art/skybird-logo.svg", "<svg/>\n");
  write(root, "Game/audio/thunderclap.ogg", "");
  write(root, "Game/data/loadouts.json", "{}\n");
  recordEvent(root, { kind: "gate", name: "B_gdd", from: "pending", to: "approved" }, { now: NOW });
  recordEvent(
    root,
    { kind: "feature", name: "f-7", from: "planned", to: "built", attempt: 0 },
    { now: NOW },
  );
  return root;
}

function candidate(root, { role = "architect", lesson = "Say what changed before the diff.", id }) {
  return addCandidate(
    root,
    { role, event: EVENT, lesson, evidence: EVENT },
    { now: NOW, id, session: "s1" },
  ).candidate;
}
/** add → show → approve: an applied lesson ready to promote. */
function applied(root, over) {
  const c = candidate(root, over);
  recordPreview(root, c.id, { now: NOW });
  approve(root, c.id, { by: "user", now: NOW, run: okRun });
  return c;
}

const queue = (root) =>
  existsSync(join(root, HARNESS_INSIGHTS))
    ? readFileSync(join(root, HARNESS_INSIGHTS), "utf8")
        .trim()
        .split("\n")
        .filter(Boolean)
        .map((l) => JSON.parse(l))
    : [];
const _telemetry = (root) =>
  existsSync(join(root, TELEMETRY_LOG))
    ? readFileSync(join(root, TELEMETRY_LOG), "utf8")
        .trim()
        .split("\n")
        .map((l) => JSON.parse(l))
    : [];

test("the leak check refuses each token class by name — new asset families and ledger features included", () => {
  const root = project();
  const cases = [
    ["Game/scripts is where a new script goes.", "Game/", "gameDir"],
    ["Aurora Drift proved the pattern.", "Aurora Drift", "project"],
    ["Feature f-12 needed three fix attempts.", "f-12", "feature"],
    ["Feature f-7 was built in one go.", "f-7", "feature"],
    ["The near-win-continue doc was wrong.", "near-win-continue", "feature"],
    ["tilebag.tscn had no owner.", "tilebag.tscn", "asset"],
    ["moonwell never ran under the smoke.", "moonwell", "asset"],
    ["The skybird-logo was too small on phones.", "skybird-logo", "asset"],
    ["thunderclap.ogg clipped on Android.", "thunderclap.ogg", "asset"],
    ["loadouts drove every menu.", "loadouts", "asset"],
  ];
  let n = 0;
  for (const [lesson, token, kind] of cases) {
    const id = `L-leak-${n++}`;
    applied(root, { id, lesson });
    assert.throws(
      () => promote(root, id, { by: "user" }),
      (e) =>
        e.message.includes(`"${token}"`) && e.message.includes(`(${kind})`) ? true : e.message,
      `${lesson} must be refused naming ${token}`,
    );
  }
  assert.deepEqual(queue(root), [], "a refused promotion writes nothing");
});

test("every WRITTEN field is leak-checked — a clean lesson with a leaking suggestion is refused", () => {
  const root = project();
  const c = applied(root, { id: "L-sug", lesson: "Name the artifact a review is about." });
  writeCandidate(root, { ...readCandidate(root, c.id), suggestion: "Move it under Game/scripts." });
  assert.throws(
    () => promote(root, "L-sug", { by: "user" }),
    /the suggestion names project content — "Game\/" \(gameDir\)/,
  );
  writeCandidate(root, {
    ...readCandidate(root, c.id),
    suggestion: "",
    fix: "Rename tilebag.tscn.",
  });
  assert.throws(() => promote(root, "L-sug", { by: "user" }), /the fix names project content/);
  assert.deepEqual(queue(root), []);
  // The event id is never written in clear — only its kind and a hash.
  assert.deepEqual(promotedEvent("feature:f-12:reviewed>fixed#2"), {
    kind: "feature",
    hash: createHash("sha1").update("feature:f-12:reviewed>fixed#2").digest("hex"),
  });
  assert.equal(promotedEvent(""), undefined);
});

test("the leak inventory: new extensions, .json under the game dir only, ledger features, truncation", () => {
  const root = project();
  const tokens = leakTokens(root);
  const has = (token, kind) => tokens.some((t) => t.kind === kind && t.token === token);
  assert.ok(has("tilebag.tscn", "asset"), "a full basename is always a token");
  assert.ok(has("skybird-logo.svg", "asset") && has("thunderclap.ogg", "asset"));
  assert.ok(has("loadouts.json", "asset"), ".json under the game dir is project data");
  assert.ok(has("f-7", "feature"), "a feature the EVENT LEDGER recorded, not only the current one");
  assert.ok(!tokens.some((t) => t.token === "config.json"), "harness config is not an asset");
  const inv = leakInventory(root);
  assert.equal(inv.truncated, false);
  assert.equal(inv.fileCount, 5);
  const cut = leakInventory(root, { budget: 2 });
  assert.equal(cut.truncated, true);
  assert.equal(cut.fileCount, 2);
});

test("a truncated inventory makes promotion UNVERIFIABLE, never a pass", () => {
  const root = project();
  applied(root, { id: "L-tr", lesson: "An absent input is unverifiable, never a pass." });
  clearLeakCache();
  assert.throws(
    () => assertNoLeak("anything at all", root, { budget: 2 }),
    (e) =>
      e.unverifiable === true &&
      /asset inventory truncated at 2 files; raise the cap/.test(e.message),
  );
  clearLeakCache();
  assert.equal(
    promote(root, "L-tr", { by: "user", now: NOW }).ok,
    true,
    "a full inventory clears it",
  );
});

test("the leak check passes text that names no project content, and skips generic stems", () => {
  const root = project();
  applied(root, {
    id: "L-clean",
    lesson: "A player never sees the level select when the scene fails to load; say so.",
  });
  const r = promote(root, "L-clean", { by: "user", now: NOW });
  assert.equal(r.ok, true);
  assert.equal(r.identitySource, "scope-state");
  assert.equal(r.approvalSource, "cli");
});

test("a research note's summary is a leak token without its trailing punctuation", () => {
  const root = makeTempDir("leak-research-");
  mkdirSync(join(root, ".playdreams/var/jen/research"), { recursive: true });
  writeFileSync(
    join(root, ".playdreams/var/jen/research/palette-study.md"),
    "question: Which palette size reads best on phones?\nsummary: Sixteen hues kept the hero readable on small screens.\n\nbody\n",
  );
  const tokens = leakInventory(root).tokens.filter((t) => t.kind === "research");
  assert.ok(tokens.some((t) => t.token === "Sixteen hues kept the hero readable on small screens"));
  assert.ok(tokens.some((t) => t.token === "Which palette size reads best on phones"));
  assert.throws(
    () =>
      assertNoLeak(
        "Sixteen hues kept the hero readable on small screens, because extra hues blur.",
        root,
      ),
    /research/,
  );
});

test("a project name is matched across separator and case variants, both directions", () => {
  const variants = [
    "Aurora Drift",
    "Aurora-Drift",
    "Aurora_Drift",
    "AuroraDrift",
    "aurora.drift",
    "AURORA DRIFT",
    "aurora - drift",
    "Aurora​Drift",
  ];
  for (const stored of ["Aurora Drift", "Aurora-Drift", "aurora_drift", "AuroraDrift"]) {
    const tokens = [{ token: stored, kind: "project" }];
    for (const v of variants)
      assert.ok(findLeak(`We saw it in ${v} last week.`, tokens), `${stored} vs ${v}`);
    assert.equal(findLeak("An aurora drifts over the map.", tokens), null, stored);
    assert.equal(findLeak("Auroral drift is a myth.", tokens), null, stored);
  }
});

test("identifier tokens (feature, asset) match separator variants but not prose words", () => {
  const tokens = [
    { token: "near-win-continue", kind: "feature" },
    { token: "skybird-logo", kind: "asset" },
  ];
  for (const v of [
    "near_win_continue",
    "NearWinContinue",
    "near.win.continue",
    "NEAR-WIN-CONTINUE",
  ])
    assert.equal(findLeak(`The ${v} doc was wrong.`, tokens)?.token, "near-win-continue", v);
  assert.equal(findLeak("skybird_logo was small.", tokens)?.token, "skybird-logo");
  assert.equal(findLeak("Offer a near win, then continue.", tokens), null);
  assert.equal(findLeak("A skybird logo on a splash screen.", tokens), null);
});

test("promotion refuses a separator-variant project name", () => {
  const root = project();
  for (const [i, v] of ["Aurora-Drift", "Aurora_Drift", "AuroraDrift", "aurora.drift"].entries()) {
    const id = `L-sep-${i}`;
    applied(root, { id, lesson: `${v} proved the pattern.` });
    assert.throws(() => promote(root, id, { by: "user" }), /"Aurora Drift" \(project\)/, v);
  }
  assert.deepEqual(queue(root), []);
});

test("a research slug is an identifier: separator variants hit, the same words as prose do not", () => {
  const tokens = [{ token: "listing-video", kind: "research" }];
  assert.equal(findLeak("See listing_video for the numbers.", tokens)?.token, "listing-video");
  assert.equal(findLeak("Store listing video under 30 s converts better.", tokens), null);
});
