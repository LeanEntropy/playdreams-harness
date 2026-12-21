import assert from "node:assert/strict";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path, { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { spawnSync } from "./lib/env-child.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";
import {
  claimsItem,
  extractClaims,
  loadVocabulary,
  matchClaim,
  termsFromMarkdown,
  tokens,
} from "./store-claims.mjs";
import { gatherPresent } from "./store-deploy.mjs";
import { loadSpec } from "./store-spec.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));

const GDD = `# Pebble Garden — Game Design Document

**Status:** approved (Gate B)

## Pillars
1. **Calm** — no timers, no punishing fail states.

## Core loop
Tap a pebble -> it moves to the tray -> three of a kind clear.

## Systems
- **Tray:** slot count is a parameter.
- **Progression:** a hand-made board sequence.

## Features
| ID | Feature | Status |
|---|---|---|
| F-CORE | Core matching loop | done |
| F-HINTS | Hints and undos | in progress |

## Out of scope (v1)
### Multiplayer
Leaderboards, timers, energy systems.
`;

const STREAK = `# F-STREAK — Daily streak reward

**Status:** in design
**Aliases:** daily gift, login bonus

Play one board a day to grow a streak.
`;

function project(listing) {
  const tmp = makeTempDir("store-claims-");
  mkdirSync(join(tmp, "docs", "features"), { recursive: true });
  writeFileSync(join(tmp, "docs", "GDD.md"), GDD);
  writeFileSync(join(tmp, "docs", "features", "F-STREAK.md"), STREAK);
  const loc = join(tmp, "fastlane", "metadata", "android", "en-US");
  mkdirSync(loc, { recursive: true });
  writeFileSync(join(loc, "title.txt"), "Pebble Garden");
  writeFileSync(join(loc, "short_description.txt"), "A calm matching puzzle");
  writeFileSync(join(loc, "full_description.txt"), listing);
  return tmp;
}

const MATCHING = `Pebble Garden is a calm puzzle for a short break.

FEATURES
• Match three pebbles to clear the garden
• Use hints and undos when you are stuck
- Collect a daily gift every day
★ Hundreds of hand-made boards with rising progression
🌿 Relaxing, beautiful and easy to learn
`;

const INVENTED = `${MATCHING}• Battle friends in live PvP tournaments
`;

test("vocabulary: headings, bold labels, feature-table cells and aliases; out of scope excluded", () => {
  const terms = termsFromMarkdown(GDD);
  for (const t of ["Core loop", "Tray", "Core matching loop", "Hints and undos", "Calm"])
    assert.ok(terms.includes(t), `term ${t}`);
  assert.ok(!terms.some((t) => /multiplayer|leaderboard/i.test(t)), "out of scope never counts");
  assert.ok(!terms.some((t) => /Game Design Document/.test(t)), "the GDD title names no feature");
  const f = termsFromMarkdown(STREAK, { featureDoc: true });
  assert.deepEqual(
    f.sort(),
    ["F-STREAK — Daily streak reward", "daily gift", "login bonus"].sort(),
  );
  const front = termsFromMarkdown(
    "---\ntitle: Weather\naliases:\n  - rain days\ntags:\n  - x\n---\n# W\n",
    {
      featureDoc: true,
    },
  );
  assert.deepEqual(front.sort(), ["W", "Weather", "rain days"].sort());
});

test("normalization folds case, plurals, -ing and punctuation", () => {
  assert.deepEqual(tokens("Matching HINTS, undos!"), ["match", "hint", "undo"]);
});

test("matchClaim: a feature term, an alias, generic copy, and an invented feature", () => {
  const dir = project(MATCHING);
  try {
    const vocab = loadVocabulary(dir);
    assert.ok(matchClaim("Use hints when stuck", vocab));
    assert.equal(matchClaim("Collect a login bonus", vocab).source, "docs/features/F-STREAK.md");
    assert.equal(matchClaim("Relaxing, beautiful and easy to learn", vocab).matched, "generic");
    assert.equal(matchClaim("Battle friends in live PvP tournaments", vocab), null);
    assert.equal(
      matchClaim("Global multiplayer leaderboards", vocab),
      null,
      "out-of-scope stays out",
    );
    assert.ok(
      matchClaim("Battle friends in live PvP tournaments", vocab, [tokens("pvp tournaments")]) ===
        null,
      "an allowlisted phrase only clears its own words",
    );
    assert.equal(matchClaim("Live PvP", vocab, [tokens("live pvp")]).matched, "generic");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("extractClaims reads only bullets of en-* long descriptions, with file:line", () => {
  const dir = project(MATCHING);
  try {
    const play = loadSpec("play");
    const claims = extractClaims(play, gatherPresent(play, dir));
    assert.equal(claims.length, 5);
    assert.equal(claims[0].file, "fastlane/metadata/android/en-US/full_description.txt");
    assert.equal(claims[0].line, 4);
    assert.match(claims[4].text, /^Relaxing/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("claimsItem: matching listing passes, invented feature fails and names the claim + fix", () => {
  const play = loadSpec("play");
  const ok = project(MATCHING);
  const bad = project(INVENTED);
  try {
    const good = claimsItem({ spec: play, present: gatherPresent(play, ok), projectDir: ok });
    assert.equal(good.status, "ok", JSON.stringify(good.unmatched));
    const r = claimsItem({ spec: play, present: gatherPresent(play, bad), projectDir: bad });
    assert.equal(r.status, "fail");
    assert.equal(r.required, true);
    assert.equal(r.unmatched.length, 1);
    assert.equal(r.unmatched[0].claim, "Battle friends in live PvP tournaments");
    assert.match(r.unmatched[0].fix, /Aliases/);
    assert.match(r.unmatched[0].fix, /claim-allowlist\.txt/);
    assert.match(r.unmatched[0].fix, /remove the claim/);
  } finally {
    rmSync(ok, { recursive: true, force: true });
    rmSync(bad, { recursive: true, force: true });
  }
});

test("claimsItem: no GDD is unverifiable (a manual reminder), never a silent pass", () => {
  const play = loadSpec("play");
  const dir = project(INVENTED);
  rmSync(join(dir, "docs"), { recursive: true, force: true });
  try {
    const r = claimsItem({ spec: play, present: gatherPresent(play, dir), projectDir: dir });
    assert.equal(r.status, "manual");
    assert.match(r.detail, /unverifiable/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("store-deploy validate carries the storeClaims item and blocks on an invented feature", () => {
  const run = (dir) => {
    const r = spawnSync(
      process.execPath,
      [join(HERE, "store-deploy.mjs"), "validate", "--store", "play", "--project", dir],
      { cwd: dir, encoding: "utf8", harnessChild: true },
    );
    return JSON.parse(r.stdout);
  };
  const ok = project(MATCHING);
  const bad = project(INVENTED);
  try {
    const good = run(ok);
    assert.equal(good.items.find((i) => i.key === "storeClaims").status, "ok");
    assert.ok(!good.summary.blocked.includes("storeClaims"));
    const r = run(bad);
    const item = r.items.find((i) => i.key === "storeClaims");
    assert.equal(item.status, "fail");
    assert.ok(r.summary.blocked.includes("storeClaims"));
    assert.equal(item.unmatched[0].claim, "Battle friends in live PvP tournaments");
  } finally {
    rmSync(ok, { recursive: true, force: true });
    rmSync(bad, { recursive: true, force: true });
  }
});

function appleListing(dir, text) {
  const loc = join(dir, "fastlane", "metadata", "en-US");
  mkdirSync(loc, { recursive: true });
  writeFileSync(join(loc, "description.txt"), text);
}

test("uploads that send listing text block; binary-only, promotion, TestFlight and notes-only are exempt", async () => {
  const { uploadClaimsBlock } = await import("./store-deploy.mjs");
  const ok = project(MATCHING);
  const bad = project(INVENTED);
  appleListing(ok, MATCHING);
  appleListing(bad, INVENTED);
  const args = (dir, store, extra = {}) => ({
    store,
    project: dir,
    metadataRoot: dir,
    toolchainRoot: dir,
    publishMetadata: true,
    ...extra,
  });
  try {
    for (const store of ["play", "apple"]) {
      const spec = loadSpec(store);
      const r = uploadClaimsBlock(args(bad, store), spec);
      assert.equal(r?.status, "claims_blocked", store);
      assert.equal(r.unmatched[0].claim, "Battle friends in live PvP tournaments");
      assert.equal(uploadClaimsBlock(args(ok, store), spec), null, `${store} matching passes`);
      // No listing text sent: binary-only upload, promotion, TestFlight (none pass --publish-metadata).
      assert.equal(uploadClaimsBlock(args(bad, store, { publishMetadata: false }), spec), null);
      assert.equal(
        uploadClaimsBlock(args(bad, store, { publishMetadata: false, testflight: true }), spec),
        null,
      );
      assert.equal(
        uploadClaimsBlock(args(bad, store, { releaseNotesOnly: true }), spec),
        null,
        "a changelog-only push carries no description",
      );
    }
  } finally {
    rmSync(ok, { recursive: true, force: true });
    rmSync(bad, { recursive: true, force: true });
  }
});

test("store-testflight is exempt: a beta build sends no listing text", async () => {
  const { run } = await import("./store-testflight.mjs");
  const bad = project(INVENTED);
  appleListing(bad, INVENTED);
  const lines = [];
  const opts = { env: {}, log: (l) => lines.push(l), error: (l) => lines.push(l) };
  try {
    assert.equal(await run(["--ipa", join(bad, "x.ipa"), "--project", bad, "--dry-run"], opts), 0);
    assert.doesNotMatch(lines.join("\n"), /PvP tournaments/);
  } finally {
    rmSync(bad, { recursive: true, force: true });
  }
});

test("bundle (manual-upload tiers) marks storeClaims blocked in the report and checklist", () => {
  const bad = project(INVENTED);
  try {
    const r = spawnSync(
      process.execPath,
      [join(HERE, "store-deploy.mjs"), "bundle", "--store", "play", "--project", bad],
      { cwd: bad, encoding: "utf8", harnessChild: true },
    );
    const res = JSON.parse(r.stdout);
    assert.ok(res.blocked.includes("storeClaims"), JSON.stringify(res.blocked));
    const md = readFileSync(join(res.outDir, "CHECKLIST.md"), "utf8");
    assert.match(md, /Listing claims trace to the GDD/);
    assert.match(md, /PvP tournaments/);
  } finally {
    rmSync(bad, { recursive: true, force: true });
  }
});
