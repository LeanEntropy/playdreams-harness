// Deterministic Stage-4 file-ownership classifier.
//
// In Stage 4 the Visual track (Jen) and the Dev track (the implementation dispatch) run in
// parallel WITHOUT locks, partitioned spatially. This classifier makes that
// partition deterministic + testable: given a repo-relative path it returns
// which track owns it, so the orchestrator can verify two parallel features
// write DISJOINT sets before dispatching them concurrently.
//
//   "jen"    — Visual track owns it.
//   "dev"    — Gameplay track owns it.
//   "dani"   — Growth track owns it (store listing text + store images).
//   "civi"   — Design state (economy model, feature contracts, her var dir).
//   "shared" — Neither track owns it outright; needs Dev->Jen sequencing
//              within one feature, never co-written.
//
// The rules are the registry's ordered `pathRules` (.playdreams/personas/roles.json, the manual's
// Stage-4 partition): first match wins, so Dani's art/marketing/ is listed before Jen's art/.

import "./lib/script-run.mjs";
import { randomBytes } from "node:crypto";
import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { GRANT_TTL_MS, roleBindingFor } from "./lib/ownership-dispatch.mjs";
import { ambiguousRemedy, sourceRemedy } from "./lib/ownership-remedy.mjs";
import { matchRoleId, pathRules, trackIds } from "./lib/roles.mjs";
import { blockedByTrack, ownerTextByTrack } from "./lib/roles-derive.mjs";
import { ACTIVE_TRACK, resolveRead, TRACK_CLAIMS_DIR } from "./paths.mjs";

// One matcher per registry rule, in order (prefix | basename | regex on the repo-relative path).
const RULES = pathRules().map((r) => {
  if (r.prefix) return { owner: r.owner, hit: (p) => p.startsWith(r.prefix) };
  if (r.basename) return { owner: r.owner, hit: (_p, base) => base === r.basename };
  const re = new RegExp(r.regex);
  return { owner: r.owner, hit: (p) => re.test(p) };
});

/**
 * @param {string} relPath repo-relative path (forward or back slashes)
 * @param {string} [gameDir] the game subdir (config.gameDir, default "."). When the
 *   game lives under e.g. `Game/`, its code arrives as `Game/scripts/x.gd`; strip
 *   that prefix so the same rules classify it. Harness paths (`.playdreams/var/jen/…`)
 *   never carry the prefix, so they are unaffected.
 * @returns {string} the owning track (a registry `tracks` entry) or "shared"
 */
