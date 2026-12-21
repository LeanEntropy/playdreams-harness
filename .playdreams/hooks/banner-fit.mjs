// THE SESSIONSTART STDOUT BUDGET. Claude Code caps one hook's stdout at 10,000 chars and, past it,
// injects only a ~2,000-char preview — so the WHOLE SessionStart stdout (banner + [measure] +
// [engine]) is fitted once, under SESSIONSTART_INJECTION_CEILING (9,000). Pure string work, no I/O.
//
// Every part has exactly one class. Over the ceiling the cheap lines give way first:
//   1. status  — the Tier-3 [memory]/[auto-memory] lines are withheld (a pointer returns if it fits);
//   2. offer   — every advisory offer collapses into ONE `[offers] N pending (…)` line;
//   3. memory  — only then capTotalInjection's memory drop order runs (hard-truncate last).
// critical lines never drop. Under the ceiling the output is byte-identical to the old stdout.
import {
  capTotalInjection,
  SESSIONSTART_INJECTION_CEILING,
  STATUS_POINTER,
} from "../scripts/memory-inject.mjs";
import { composeBanner, gather, RECONCILE_LINE } from "./session-banner.mjs";

export const CLASSES = ["critical", "memory", "status", "offer"];

// Keys are composeBanner's parts plus the session-dispatch parts (queue, repo, postSteps, measure,
// engine, toolsHealth, tools, toolsUpdates, models, modelsUpdates, studio, art, worktrees).
// banner-fit.test.mjs asserts this table and composeBanner never drift.
export const PART_CLASS = {
  hookLiveness: "critical",
  teardownLeak: "critical", // reference-teardown: research-only assets in the game (blocks release)
  legacyWarning: "critical",
  harnessVersion: "critical",
  scopeSummary: "critical",
  unreadBanner: "critical",
  envDrift: "critical", // publisher errors, duplicates, deprecated names — tools refuse to run
  offers: "critical", // the collapsed offer line itself: it is what keeps the offer names visible
  engine: "critical",
  toolsHealth: "critical", // [tools] a broken or unsafe external MCP install + its fix (tool-health-scan)
  tools: "critical", // [tools] ! unsupported external tools — every startup until fixed/snoozed/dismissed
  models: "critical", // [models] ! the accepted Codex reviewer is gone from a fresh catalog / CLI below minCli
  queue: "critical", // harness dev repo only: insights + KB candidates awaiting the owner (first line)
  repo: "critical", // [harness-dev] dev-doc pointer + [githooks] self-install (session-repo-checks)
  postSteps: "critical", // [update] the installed commit's post-update steps never ran — running now
  signIn: "critical", // [sign-in] a refused PD key + how to sign in again (pd-key-banner.mjs)
  roles: "critical", // [roles] roles.json unreadable — shipped roles in use; run /update-playdreams-harness
  personas: "critical", // [personas] a customized legacy persona / capabilities.json unreadable
  studio: "critical", // studio: N unread — artist chat messages waiting for a session (studio-inbox-context)
  art: "critical", // [art] N provenance write(s) failed — once per failure (art-registry-gate)
  memoryBudget: "status",
  capability: "status", // [capability] N change set(s) to report (capability-state.mjs); drops first
  telemetry: "status", // deprecated telemetry switch keys, a repeatedly failing upload
  worktrees: "status", // [worktrees] N merged worktree(s) can be removed (worktree-hygiene-core)
  handoff: "memory", // the typed "where you left off" note; capped at write, in no drop list
  gameMemory: "memory",
  sessionNotes: "memory",
  todayLog: "memory",
  yesterdayLog: "memory",
  updateAvailable: "offer", // information only; collapses to `update` in the [offers] line
  envNewKeys: "offer",
  genreOffer: "offer",
  uiConsolidation: "offer",
  vfxJuice: "offer",
  economyModel: "offer",
  growthNudge: "offer",
  playable: "offer",
  lessons: "offer",
  fieldKnowledge: "offer", // field-knowledge nominations awaiting the owner (silent at zero)
  reconcilePending: "offer",
  measure: "offer",
  toolsUpdates: "offer", // [tools] newer versions + the Godot minor line (tool-currency-alerts.mjs)
  modelsUpdates: "offer", // [models] new Codex model / a different recommendation (codex-models-banner.mjs)
};

// The short name each offer shows in the collapsed line, in banner order.
export const OFFER_NAMES = {
  updateAvailable: "update",
  envNewKeys: "env",
  genreOffer: "genre",
  uiConsolidation: "ui",
  vfxJuice: "vfx",
  economyModel: "economy",
  growthNudge: "growth",
  playable: "playable",
  lessons: "lessons",
  fieldKnowledge: "knowledge",
  reconcilePending: "reconcile",
  measure: "measure",
  toolsUpdates: "tools",
  modelsUpdates: "models",
};

/** The full SessionStart stdout, exactly as the dispatcher's separate prints used to join. */
export function renderStdout(parts = {}) {
  return [
    parts.queue,
    parts.repo,
    parts.postSteps,
    parts.signIn,
    parts.studio,
    parts.art,
    parts.capability,
    parts.worktrees,
    composeBanner(parts),
    parts.measure,
    parts.engine,
    parts.toolsHealth,
    parts.tools,
    parts.toolsUpdates,
    parts.models,
    parts.modelsUpdates,
  ]
    .filter(Boolean)
    .join("\n");
}

function collapseOffers(parts) {
  const out = { ...parts };
  const names = [];
  for (const [key, name] of Object.entries(OFFER_NAMES)) {
    if (!parts[key]) continue;
    names.push(name);
    delete out[key];
  }
  if (names.length)
    out.offers = `[offers] ${names.length} pending (${names.join(", ")}) — run /game-status`;
  return out;
}

/** Fit the whole SessionStart stdout under `ceiling` by class: status → offers → memory. */
export function fitSessionStart(parts = {}, ceiling = SESSIONSTART_INJECTION_CEILING) {
  const full = renderStdout(parts);
  if (full.length <= ceiling) return full;
  let p = { ...parts, memoryBudget: undefined, capability: undefined };
  if (renderStdout(p).length > ceiling) p = collapseOffers(p);
  // The pointer is itself a status line: capTotalInjection withholds it before any memory drop and
  // puts it back only if it still fits.
  if (parts.memoryBudget) p.memoryBudget = STATUS_POINTER;
  return capTotalInjection(renderStdout(p), ceiling);
}

/** Every pending offer as its full banner line, in banner order — what `/game-status` lists. */
export function offerLines(parts = {}) {
  return Object.keys(OFFER_NAMES)
    .filter((k) => parts[k])
    .flatMap((k) => (k === "reconcilePending" ? RECONCILE_LINE : String(parts[k])).split("\n"));
}

/** The offers pending in `root` right now, detected exactly as the SessionStart banner detects them. */
export async function pendingOffers(root = ".") {
  const parts = gather(root);
  try {
    const { measurementBanner } = await import("../scripts/measurement.mjs");
    const lines = measurementBanner(root);
    if (lines.length) parts.measure = lines.join("\n");
  } catch {
    /* pre-fix project — no measurement offers */
  }
  try {
    const { toolsBanner } = await import("../scripts/tool-currency-alerts.mjs");
    const t = toolsBanner(root, { record: false });
    if (t.offer) parts.toolsUpdates = t.offer;
    const { modelsBanner } = await import("../scripts/codex-models-banner.mjs");
    const m = modelsBanner(root, { record: false });
    if (m.offer) parts.modelsUpdates = m.offer;
  } catch {
    /* pre-fix project — no tool-currency offers */
  }
  return offerLines(parts);
}
