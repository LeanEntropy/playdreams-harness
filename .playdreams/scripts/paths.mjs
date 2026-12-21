// Single source of truth for every harness path that lives in a project tree.
//
// PURE module: imports nothing from the harness (only node builtins), so any
// script or hook can import it with zero circular-import risk.
//
// All exports are RELATIVE to a project root — consumers join them with the
// root they operate on (`process.cwd()`, a `projectDir`, a `targetRoot`, ...).
//
// LAYOUT: all per-project harness STATE lives under `.playdreams/var/` (the one
// mutable subtree of the harness home; everything else under `.playdreams/` is
// immutable framework). The pre-restructure layout scattered this state across
// `.civi/`, `.jen/`, `tracking/`, `docs/companion/`, `memory/`,
// `docs/session-notes.md` at the project root — those are the LEGACY_* paths,
// kept here for the migration tool and a one-release read-fallback so a project
// updated before it migrates is never stranded.
//
// GAME / FRAMEWORK-CANONICAL paths (`screenshots/`, `MEMORY.md`,
// `.playdreams/personas/jen/ART_ETHOS.md`) are centralized for reference but are
// NOT relocated — a game owns the first two; the framework owns the third.

import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

// The one mutable subtree of the harness home. Never a manifest-managed path, so
// the installer/updater never overwrites it.
export const VAR_DIR = ".playdreams/var";

// ── state roots (under .playdreams/var/) ──
export const STATE_DIR = `${VAR_DIR}/state`;
// Project-local scratch (transient, gitignored) and regenerable or harvested-later caches. The
// harness never writes project data to OS temp or the home dir (lib/project-tmp.mjs; enforced by
// no-out-of-project-storage.test.mjs).
export const TMP_DIR = `${VAR_DIR}/tmp`;
export const CACHE_DIR = `${VAR_DIR}/cache`;
export const JEN_DIR = `${VAR_DIR}/jen`;
export const CIVI_DIR = `${VAR_DIR}/civi`;
export const DANI_DIR = `${VAR_DIR}/dani`;
// The engine-scoped engineering role's working dir (its learning log; committed with the game).
export const ENGINEERING_DIR = `${VAR_DIR}/engineering`;
export const TRACKING_DIR = `${VAR_DIR}/tracking`;
export const COMPANION_DIR = `${VAR_DIR}/companion`;
export const MEMORY_DIR = `${VAR_DIR}/memory`;

// ── scope / gate state (was .civi/…) ──
export const SCOPE_STATE = `${STATE_DIR}/scope-state.json`;
export const ACTIVE_TRACK = `${STATE_DIR}/active-track.json`;
// One record per LIVE session (`session-<id>.json`), written by the SessionStart hook from the
// `session_id` the runtime puts on stdin. Several sessions legitimately share a project, so this
// is a directory rather than a single file; records are swept after 24h (session-record.mjs).
export const SESSIONS_DIR = `${STATE_DIR}/sessions`;
// Per-agent track CLAIMS (ownership.mjs --claim-track). One file per claimant, so
// concurrent dispatches never read-modify-write a single shared value the way the
// session-global ACTIVE_TRACK marker forces them to. Runtime state, gitignored with
// the rest of var/state/.
export const TRACK_CLAIMS_DIR = `${STATE_DIR}/track-claims`;
export const FEATURE_VERIFY = `${STATE_DIR}/feature-verify.json`;
export const DESIGN_VERIFY = `${STATE_DIR}/design-verify.json`;
export const GAME_PILLARS = `${STATE_DIR}/game-pillars.json`;
export const RECONCILE_PENDING = `${STATE_DIR}/reconcile-pending`;
export const RECONCILE_SEEN = `${STATE_DIR}/.reconcile-seen`;
export const ONBOARDING_REPORT = `${STATE_DIR}/onboarding-report.json`;
// Its human-readable twin, beside it — never in docs/ (inside res:// for a repo-root Godot game).
export const ONBOARDING_REPORT_MD = `${STATE_DIR}/onboarding-report.md`;
// What slack-deliver.mjs last posted, per channel — the record its retention pass
// prunes against so a free workspace's 5 GB is not filled with superseded builds.
// Runtime state, gitignored: losing it costs one un-pruned file, never a delivery.
export const SLACK_DELIVERY = `${STATE_DIR}/slack-delivery.json`;
// Hook-liveness canary counters (hook-liveness.mjs): proof the PreToolUse and
// Stop hook processes are actually being invoked by the runtime. Gitignored —
// per-machine runtime state, never a design artifact.
export const HOOK_LIVENESS = `${STATE_DIR}/hook-liveness.json`;
// The warm-worktree state-sync BASELINE, written into a fresh worktree when the
// warmer copies the gate ledger and the design contracts in (warm-worktree.mjs
// WORKTREE_STATE_FILES). Records, per file, the hash BOTH trees held at warm-up,
// so `--sync-back` can tell "changed in the worktree" from "changed in both" and
// refuse the second rather than silently overwrite a gate stamp. Lives beside the
// state it describes, so it is gitignored with it and a worktree deletion takes it.
export const WORKTREE_SYNC_MANIFEST = `${STATE_DIR}/.worktree-sync.json`;

