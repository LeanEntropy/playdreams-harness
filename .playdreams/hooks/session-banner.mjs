// The SessionStart resume banner core (replaces the old settings.json bash one-liner — ~10
// subprocess spawns + a bash dependency the Windows box doesn't always have). gather() reads the
// parts; composeBanner() renders, in order: scope-state summary, companion unread-replies banner,
// MEMORY.md, session-notes, today + yesterday session logs, and the offer lines. session-dispatch.mjs
// (the wired hook) prints it through banner-fit.mjs, which holds the whole stdout under the ceiling.
//
// All paths come from paths.mjs (single source of truth). Pure composeBanner /
// sessionNotesVisible are golden-tested; nothing here throws (SessionStart must not block).
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { readUnread } from "../scripts/decision-companion.mjs";
import {
  economyModelProposed,
  growthModelProposed,
  loadState,
  summarizeState,
  uiTemplatesProposed,
  vfxPlanProposed,
} from "../scripts/scope-state.mjs";
import { withVerified } from "../scripts/scope-state-report.mjs";

// env-sync + ui-screen-census + vfx-readiness are NEWER than this hook; a pre-fix project may have the
// new session-banner.mjs but not these modules. Load them DEFENSIVELY so a missing module degrades
// to "skip that banner line" instead of crashing the SessionStart hook at import time.
let checkEnv, envBannerLines, uiConsolidationReady, vfxReady;
try {
  ({ checkEnv, envBannerLines } = await import("../scripts/env-sync.mjs"));
} catch {
  /* pre-fix project — skip env-drift line */
}
try {
  ({ uiConsolidationReady } = await import("../scripts/ui-screen-census.mjs"));
} catch {
  /* pre-fix project — skip UI-consolidation nudge */
}
try {
  ({ vfxReady } = await import("../scripts/vfx-readiness.mjs"));
} catch {
  /* pre-fix project — skip VFX/juice nudge */
}
// Same defensive load, one line each: a missing module yields {} and its banner line is skipped.
const optional = (p) => import(p).catch(() => ({}));
const { playableStatus } = await optional("../scripts/playable-worktree.mjs"); // the playable checkout
const { rolesBannerLine } = await optional("../scripts/lib/roles-banner.mjs"); // [roles] degraded
const { personaBannerLines } = await optional("../scripts/lib/persona-banner.mjs"); // [personas]
const { economyReady } = await optional("../scripts/economy-readiness.mjs");
const { growthReady } = await optional("../scripts/growth-readiness.mjs");
const { resolveHarnessVersion } = await optional("../scripts/harness-status.mjs");
const { updateBanner } = await optional("../scripts/update-check.mjs");
const { telemetryBannerLines } = await optional("../scripts/telemetry-banner.mjs");
const { genreOfferLine } = await optional("../scripts/scope-state-genre.mjs");
// memory-status.mjs: overflow unsafe in git, MEMORY.md over what SessionStart injects, auto-memory full.
const { memoryWarnings } = await optional("../scripts/memory-status.mjs");
// The injection projection (memory-inject.mjs, the whole module namespace): bounds what the banner
// RE-INJECTS to a small per-source handoff under a hard total ceiling (storage stays 6000/file,
// untouched). Defensive like the rest — null on a pre-fix project, which injects the raw files.
let inject = null;
try {
  inject = await import("../scripts/memory-inject.mjs");
} catch {
  /* pre-fix project — inject the raw memory files (unbounded) */
}
// The lesson-channel nudge: candidates pending an owner's approval, and source events no /learn
// has distilled. A COUNT and a command — never a lesson's text (a candidate is a file the human
// reads, not a message injected into context). Defensive like the rest.
const { lessonBanner } = await optional("../scripts/lesson-events.mjs");
// The typed "where you left off" note (handoff-note.mjs) — printed first among the memory parts.
const { readHandoffSection } = await optional("../scripts/handoff-note.mjs");
// Field-knowledge nominations awaiting the owner — a COUNT and a command, silent at zero.
const { nominationBannerLine } = await optional("../scripts/field-knowledge.mjs");
// Reference-teardown: research-only assets in the game — repeated every session while the last scan
// found one (allowed for testing and in builds, refused at any store upload).
const { leakBannerLine } = await optional("../scripts/teardown-config.mjs");
const { stopRequired, stopRegistered } = await optional("../scripts/lib/stop-required.mjs");
const liveness = await optional("../scripts/hook-liveness.mjs");

