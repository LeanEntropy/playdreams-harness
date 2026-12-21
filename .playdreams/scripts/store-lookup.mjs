#!/usr/bin/env node
// store-lookup — deterministic title + developer -> store-listing identity for
// the reference-game intake (plan v2 I1). ONE store lookup, for identity only:
// no wiki, no reviews, no editorial, no six-channel evidence ledger (§3).
//
// WHY NOT THE `app-store-scraper` PACKAGE. Plan §14 carries an ADOPT verdict for
// it, and that verdict is about the CHANNEL it wraps — Apple's zero-auth iTunes
// Search/Lookup endpoints — not about the package's code. Installing it would add
// a runtime dependency plus its transitive tree, which v2 forbids outright ("no
// increment carries ... a new runtime dependency", §14). The zero-dep route
// exists: the two endpoints are documented, public, key-less JSON over HTTPS, and
// Node's global `fetch` reaches them. So the channel is adopted and the wrapper
// is not. If Apple ever changes the contract, this module is the single place to
// fix — the same surface area the package would have had.
//
// EVERY refusal is a first-class outcome: two plausible listings resolve to
// `ambiguous`, never to whichever scored a hair higher.
import "./lib/script-run.mjs";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { STORE_IDENTITY } from "./paths.mjs";

export const SEARCH_ENDPOINT = "https://itunes.apple.com/search";
export const LOOKUP_ENDPOINT = "https://itunes.apple.com/lookup";
export const DEFAULTS = { country: "us", limit: 10, minScore: 0.6, margin: 0.08 };

export function searchUrl({
  term,
  country = DEFAULTS.country,
  limit = DEFAULTS.limit,
  entity = "software",
}) {
  const q = new URLSearchParams({ term, country, entity, limit: String(limit) });
  return `${SEARCH_ENDPOINT}?${q}`;
}

export function lookupUrl({ id, country = DEFAULTS.country }) {
  const q = new URLSearchParams({ id: String(id), country, entity: "software" });
  return `${LOOKUP_ENDPOINT}?${q}`;
}

