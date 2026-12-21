import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import {
  DEFAULTS,
  lookupUrl,
  normalizeEntry,
  normalizeName,
  resolveIdentity,
  scoreCandidate,
  searchUrl,
  storeLookup,
  versionIdentity,
} from "./store-lookup.mjs";

const raw = (over = {}) => ({
  trackId: 1001,
  bundleId: "com.studio.game",
  trackName: "Tile Garden",
  sellerName: "Meadow Studio",
  artistId: 77,
  version: "3.4.1",
  currentVersionReleaseDate: "2026-06-02T09:00:00Z",
  releaseDate: "2023-01-11T08:00:00Z",
  primaryGenreName: "Games",
  genres: ["Games", "Puzzle"],
  minimumOsVersion: "14.0",
  trackViewUrl: "https://apps.apple.com/us/app/id1001",
  ...over,
});

test("the endpoints are the documented zero-auth iTunes ones — no key, no wrapper package", () => {
  const s = searchUrl({ term: "Tile Garden", country: "gb", limit: 5 });
  assert.ok(s.startsWith("https://itunes.apple.com/search?"));
  assert.match(s, /term=Tile\+Garden/);
  assert.match(s, /country=gb/);
  assert.match(s, /entity=software/);
  assert.match(s, /limit=5/);
  assert.ok(!/(key|token|secret)/i.test(s), "the channel is key-less by design");
  assert.match(lookupUrl({ id: 1001 }), /^https:\/\/itunes\.apple\.com\/lookup\?id=1001/);
});

test("normalizeName folds diacritics, case and punctuation without merging distinct titles", () => {
  assert.equal(normalizeName("Pokémon TCG  Pocket"), "pokemon tcg pocket");
  assert.equal(normalizeName("Tile-Garden!"), "tile garden");
  assert.notEqual(normalizeName("Tile Garden"), normalizeName("Tile Garden 2"));
});

test("normalizeEntry keeps identity fields plus provenance, and nothing editorial", () => {
  const e = normalizeEntry(raw(), { country: "us", accessedAt: "2026-07-31T00:00:00Z" });
  assert.equal(e.title, "Tile Garden");
  assert.equal(e.developer, "Meadow Studio");
  assert.equal(e.liveVersion, "3.4.1");
  assert.equal(e.sourceUrl, "https://apps.apple.com/us/app/id1001");
  assert.equal(e.accessedAt, "2026-07-31T00:00:00Z");
  assert.equal(e.storefront, "apple");
  for (const editorial of ["description", "averageUserRating", "screenshotUrls"])
    assert.ok(!(editorial in e), `${editorial} is not identity — one store lookup, identity only`);
});

test("scoreCandidate is deterministic and exposes its components", () => {
  const e = normalizeEntry(raw());
  const exact = scoreCandidate(e, { title: "tile garden", developer: "meadow studio" });
  assert.equal(exact.score, 1);
  assert.equal(exact.titleScore, 1);
  assert.equal(exact.developerScore, 1);
  assert.deepEqual(
    scoreCandidate(e, { title: "Tile Garden" }),
    scoreCandidate(e, { title: "Tile Garden" }),
  );
  assert.equal(scoreCandidate(e, { title: "Tile Garden" }).developerScore, null);
  assert.ok(scoreCandidate(e, { title: "Totally Different" }).score < 0.5);
});

test("resolveIdentity RESOLVES a clear winner", () => {
  const entries = [
    raw(),
    raw({ trackId: 2, trackName: "Brick Blaster", sellerName: "Other Co" }),
  ].map((r) => normalizeEntry(r));
  const v = resolveIdentity(entries, { title: "Tile Garden", developer: "Meadow Studio" });
  assert.equal(v.status, "resolved");
  assert.equal(v.match.trackId, 1001);
});

test("two near-tied candidates are AMBIGUOUS — intake never guesses an identity", () => {
  const entries = [
    raw(),
    raw({ trackId: 2, trackName: "Tile Garden", sellerName: "Meadow Studios" }),
  ].map((r) => normalizeEntry(r));
  const v = resolveIdentity(entries, { title: "Tile Garden", developer: "Meadow Studio" });
  assert.equal(v.status, "ambiguous");
  assert.match(v.reason, /the user must pick/);
  assert.equal(v.candidates.length, 2);
  assert.equal(v.match, undefined, "an ambiguous verdict must carry no chosen match");
});