import {
  COMPANION_CURSOR,
  COMPANION_REPLIES,
  datedMemory,
  GAME_MEMORY,
  legacyLayoutDetected,
  RECONCILE_PENDING,
  SCOPE_STATE,
  SESSION_NOTES,
} from "../scripts/paths.mjs";

const LEGACY_LAYOUT_LINE =
  "[layout] Legacy harness layout detected (.civi/.jen/tracking/...). Run: node .playdreams/scripts/migrate-layout.mjs --apply to move state under .playdreams/var/.";

export const RECONCILE_LINE =
  "[reconcile] Pending — a build+screenshot changed since last reconcile. Run /reconcile to sync design docs.";

// session-notes.md prints only when it has real content: at least one non-empty,
// non-HTML-comment line among the first 5 (matches the old grep -v / head -5).
export function sessionNotesVisible(content) {
  return (
    String(content)
      .split(/\r?\n/)
      .filter((l) => !l.startsWith("<!--") && l !== "")
      .slice(0, 5).length > 0
  );
}

// Assemble the banner from already-resolved parts (each null/empty when absent).
// Mirrors the old hook's `echo header; cat file; echo` section layout.
export function composeBanner(p = {}) {
  const out = [];
  const section = (header, body) => {
    out.push(header, String(body).replace(/\s+$/, ""), "");
  };
  // First line when it fires: dark PreToolUse gates outrank every other nudge.
  if (p.hookLiveness) out.push(p.hookLiveness, "");
  if (p.teardownLeak) out.push(p.teardownLeak, "");
  if (p.legacyWarning) out.push(p.legacyWarning, "");
  if (p.roles) out.push(p.roles, "");
  if (p.personas) out.push(p.personas, "");
  if (p.harnessVersion) out.push(p.harnessVersion, "");
  if (p.updateAvailable) out.push(p.updateAvailable, "");
  if (p.handoff) section(p.handoff.header, p.handoff.content);
  if (p.scopeSummary != null) section("=== SCOPE STATE (gate ledger) ===", p.scopeSummary);
  if (p.unreadBanner) out.push(p.unreadBanner);
  if (p.memoryBudget) out.push(p.memoryBudget, "");
  if (p.gameMemory != null) section("=== GAME MEMORY (permanent facts) ===", p.gameMemory);
  if (p.sessionNotes != null) section("=== SESSION NOTES (current status) ===", p.sessionNotes);
  if (p.todayLog) section(`=== SESSION LOG: ${p.todayLog.date} ===`, p.todayLog.content);
  if (p.yesterdayLog)
    section(`=== SESSION LOG: ${p.yesterdayLog.date} ===`, p.yesterdayLog.content);
  // Env errors and the new-keys offer render as one block; they are split only so the offer can
  // collapse under the ceiling (banner-fit.mjs) while the errors stay.
  const env = [p.envDrift, p.envNewKeys].filter(Boolean).join("\n");
  if (env) out.push(env, "");
  if (p.telemetry) out.push(p.telemetry, "");
  if (p.offers) out.push(p.offers, "");
  if (p.genreOffer) out.push(p.genreOffer, "");
  if (p.uiConsolidation) out.push(p.uiConsolidation, "");
  if (p.vfxJuice) out.push(p.vfxJuice, "");
  if (p.economyModel) out.push(p.economyModel, "");
  if (p.growthNudge) out.push(p.growthNudge, "");
  if (p.playable) out.push(p.playable, "");
  if (p.lessons) out.push(p.lessons, "");
  if (p.fieldKnowledge) out.push(p.fieldKnowledge, "");
  if (p.reconcilePending) out.push(RECONCILE_LINE, "");
  return out.join("\n").replace(/\n+$/, "");
}