// ── economy model (Civi single-writes the JSON; docs/economy/ is a generated,
// gitignored projection of it — CSV bundle + results + SVG charts) ──
export const ECONOMY_MODEL = `${STATE_DIR}/economy-model.json`;
export const ECONOMY_DIR = "docs/economy";
export const ECONOMY_CSV_DIR = `${ECONOMY_DIR}/csv`;
export const ECONOMY_RESULTS_DIR = `${ECONOMY_CSV_DIR}/results`;
export const ECONOMY_CHARTS_DIR = `${ECONOMY_DIR}/charts`;
// Google Sheets round-trip sync manifest (local state, never committed): folder id, per-table
// Drive file ids, per-table content hashes. Written by economy-sheets.mjs record-push.
export const ECONOMY_SHEETS_MANIFEST = `${STATE_DIR}/economy-sheets.json`;

// ── Civi working data ──
// Civi's immutable numbered design log (ADR-style: supersede, never edit). AUTHORED,
// so it is COMMITTED with the game — exactly the treatment GROWTH_LOG gets below, and
// for the same reason: `var/state/` is ignored by the installer's gitignore block (and
// by this repo's own .gitignore), so a log kept there materializes in no git worktree
// and is unreachable by the very agent that single-writes it, while the harness
// simultaneously mandates that implementation agents work in worktrees. Its previous
// `var/state/` home is kept as a read-fallback via RELOCATED_FILES below.
export const DESIGN_LOG = `${CIVI_DIR}/design-log.md`;

// ── Jen working data (was .jen/…) ──
export const COST_LEDGER = `${JEN_DIR}/cost-ledger.jsonl`;
export const ART_DIRECTION = `${JEN_DIR}/art-direction.json`;
export const ART_ETHOS_OVERRIDE = `${JEN_DIR}/art-ethos.md`;
export const TASTE_APPROVED = `${JEN_DIR}/taste/approved.jsonl`;
export const ASSET_SOURCES = `${JEN_DIR}/asset-sources.json`;
// Jen's project-local art LEARNING log — the Jen-side analogue of DESIGN_LOG / GROWTH_LOG.
// Only ever appended by an APPROVED lesson (lesson-apply.mjs); authored, so committed with the
// game. NOT art-ethos.md: that file, when present, REPLACES the canonical ethos wholesale
// (jen-config.mjs resolveEthosPath), so a lesson appended there would silently drop the ethos.
export const ART_LOG = `${JEN_DIR}/art-log.md`;
// The engineering role's learning log: approved tool and code-technique lessons for this engine.
export const ENGINEERING_LOG = `${ENGINEERING_DIR}/engineering-log.md`;