test("nothing above minScore, and an empty result set, both resolve to NONE", () => {
  const weak = resolveIdentity([normalizeEntry(raw({ trackName: "Completely Other Thing" }))], {
    title: "Tile Garden",
  });
  assert.equal(weak.status, "none");
  assert.ok(DEFAULTS.minScore > 0);
  assert.equal(resolveIdentity([], { title: "Tile Garden" }).status, "none");
});

test("source-version identity is UNKNOWN until the user says which build the footage shows", () => {
  const e = normalizeEntry(raw());
  const unknown = versionIdentity(e);
  assert.equal(unknown.state, "unknown");
  assert.equal(unknown.evidence, null);
  assert.match(unknown.reason, /not evidence about a recording/);
  assert.equal(unknown.liveVersion, "3.4.1");
  const stated = versionIdentity(e, { footageVersion: "3.2.0" });
  assert.equal(stated.state, "user-specified");
  assert.match(stated.evidence, /3\.2\.0/);
});

// ── the I/O layer: injected fetch, no test touches the network ──────────────

test("storeLookup calls fetch EXACTLY ONCE and resolves the identity", async () => {
  let calls = 0;
  const res = await storeLookup({
    title: "Tile Garden",
    developer: "Meadow Studio",
    fetchFn: async (url) => {
      calls++;
      assert.match(url, /itunes\.apple\.com\/search/);
      return { ok: true, json: async () => ({ resultCount: 1, results: [raw()] }) };
    },
  });
  assert.equal(calls, 1, "one store lookup, not a channel sweep");
  assert.equal(res.ok, true);
  assert.equal(res.status, "resolved");
  assert.equal(res.match.bundleId, "com.studio.game");
  assert.ok(res.accessedAt);
});

test("an HTTP error and a thrown fetch both degrade to `unavailable`, never to a guess", async () => {
  const http = await storeLookup({ title: "X", fetchFn: async () => ({ ok: false, status: 503 }) });
  assert.equal(http.status, "unavailable");
  assert.match(http.reason, /HTTP 503/);
  const boom = await storeLookup({
    title: "X",
    fetchFn: async () => {
      throw new Error("ENOTFOUND");
    },
  });
  assert.equal(boom.status, "unavailable");
  assert.match(boom.reason, /ENOTFOUND/);
  assert.equal(boom.ok, false);
});

test("no title is a refusal, and no request is made", async () => {
  let calls = 0;
  const res = await storeLookup({
    fetchFn: async () => {
      calls++;
      return { ok: true, json: async () => ({ results: [] }) };
    },
  });
  assert.equal(res.ok, false);
  assert.equal(calls, 0);
});

// ── the CLI's own contract (gap-log G8) ──────────────────────────────────────
// `--help` used to fall through to "a reference title is required" — an error about
// the wrong thing — and any unrecognised flag was silently ignored. Neither script on
// this path may answer a question it did not understand.

const CLI = join(dirname(fileURLToPath(import.meta.url)), "store-lookup.mjs");
const run = (args) =>
  spawnSync(process.execPath, [CLI, ...args], { windowsHide: true, encoding: "utf8" });

test("--help prints usage and exits 0; it never runs a lookup", () => {
  const r = run(["--help"]);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /usage:/);
  assert.match(r.stdout, /--title/);
  assert.doesNotMatch(r.stdout, /"status":/, "help must not emit a lookup result");
});

test("an unrecognised flag exits NONZERO with usage — never a plausible wrong answer", () => {
  const r = run(["--title", "Angry Birds", "--platform", "android"]);
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /unrecognised flag\(s\): --platform/);
  assert.match(r.stderr, /usage:/);
  // A missing --title is refused before the network is touched, with usage attached.
  const bare = run(["--country", "us"]);
  assert.notEqual(bare.status, 0);
  assert.match(bare.stderr, /--title is required/);
});