export function classifyPath(relPath, gameDir = ".") {
  let p = String(relPath).replace(/\\/g, "/").replace(/^\.\//, "");
  const g = String(gameDir).replace(/\\/g, "/").replace(/^\.\//, "").replace(/\/+$/, "");
  if (g && g !== "." && (p === g || p.startsWith(g + "/"))) {
    p = p.slice(g.length).replace(/^\//, "");
  }
  const base = p.split("/").pop() ?? "";

  for (const rule of RULES) if (rule.hit(p, base)) return rule.owner;

  // --- Shared (needs Dev->Jen sequencing) ---
  return "shared";
}

// Track marker: var/state/active-track.json records the active single-writer persona so the
// ownership-guard PreToolUse hook can enforce the partition for INLINE persona work. It is
// fail-open: absent/orchestrator/unknown => nothing blocked (the orchestrator legitimately
// writes across tracks). It answers "who is the MAIN SESSION acting as" and nothing more —
// the moment work is dispatched it is the wrong signal for "who is writing this file", which
// is what track CLAIMS (below) exist to say. Never flip it to write and restore it after.
export const TRACK_MARKER = ACTIVE_TRACK;

// Path-classes each active track must NOT write. orchestrator/unknown is intentionally absent.
// Exported so the TRACKS ↔ BLOCKED_BY_TRACK ↔ trackForAgent agreement is a TEST rather than a
// convention: the three lists disagreeing is what let a `dev` identity fail open (see trackForAgent).
// Every track is fenced off every other track's paths (registry `tracks`).
export const BLOCKED_BY_TRACK = blockedByTrack();
const OWNER_OF = ownerTextByTrack();

// The tracks a WRITER can be. Anything else (orchestrator, general-purpose, unknown) is
// deliberately absent from BLOCKED_BY_TRACK and therefore fails open.
export const TRACKS = trackIds();

// Given the active track (or a LIST of candidate tracks — see resolveWriters) and a
// repo-relative path, decide whether the write violates single-writer ownership. Pure +
// testable. orchestrator / null / unknown never blocks (fail open). gameDir
// (config.gameDir, default ".") lets a game nested under e.g. Game/ classify correctly.
//
// HOW A LIST IS DECIDED. Candidates are alternative answers to "who is writing this?", not
// concurrent writers, and they fall into two kinds:
//
//   UNCONSTRAINED candidate (orchestrator / unknown — absent from BLOCKED_BY_TRACK). Somebody
//   who may legitimately write anything might be the writer, so nothing is refused: the whole
//   decision FAILS OPEN. This is the guard's founding contract and it is not negotiable — a
//   live Jen claim must never start blocking the orchestrator's own gameplay edits.
//
//   PERSONA candidates only. Unanimity to ALLOW: if any persona candidate may not write the
//   path, the write is refused.
//     * every candidate blocked  — a plain single-writer refusal;
//     * candidates DISAGREE      — ambiguous identity, and refused rather than excused. Two
//       personas are genuinely active (an inline adoption marker plus a live dispatch claim,
//       or two claims) and the guard cannot tell which is writing. Excusing the write on the
//       one candidate that happens to own the path is what turned two active personas into NO
//       partition at all: inline Civi wrote Jen's art/ unblocked because a Jen dispatch held a
//       claim. Refusing is loud and one command from resolved; allowing is silent and corrupts
//       the artifact. The reason string carries both remedies.
export function ownershipDecision(activeTrack, relPath, gameDir = ".", { source } = {}) {
  const cls = classifyPath(relPath, gameDir);
  const candidates = (Array.isArray(activeTrack) ? activeTrack : [activeTrack]).filter(Boolean);
  if (!candidates.length) return { block: false, cls }; // no signal at all
  const personas = candidates.filter((t) => BLOCKED_BY_TRACK[t]);
  if (personas.length !== candidates.length) return { block: false, cls }; // an unconstrained writer may be the one writing
  const blocking = personas.filter((t) => BLOCKED_BY_TRACK[t].has(cls));
  if (!blocking.length) return { block: false, cls }; // every candidate may write it
  const ambiguous = blocking.length !== personas.length;
  const permitted = personas.filter((t) => !blocking.includes(t));
  const who =
    blocking.length === 1
      ? `active track '${blocking[0]}'`
      : ambiguous
        ? `candidate writers (${blocking.join(", ")})`
        : `every candidate writer (${blocking.join(", ")})`;
  // `source` (resolveWriters' answer) only picks the remedy wording — never the decision.
  const remedy = ambiguous
    ? ambiguousRemedy(personas, permitted, blocking)
    : sourceRemedy(source, blocking, TRACKS);
  return {
    block: true,
    cls,
    tracks: blocking,
    ambiguous,
    reason:
      `${who} must not write ${OWNER_OF[cls] ?? cls}-owned ${relPath} — request it via your ` +
      `Task result's nextSteps (single-writer ownership). ${remedy}`,
  };
}

// ── Per-agent track claims ────────────────────────────────────────────────────────────────
// One file per claimant under var/state/track-claims/, so a dispatched persona can assert
// "I am Jen" WITHOUT read-modify-writing the one session-global marker (the flip-write-restore
// workaround that both blocked the orchestrator's own edits and defeated the guard).
// Claims EXPIRE: a dispatch that dies without releasing must not widen the partition forever.
export const CLAIM_TTL_MS = GRANT_TTL_MS; // Claims and dispatch records share a six-hour backstop.

function claimsDir(root = ".") {
  return join(root, TRACK_CLAIMS_DIR);
}

// Live (non-expired) claims, newest first. Never throws: an absent/unreadable dir is "none".
export function readClaims(root = ".", { now = Date.now(), ttlMs = CLAIM_TTL_MS } = {}) {
  let names;
  try {
    names = readdirSync(claimsDir(root)).filter((n) => n.endsWith(".json"));
  } catch {
    return [];
  }
  const out = [];
  for (const n of names) {
    try {
      const c = JSON.parse(readFileSync(join(claimsDir(root), n), "utf8"));
      if (!TRACKS.includes(c.track)) continue;
      const ts = Date.parse(c.ts ?? "");
      if (Number.isFinite(ts) && now - ts > ttlMs) continue; // expired
      out.push({ id: c.id ?? n.replace(/\.json$/, ""), track: c.track, ts: c.ts ?? null });
    } catch {
      /* a malformed claim widens nothing — skip it */
    }
  }
  return out.sort((a, b) => String(b.ts).localeCompare(String(a.ts)));
}

export function writeClaim(
  track,
  { root = ".", id = randomBytes(6).toString("hex"), now = () => new Date() } = {},
) {
  if (!TRACKS.includes(track))
    throw new Error(`unknown track "${track}" (one of: ${TRACKS.join(", ")})`);
  const rec = { id, track, ts: now().toISOString() };
  mkdirSync(claimsDir(root), { recursive: true });
  writeFileSync(join(claimsDir(root), `${id}.json`), JSON.stringify(rec) + "\n");
  return rec;
}

export function releaseClaim(id, { root = "." } = {}) {
  if (!id || /[\\/]/.test(id)) return false; // never let an id escape the claims dir
  try {
    rmSync(join(claimsDir(root), `${id}.json`), { force: true });
    return true;
  } catch {
    return false;
  }
}

// Map a runtime-supplied agent identity onto a track. Returns null for anything that is not a
// TRACK — the orchestrator, an unknown name — because those legitimately write across the
// partition and must fail open.
//
// Resolved from TRACKS itself, never a hand-listed subset: this used to name jen/civi/dani only,
// while TRACKS and BLOCKED_BY_TRACK both carried `dev` as a real, claimable, constrained track. A
// runtime identity of `dev` therefore resolved to null → runtime-nonpersona → no candidates → the
// whole decision failed OPEN, letting a dev-track writer modify Jen-owned paths. The three lists
// are now pinned to agree by a test.
// A team member's name (`jen-ui`, `dani@team`) or a namespaced definition (`playdreams:jen`) maps
// onto the track it leads with (insights A13); a name that also names a second track stays null.
export function trackForAgent(agent) {
  return matchRoleId(agent, { ids: TRACKS }); // lib/roles.mjs: the one identity parser
}

// WHO is performing this write, as a list of candidate tracks (see ownershipDecision).
// Precedence:
//   1. Runtime persona first, then the writer's sidecar and dispatch binding. Never use
//      tool_input.subagent_type, which identifies the recipient of a Task call.
//   2. CLAIMS ∪ MARKER — every live claim plus the session-global adoption marker. Union,
//      because without runtime identity the hook genuinely cannot tell which of them is
//      writing, and guessing wrong is what broke real work. The union is the CANDIDATE SET,
//      not a licence: ownershipDecision requires unanimity among persona candidates to allow,
//      so a second live persona can no longer excuse the first one's cross-partition write.
//      A non-persona marker ("orchestrator") is still an unconstrained candidate and still
//      fails the whole decision open.
export function resolveWriters(payload = {}, { root, now = Date.now() } = {}) {
  const runtime = trackForAgent(payload.agent_type ?? payload.subagent_type ?? payload.agent?.type);
  if (runtime) return { tracks: [runtime], source: "runtime" };
  const binding = roleBindingFor(payload, { root, now });
  if (binding?.track === "dev") return { tracks: ["dev"], source: "dispatch-binding" };
  if (binding?.role === "reviewer") return { tracks: [], source: "dispatch-reviewer" };
  // An unbound runtime identity must never inherit another writer's inline marker.
  if (payload.agent_type ?? payload.subagent_type ?? payload.agent?.type)
    return { tracks: [], source: "runtime-nonpersona" };
  const claims = readClaims(root, { now });
  const marker = readTrack(root);
  const tracks = [...new Set([marker, ...claims.map((c) => c.track)])].filter(Boolean);
  return { tracks, source: claims.length ? "claims+marker" : "marker" };
}

// Read the active track (defaults to "orchestrator" when the marker is absent/unreadable).
//
// Root stays "." — i.e. the CALLER's cwd — on purpose, and writeTrack matches it. The
// PreToolUse gate family (ownership-guard, engine-gate, template-scan-gate) is uniformly
// cwd-rooted: ownership-guard's own path classification and gameDir lookup both use
// process.cwd(), and HARNESS_PROJECT_DIR-aware callers pass a root explicitly. Rooting only
// this one function at the install dir would split that model — the guard would classify a
// path against one tree and read the marker from another. Callers that know their project
// root (the SessionStart dispatcher) pass it.
export function readTrack(root = ".") {
  try {
    const j = JSON.parse(readFileSync(resolveRead(join(root, TRACK_MARKER)), "utf8"));
    return typeof j.track === "string" && j.track ? j.track : "orchestrator";
  } catch {
    return "orchestrator";
  }
}

// Record the active track (written by the /jen /civi /orchestrator commands; reset at SessionStart).
// Root pairs with readTrack — see the note there for why both stay cwd-relative. This one does
// mkdirSync(recursive), so every caller on a hook path passes its project root EXPLICITLY rather
// than leaning on the default; SessionStart is the one hook that calls it.
export function writeTrack(track, root = ".") {
  const p = join(root, TRACK_MARKER);
  mkdirSync(dirname(p), { recursive: true });
  writeFileSync(p, JSON.stringify({ track }) + "\n");
}

const entry = process.argv[1];
if (entry && pathToFileURL(entry).href === import.meta.url) {
  const [cmd, val] = process.argv.slice(2);
  // Civi starting (adopted or dispatched) folds the design-log lanes in first, same process. Lazy.
  if ((cmd === "--set-track" || cmd === "--claim-track") && val === "civi")
    import("./lib/civi-auto-merge.mjs").then((m) => m.mergeOnCiviStart()).catch(() => {});
  if (cmd === "--set-track") {
    writeTrack(val || "orchestrator");
    console.log(`[ownership] active track: ${val || "orchestrator"}`);
  } else if (cmd === "--get-track") {
    console.log(readTrack());
  } else if (cmd === "--claim-track") {
    // For a DISPATCHED persona: assert your own track without touching the session-global
    // marker. Print the id; release it when the dispatch ends.
    let rec;
    try {
      rec = writeClaim(val);
    } catch (e) {
      console.error(`[ownership] ${e.message}`);
      process.exit(2);
    }
    console.log(
      `[ownership] claimed track '${rec.track}' as ${rec.id} — release with: --release-track ${rec.id}`,
    );
  } else if (cmd === "--release-track") {
    if (!val) {
      console.error("[ownership] --release-track requires the claim id printed by --claim-track");
      process.exit(2);
    }
    releaseClaim(val);
    console.log(`[ownership] released claim ${val}`);
  } else if (cmd === "--list-claims") {
    const claims = readClaims();
    console.log(claims.length ? JSON.stringify(claims) : "[ownership] no live track claims");
  } else {
    console.error(
      `usage: ownership.mjs --set-track <${[...TRACKS, "orchestrator"].join("|")}> | --get-track\n` +
        `       ownership.mjs --claim-track <${TRACKS.join("|")}> | --release-track <id> | --list-claims`,
    );
    process.exit(2);
  }
}