// ── the lesson channel (lesson-events / lesson-propose / lesson-apply) ──
// Source-event ledger: one line per scope-state TRANSITION (keyed on the edge, never the
// state). Runtime state, gitignored with the rest of var/state/.
export const LESSON_EVENTS = `${STATE_DIR}/lesson-events.jsonl`;
// Candidate lessons awaiting the owner's approval, their audit trail and rollback pre-images.
export const LESSONS_DIR = `${VAR_DIR}/lessons`;
export const LESSON_AUDIT = `${LESSONS_DIR}/audit.jsonl`;
export const LESSON_ROLLBACK_DIR = `${LESSONS_DIR}/rollback`;

// ── Dani working data (store presence: shot list, listing notes, normalized shots) ──
export const SHOT_LIST = `${DANI_DIR}/shot-list.json`;
export const LISTING_NOTES = `${DANI_DIR}/listing-notes.md`;

// ── Dani growth layer: the authored model + the measured cohorts (both Dani
// single-writes) and the GENERATED review results (gitignored projection). ──
export const GROWTH_MODEL = `${DANI_DIR}/growth-model.json`;
export const GROWTH_OBSERVATIONS = `${DANI_DIR}/growth-observations.json`;
export const GROWTH_RESULTS_DIR = `${DANI_DIR}/results`;
export const GROWTH_REVIEW = `${GROWTH_RESULTS_DIR}/growth-review.json`;
// Dani's project-local growth LEARNING log (the Dani-side analogue of Civi's
// design-log.md): durable per-game growth judgment, appended over time. Authored,
// so it is COMMITTED with the game — unlike the generated results/ beside it, and
// unlike anything under var/state/, which the installer's gitignore block ignores.
export const GROWTH_LOG = `${DANI_DIR}/growth-log.md`;

// ── reference-game intake (the THIRD way to start a game: name + developer +
// reference links + a gameplay video). Generated, per-project working data —
// never authored by hand, and the frames/ subdir is scratch that no agent reads. ──
export const REFERENCE_DIR = `${VAR_DIR}/reference`;
export const REFERENCE_FRAMES_DIR = `${REFERENCE_DIR}/frames`;
export const STORE_IDENTITY = `${REFERENCE_DIR}/store-identity.json`;
// THE LEGACY single-clip analysis path. Kept because `intake-state.json` in a real project still
// points at it and its tamper token attests those exact bytes — renaming it would invalidate a
// working intake to tidy a filename.
export const FOOTAGE_ANALYSIS = `${REFERENCE_DIR}/footage-analysis.json`;
// THE PER-CLIP CONVENTION. One directory, one file per clip, named by the clip id and nothing else.
// It replaces the ad-hoc sidecars a multi-clip project grew by hand — this project wrote
// `footage-analysis.json`, `footage-analysis-clip2.json`, `footage-analysis-clip03.json` and
// `footage-analysis-clip04.json`: three spellings of one idea, `clip2` vs `clip03` among them, and
// three of seven clips with no analysis at all. A convention a script computes cannot drift.
export const REFERENCE_ANALYSIS_DIR = `${REFERENCE_DIR}/analysis`;
export const referenceAnalysisPath = (clipId) => `${REFERENCE_ANALYSIS_DIR}/${clipId}.json`;
// Where a persisted canonical frame sweep lives IN THE PROJECT, and the tracked index that says
// where every clip's sweep can be found or how to restore it (see reference-corpus.mjs).
export const REFERENCE_SWEEPS_DIR = `${REFERENCE_FRAMES_DIR}/sweeps`;
export const REFERENCE_FRAME_ROOTS = `${REFERENCE_DIR}/frame-roots.json`;
export const CAPABILITY_MATRIX = `${REFERENCE_DIR}/capability-matrix.json`;
// The genre document the pd-game-design-knowledge MCP returned, saved VERBATIM so the
// clip catalogue is derived by a parser rather than by a model's recollection of it.
export const GENRE_DOC = `${REFERENCE_DIR}/genre-doc.md`;
export const CLIP_PLAN = `${REFERENCE_DIR}/clip-plan.json`;
// The extraction registry footage-sweep.mjs writes to — the ONE producer of the
// `extraction` field every four-part (clip, frame, extraction, fps) citation
// requires (gap-log G2/G24: three unnamed frame sets of one clip existed before
// this had a producer). Keyed by extraction name; see footage-sweep.mjs for shape.
export const EXTRACTIONS_REGISTRY = `${REFERENCE_DIR}/extractions.json`;