// Comparison normal form: decomposed, diacritics stripped, lowercased, every
// non-alphanumeric run collapsed to one space. "Pokémon TCG Pocket" and
// "pokemon tcg  pocket" must compare equal, and neither may compare equal to
// "Pokemon TCG Pocket 2".
export function normalizeName(s) {
  return String(s ?? "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

const tokens = (s) => normalizeName(s).split(" ").filter(Boolean);

// Jaccard overlap on tokens — order-insensitive and stable.
function tokenOverlap(a, b) {
  const A = new Set(tokens(a));
  const B = new Set(tokens(b));
  if (!A.size || !B.size) return 0;
  let hit = 0;
  for (const t of A) if (B.has(t)) hit++;
  return hit / (A.size + B.size - hit);
}

function nameScore(candidate, wanted) {
  const a = normalizeName(candidate);
  const b = normalizeName(wanted);
  if (!a || !b) return 0;
  if (a === b) return 1;
  if (a.startsWith(b) || b.startsWith(a)) return 0.8;
  if (a.includes(b) || b.includes(a)) return 0.7;
  return tokenOverlap(a, b);
}

// The compact record intake keeps. Nothing here is a rating, a review, or a
// description — identity fields only, plus the provenance every claim needs.
export function normalizeEntry(raw, { country = DEFAULTS.country, accessedAt } = {}) {
  if (!raw) return null;
  return {
    storefront: "apple",
    country,
    trackId: raw.trackId ?? null,
    bundleId: raw.bundleId ?? null,
    title: raw.trackName ?? null,
    developer: raw.sellerName ?? raw.artistName ?? null,
    developerId: raw.artistId ?? null,
    liveVersion: raw.version ?? null,
    liveVersionReleasedAt: raw.currentVersionReleaseDate ?? null,
    firstReleasedAt: raw.releaseDate ?? null,
    primaryGenre: raw.primaryGenreName ?? null,
    genres: Array.isArray(raw.genres) ? raw.genres : [],
    minimumOsVersion: raw.minimumOsVersion ?? null,
    sourceUrl: raw.trackViewUrl ?? (raw.trackId ? lookupUrl({ id: raw.trackId, country }) : null),
    accessedAt: accessedAt ?? new Date().toISOString(),
  };
}

// Deterministic 0..1 match score with its components exposed, so a human
// reviewing an `ambiguous` verdict can see WHY the two candidates tied.
export function scoreCandidate(entry, { title, developer } = {}) {
  const titleScore = nameScore(entry?.title, title);
  const developerScore = developer ? nameScore(entry?.developer, developer) : null;
  const score = developerScore == null ? titleScore : 0.65 * titleScore + 0.35 * developerScore;
  return {
    score: Number(score.toFixed(4)),
    titleScore: Number(titleScore.toFixed(4)),
    developerScore: developerScore == null ? null : Number(developerScore.toFixed(4)),
  };
}

// Rank and DECIDE — or refuse. Two candidates inside `margin` of each other are
// `ambiguous` and the caller must ask the user; nothing above `minScore` is
// `none`. There is no "best guess" branch.
export function resolveIdentity(
  entries = [],
  { title, developer, minScore = DEFAULTS.minScore, margin = DEFAULTS.margin } = {},
) {
  const ranked = entries
    .filter(Boolean)
    .map((e) => ({ ...e, match: scoreCandidate(e, { title, developer }) }))
    .sort(
      (a, b) => b.match.score - a.match.score || String(a.trackId).localeCompare(String(b.trackId)),
    );
  if (!ranked.length)
    return { status: "none", reason: `no store listing matched "${title}"`, candidates: [] };
  const [top, second] = ranked;
  if (top.match.score < minScore)
    return {
      status: "none",
      reason: `best candidate "${top.title}" scored ${top.match.score} (< ${minScore}) — no confident identity`,
      candidates: ranked.slice(0, 5),
    };
  if (second && top.match.score - second.match.score < margin)
    return {
      status: "ambiguous",
      reason: `"${top.title}" (${top.match.score}) and "${second.title}" (${second.match.score}) are within ${margin} — the user must pick; intake never guesses an identity`,
      candidates: ranked.slice(0, 5),
    };
  return {
    status: "resolved",
    match: top,
    candidates: ranked.slice(0, 5),
    reason: `"${top.title}" by ${top.developer} scored ${top.match.score}`,
  };
}

// The `source-version-identity` capability dimension (§8, load-bearing). The
// store reports the LIVE version; the footage was recorded against an unknown
// one. Unless the user states which build the video shows, this is `unknown` and
// it BLOCKS — a live-version string is not evidence about a recording.
export function versionIdentity(entry, { footageVersion = null } = {}) {
  const live = entry?.liveVersion ?? null;
  if (footageVersion)
    return {
      state: "user-specified",
      evidence: `user states the footage shows version ${footageVersion}; store live version is ${live ?? "unreported"} (${entry?.sourceUrl ?? "no source url"})`,
      liveVersion: live,
      footageVersion,
    };
  return {
    state: "unknown",
    evidence: null,
    liveVersion: live,
    footageVersion: null,
    reason:
      "the store reports only the LIVE version; which build the footage shows is unstated — a live-version string is not evidence about a recording",
  };
}

// Async I/O layer. `fetchFn` is injected in tests; no test touches the network.
export async function storeLookup({
  title,
  developer,
  country = DEFAULTS.country,
  limit = DEFAULTS.limit,
  fetchFn = globalThis.fetch,
  now = () => new Date().toISOString(),
} = {}) {
  if (!title) return { ok: false, status: "none", reason: "a reference title is required" };
  const url = searchUrl({ term: developer ? `${title} ${developer}` : title, country, limit });
  let payload;
  try {
    const res = await fetchFn(url, { headers: { accept: "application/json" } });
    if (!res?.ok)
      return {
        ok: false,
        status: "unavailable",
        reason: `store lookup failed: HTTP ${res?.status ?? "?"}`,
        url,
      };
    payload = await res.json();
  } catch (e) {
    return { ok: false, status: "unavailable", reason: `store lookup failed: ${e.message}`, url };
  }
  const accessedAt = now();
  const entries = (payload?.results ?? []).map((r) => normalizeEntry(r, { country, accessedAt }));
  const verdict = resolveIdentity(entries, { title, developer });
  return {
    ok: verdict.status === "resolved",
    query: { title, developer, country },
    url,
    accessedAt,
    ...verdict,
  };
}

// ── CLI ──────────────────────────────────────────────────────────────────────

export const LOOKUP_FLAGS = new Set(["title", "developer", "country", "out", "root"]);

const USAGE = `usage:
  node store-lookup.mjs --title "<name>" [--developer "<studio>"] [--country us]
                        [--out <store-identity.json>] [--root <dir>]
  node store-lookup.mjs --help

Resolves the reference game's store identity against the iTunes search API and
writes the finding (resolved | ambiguous | none) to --out. Exits nonzero when the
identity is not resolved, and on an unrecognised flag — \`--help\` used to fall
through to "a reference title is required", which is an error about the wrong thing.`;

const entry = process.argv[1];
if (entry && import.meta.url === pathToFileURL(entry).href) {
  const argv = process.argv.slice(2);
  const flag = (n) => {
    const i = argv.indexOf(`--${n}`);
    return i >= 0 ? argv[i + 1] : undefined;
  };
  const die = (msg, code = 2) => {
    console.error(`[X] ${msg}\n\n${USAGE}`);
    process.exit(code);
  };
  if (argv[0] === "--help" || argv[0] === "-h") {
    console.log(USAGE);
    process.exit(0);
  }
  const { unknownFlags } = await import("./footage-camera.mjs");
  const stray = unknownFlags(argv, LOOKUP_FLAGS, new Set());
  if (stray.length) die(`unrecognised flag(s): ${stray.join(" ")}`);
  if (!flag("title")) die("--title is required — a reference title is what identifies the game");
  const res = await storeLookup({
    title: flag("title"),
    developer: flag("developer"),
    country: flag("country") ?? DEFAULTS.country,
  });
  const out = flag("out") ?? join(flag("root") ?? ".", STORE_IDENTITY);
  // Record a lookup that actually happened — `resolved`, `ambiguous` and `none` are all
  // findings worth keeping. A missing `--title` or an unreachable store is NOT a finding,
  // so it leaves no artifact behind to be mistaken for one later.
  if (res.url && res.status !== "unavailable") {
    mkdirSync(dirname(out), { recursive: true });
    writeFileSync(out, JSON.stringify(res, null, 2) + "\n");
  }
  console.log(JSON.stringify(res, null, 2));
  process.exit(res.ok ? 0 : 1);
}