// Read the filesystem (relative to root) into the parts composeBanner expects.
// `now` is injectable for tests; dates use UTC (matches precompact-save's naming). `session`
// ({sessionId, source}) is passed only by the SessionStart hook: it enables the [update] check.
export function gather(root = ".", now = new Date(), memOpts = {}, session = null) {
  const has = (rel) => existsSync(join(root, rel));
  const cat = (rel) => readFileSync(join(root, rel), "utf8");
  const day = (d) => d.toISOString().slice(0, 10);
  const today = day(now);
  const yesterday = day(new Date(now.getTime() - 86_400_000));

  const parts = {};
  try {
    const v = resolveHarnessVersion ? resolveHarnessVersion(root) : null;
    if (v) parts.harnessVersion = `[harness] v${v}`;
    const u = v && session && updateBanner?.(root, { installed: v, ...session, now: +now });
    if (u) parts.updateAvailable = u;
  } catch {
    /* never block the banner */
  }
  const state =
    has(SCOPE_STATE) || has(".civi/scope-state.json") ? loadState(join(root, SCOPE_STATE)) : null;
  if (legacyLayoutDetected(root)) parts.legacyWarning = LEGACY_LAYOUT_LINE;
  const rolesLine = rolesBannerLine?.(); // never throws; null on a healthy registry
  if (rolesLine) parts.roles = rolesLine;
  const personaLines = personaBannerLines?.(root); // never throws; null when all is well
  if (personaLines) parts.personas = personaLines;
  const handoff = readHandoffSection?.(root); // fail-open inside; null when there is no note
  if (handoff) parts.handoff = handoff;
  if (state) parts.scopeSummary = summarizeState(...withVerified(state, root));
  if (genreOfferLine?.(state)) parts.genreOffer = genreOfferLine(state);
  if (has(COMPANION_REPLIES)) {
    const n = readUnread(join(root, COMPANION_REPLIES), join(root, COMPANION_CURSOR)).length;
    if (n > 0)
      parts.unreadBanner = `[companion] ${n} unread human repl${n === 1 ? "y" : "ies"} — read: node .playdreams/scripts/decision-companion.mjs --unread (then --mark-read after acting on them)`;
  }
  try {
    const lines = memoryWarnings ? memoryWarnings(root, memOpts) : [];
    if (lines.length) parts.memoryBudget = lines.join("\n");
  } catch {
    /* never block the banner */
  }
  // Each memory source is PROJECTED to a small injection handoff; raw fallback when inject is absent.
  if (has(GAME_MEMORY)) {
    const c = cat(GAME_MEMORY);
    parts.gameMemory = inject ? inject.injectMemory(c, GAME_MEMORY) : c;
  }
  if (has(SESSION_NOTES)) {
    const c = cat(SESSION_NOTES); // visibility is decided on the RAW file, before projection
    if (sessionNotesVisible(c))
      parts.sessionNotes = inject ? inject.injectNotes(c, SESSION_NOTES) : c;
  }
  const daily = (rel, role) => (inject ? inject.injectDaily(cat(rel), role, rel) : cat(rel));
  if (has(datedMemory(today)))
    parts.todayLog = { date: today, content: daily(datedMemory(today), "today") };
  if (has(datedMemory(yesterday)))
    parts.yesterdayLog = { date: yesterday, content: daily(datedMemory(yesterday), "yesterday") };
  try {
    if (checkEnv) {
      const lines = envBannerLines(checkEnv({ root }));
      const isNew = (l) => /^\[env\] \d+ new config key/.test(l);
      const errors = lines.filter((l) => !isNew(l));
      if (errors.length) parts.envDrift = errors.join("\n");
      if (lines.some(isNew)) parts.envNewKeys = lines.filter(isNew).join("\n");
    }
  } catch {
    /* never block the banner */
  }
  try {
    const lines = telemetryBannerLines ? telemetryBannerLines(root) : [];
    if (lines.length) parts.telemetry = lines.join("\n");
  } catch {
    /* never block the banner */
  }
  try {
    const c = uiConsolidationReady ? uiConsolidationReady({ root }) : { ready: false };
    if (c.ready && !uiTemplatesProposed(state))
      parts.uiConsolidation = `[ui] ${c.count} UI screens and no template consolidation yet — dispatch Jen (or /jen) to run \`ui-template-consolidate\` (engine-agnostic template registry; non-blocking).`;
  } catch {
    /* never block the banner */
  }
  try {
    const v = vfxReady ? vfxReady({ root }) : { ready: false };
    if (v.ready && !vfxPlanProposed(state))
      parts.vfxJuice = `[vfx] Core loop works and no VFX plan yet — dispatch Jen (or /jen) to run \`vfx-plan-generation\` (plan the juice; non-blocking).`;
  } catch {
    /* never block the banner */
  }
  try {
    const e = economyReady ? economyReady({ root }) : { ready: false };
    if (e.ready && !economyModelProposed(state))
      parts.economyModel = `[economy] GDD approved and no economy model yet — dispatch Civi (or /civi) to run \`economy-model-generation\` (solvency + monetization read; non-blocking).`;
  } catch {
    /* never block the banner */
  }
  try {
    const g = growthReady ? growthReady({ root }) : { ready: false };
    if (g.ready && !growthModelProposed(state))
      parts.growthNudge = `[growth] GDD approved and no growth model yet — dispatch Dani (or /dani) to run \`growth-model-generation\` (positioning + UA economics; non-blocking).`;
  } catch {
    /* never block the banner */
  }
  // THE DIRECTOR'S PLAYABLE CHECKOUT — announced only when one EXISTS and needs something, so the
  // orchestrator knows to keep it current instead of having to be told. Deliberately SILENT on
  // `none`: most projects never need one, and a nag on every session would be the noise that gets
  // the whole banner skimmed. `current` is silent too — nothing to do. `unknown` (git could not be
  // asked) is silent as well: it is not an actionable state, and a nag there would fire on every
  // session of every non-git project.
  try {
    const pw = playableStatus ? playableStatus({ root }) : { state: "none" };
    const line = {
      unregistered: `[playable] a detached worktree looks like the director's playable checkout and nothing records it — \`node .playdreams/scripts/playable-worktree.mjs adopt --path <dir>\``,
      behind: `[playable] the director's playable checkout is ${pw.behind ?? "?"} commit(s) behind — \`node .playdreams/scripts/playable-worktree.mjs advance\` (refuses unless this commit's verification post-dates it).`,
      diverged: `[playable] the director's playable checkout holds a commit that is NO LONGER on this history — it is running code that no longer exists here. \`playable-worktree.mjs advance --to <ref>\`.`,
      broken: `[playable] the registered playable checkout is GONE — the director has no guaranteed-running copy. \`playable-worktree.mjs create --path <dir>\`.`,
    }[pw.state];
    if (line) parts.playable = line;
  } catch {
    /* never block the banner */
  }
  try {
    if (liveness.readLiveness) {
      const required = stopRequired?.(root);
      const verdict = liveness.livenessVerdict(liveness.readLiveness(root), {
        stopRequired: required,
        stopRegistered: required && stopRegistered(root),
      });
      const line = liveness.livenessBanner(verdict);
      if (line) parts.hookLiveness = line;
    }
  } catch {
    /* never block the banner */
  }
  try {
    const lines = lessonBanner ? lessonBanner(root) : [];
    if (lines.length) parts.lessons = lines.join("\n");
  } catch {
    /* never block the banner */
  }
  try {
    const line = nominationBannerLine?.(root);
    if (line) parts.fieldKnowledge = line;
  } catch {
    /* never block the banner */
  }
  try {
    const line = leakBannerLine ? leakBannerLine(root) : null;
    if (line) parts.teardownLeak = line;
  } catch {
    /* never block the banner */
  }
  if (has(RECONCILE_PENDING)) parts.reconcilePending = true;
  return parts;
}