// ── /read-video reads (video-read.mjs) ──
// A read is a self-contained record under its own clip-id directory, deliberately OUTSIDE
// `REFERENCE_DIR`: migrateReferenceClips (scope-state-clips.mjs) folds EXTRACTIONS_REGISTRY
// into the gate ledger's clip corpus, so a read sharing it would silently join the reference
// game's corpus. Per-read also means deleting a read directory deletes everything about it.
export const VIDEO_READS_DIR = `${VAR_DIR}/video-reads`;
export const videoReadDir = (clipId) => `${VIDEO_READS_DIR}/${clipId}`;
export const videoReadExtractions = (clipId) => `${videoReadDir(clipId)}/extractions.json`;

// ── behavioural fidelity (run-fidelity.mjs) ──
// The AUTHORED declaration of what the game must do when played — one file, committed with the
// game, because it is a design claim and not runtime state (the same treatment DESIGN_LOG and
// GROWTH_LOG get, and for the same reason: `var/state/` is gitignored and an authored file kept
// there materialises in no worktree). The `results/` sibling beside it is GENERATED and is
// gitignored, exactly like Dani's growth results.
export const FIDELITY_DIR = `${VAR_DIR}/fidelity`;
export const FIDELITY_INVARIANTS = `${FIDELITY_DIR}/invariants.json`;
export const FIDELITY_RESULT = `${FIDELITY_DIR}/results/fidelity-run.json`;

// ── telemetry (was tracking/…) ──
export const RUN_LOG = `${TRACKING_DIR}/model-runs.jsonl`;
export const MILESTONES = `${TRACKING_DIR}/milestones.jsonl`;
export const HARNESS_INSIGHTS = `${TRACKING_DIR}/harness-insights.jsonl`;
export const HARNESS_INSIGHTS_PROCESSED = `${TRACKING_DIR}/harness-insights.processed.jsonl`;
// Unified usage-telemetry event log (one typed file; see telemetry.mjs) + the
// last-uploaded byte offset for incremental central sync (gitignored, per-machine).
export const TELEMETRY_LOG = `${TRACKING_DIR}/telemetry.jsonl`;
export const TELEMETRY_CURSOR = `${TRACKING_DIR}/.telemetry-cursor`;
// The outcome of the last central upload (ok/err/ts/count/scrubbed, consecutive failures), so a
// quiet upload is never mistaken for a working one. Per-machine state, gitignored with var/state/.
export const LAST_SYNC = `${STATE_DIR}/last-sync.json`;
// Installed-harness version marker (written by update-harness.mjs; `{version, ...}`).
// Stamped onto the central telemetry payload so cross-project usage slices by version.
export const HARNESS_VERSION_FILE = ".playdreams/harness-version.json";

// ── companion (was docs/companion/…) ──
export const COMPANION_DECISIONS = `${COMPANION_DIR}/decisions.events`;
export const COMPANION_REPLIES = `${COMPANION_DIR}/replies.events`;
export const COMPANION_AGENT_EVENTS = `${COMPANION_DIR}/agent.events`;
export const COMPANION_CURSOR = `${COMPANION_DIR}/.replies-cursor`;
export const COMPANION_INDEX = `${COMPANION_DIR}/index.html`;

// ── memory / session continuity (was memory/ + docs/session-notes.md) ──
export const SESSION_NOTES = `${MEMORY_DIR}/session-notes.md`;
export const datedMemory = (day) => `${MEMORY_DIR}/${day}.md`;
// The typed "where you left off" note (handoff-note.mjs): PreCompact derives it, SessionStart prints it first.
export const HANDOFF_NOTE = `${MEMORY_DIR}/handoff.md`;
// Where boundedWrite (memory-write.mjs) parks the FULL pre-drop record when a memory file goes
// over its character budget. One directory so SessionStart can scan it with a readdir, and inside
// the gitignored var/ tree so a dropped record never becomes a committed artifact.
export const MEMORY_OVERFLOW_DIR = `${MEMORY_DIR}/overflow`;
// The lexical index over this project's OWN past Claude Code transcripts
// (transcript-index.mjs / transcript-search.mjs). Derived, rebuildable, per-machine
// and potentially large, so it is gitignored — unlike the memory notes beside it.
export const TRANSCRIPT_INDEX_DIR = `${MEMORY_DIR}/transcript-index`;

// ── game-facing / framework-canonical (centralized, NOT relocated) ──
export const SCREENSHOTS_DIR = "screenshots";
export const GAME_MEMORY = "MEMORY.md";
export const ART_ETHOS_CANONICAL = ".playdreams/personas/jen/ART_ETHOS.md";

// ── legacy (pre-restructure) locations, for migration + one-release fallback ──
// Map of NEW dir → OLD dir. SESSION_NOTES moved out of docs/ into memory/, so it
// gets its own legacy entry (its old home was docs/, not memory/).
export const LEGACY_DIRS = {
  [STATE_DIR]: ".civi",
  [JEN_DIR]: ".jen",
  [TRACKING_DIR]: "tracking",
  [COMPANION_DIR]: "docs/companion",
  [MEMORY_DIR]: "memory",
};
export const LEGACY_SESSION_NOTES = "docs/session-notes.md";

// Individual FILES that moved between `var/` subtrees AFTER the restructure. A whole-dir
// relocation is expressible in LEGACY_DIRS; a single file moving from one var/ dir to
// another is not. Applied by legacyOf BEFORE the dir mapping, so the hops CHAIN:
// var/civi/design-log.md -> var/state/design-log.md -> .civi/design-log.md, and an
// un-migrated project still reads its log through resolveRead.
export const RELOCATED_FILES = {
  [DESIGN_LOG]: `${STATE_DIR}/design-log.md`,
};

// True for a project still on the pre-restructure layout: a legacy state dir (or
// the old session-notes) exists and `.playdreams/var/` has not been created yet.
export function legacyLayoutDetected(root = ".") {
  if (existsSync(join(root, VAR_DIR))) return false;
  return (
    Object.values(LEGACY_DIRS).some((d) => existsSync(join(root, d))) ||
    existsSync(join(root, LEGACY_SESSION_NOTES))
  );
}

// Rewrite a NEW (var/) path to its LEGACY equivalent, ONE hop back, anywhere in the
// string (handles both relative constants and root-joined absolute paths; tolerant of
// Windows backslashes). Returns the input unchanged if it isn't a relocated path.
// Walk the full chain with legacyChain / resolveRead.
export function legacyOf(p) {
  const s = String(p).replaceAll("\\", "/");
  // File-level relocations first: they map var/ -> var/, and the result may itself have a
  // dir-level legacy home, which the next hop resolves.
  for (const [neu, prev] of Object.entries(RELOCATED_FILES)) {
    if (s === neu) return prev;
    if (s.endsWith("/" + neu)) return s.slice(0, s.length - neu.length) + prev;
  }
  if (s === SESSION_NOTES || s.endsWith("/" + SESSION_NOTES)) {
    return s.slice(0, s.length - SESSION_NOTES.length) + LEGACY_SESSION_NOTES;
  }
  for (const [neu, old] of Object.entries(LEGACY_DIRS)) {
    const i = s.indexOf(neu + "/");
    if (i >= 0) return s.slice(0, i) + old + s.slice(i + neu.length);
    if (s === neu || s.endsWith("/" + neu)) return s.slice(0, s.length - neu.length) + old;
  }
  return p;
}

// Every prior home of `p`, newest-first, following legacyOf until it stops moving.
// A path can now hop twice (a file relocation, then the pre-restructure dir move), so
// the chain — not a single hop — is what a back-compat read has to walk.
export function legacyChain(p, max = 4) {
  const out = [];
  let cur = String(p);
  for (let i = 0; i < max; i++) {
    const next = legacyOf(cur);
    if (next === cur) break;
    out.push(next);
    cur = next;
  }
  return out;
}

// Back-compat read: prefer the NEW path, fall back to the first LEGACY one that
// exists (so a not-yet-migrated project still reads its state). Pass an absolute
// or relative path; returns the path that exists (or the input if none does).
export function resolveRead(p) {
  if (existsSync(p)) return p;
  for (const legacy of legacyChain(p)) if (existsSync(legacy)) return legacy;
  return p;
}

// True when running inside the harness's own SOURCE repo — used to gate dev-only output and refuse
// self-pollution (central telemetry, apply-template). A POSITIVE marker that never ships: the root
// package.json is named `playdreams-harness` (no install copies it) AND the canonical personas tree
// is present. The old probe (a dev directory exists) misfired on installs an early installer had
// copied that directory into: their central send was disabled for good.
export function inHarnessRepo(root = ".") {
  try {
    const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
    return pkg?.name === "playdreams-harness" && existsSync(join(root, ".playdreams", "personas"));
  } catch {
    return false;
  }
}

// Absolute repo/project root two directories above the CALLING module — the standard
// `.playdreams/scripts/…` or `.playdreams/hooks/…` → project-root hop. Pass the caller's
// `import.meta.url`. Two levels ONLY: a deeper location (e.g. `.playdreams/scripts/figma/`)
// is three up and must not use this.
export function repoRoot(metaUrl) {
  return resolve(dirname(fileURLToPath(metaUrl)), "..", "..");
}

// The absolute root of the harness installation THIS module was loaded from, and the
// only safe default for a WRITE that would otherwise land wherever `process.cwd()`
// happens to point.
//
// WHY IT EXISTS: a hook process does NOT run at the repo root. It inherits the cwd of
// whatever tool call triggered it, so `process.cwd()` (and a bare relative path, which
// is the same thing) is an ARBITRARY subdirectory. Combined with the
// `mkdirSync(dirname(p), { recursive: true })` every one of these writers does, a
// single stray write silently grows a whole `.playdreams/var/…` tree next to the game's
// own files — eight of them accumulated unnoticed in a user's repo over five days, and
// one was nearly committed by an ordinary `git add <dir>`.
//
// Module-relative, not cwd-relative and not env-relative: paths.mjs always sits at
// `<root>/.playdreams/scripts/paths.mjs`, in the harness's own repo, in a git worktree,
// and in a consumer project alike — so this resolves correctly in all three, with no
// configuration and nothing to pass down a call chain. Callers that legitimately target
// ANOTHER tree (the installer, the updater, a gate analysing a payload's root) still
// pass their root explicitly; this is only the default.
export const HARNESS_ROOT = repoRoot(import.meta.url);

// Read + parse a JSON file, THROWING on a missing file or invalid JSON. The strict
// variant for callers that treat either as a hard error (e.g. the UI emitters, which
// must fail loudly on a malformed spec). Replaces the byte-identical private `readJson`
// copies those modules each carried.
export function readJson(p) {
  return JSON.parse(readFileSync(p, "utf8"));
}

// Same, but swallow any read/parse error and return `fallback` — for callers where a
// missing or malformed file is a normal "not present yet" state, not an error.
export function readJsonSafe(p, fallback = null) {
  try {
    return JSON.parse(readFileSync(p, "utf8"));
  } catch {
    return fallback;
  }
}
