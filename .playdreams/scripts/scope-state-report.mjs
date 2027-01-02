// Ledger REPORTING views (read-only): the one-line resume summary, the
// ledger-derived next-action hint, and the multi-line /game-status panel. Split out
// of scope-state.mjs (A3, 300-line cap) - transitions + CLI stay there;
// scope-state.mjs re-exports these so existing importers keep working.

import { fixBudgetOf } from "./fix-budget.mjs";
import { classifyVersion, isProjectVerified } from "./lib/engine-version.mjs";
import { activeOverride, openOverrides, overrideLabel } from "./lib/verify-override.mjs";
import { STATE_PATH } from "./scope-state.mjs";
import { referenceIntakeLine, referenceProjectLine } from "./scope-state-reference.mjs";

// One-line resume summary (printed by the SessionStart hook so the orchestrator
// re-enters the right stage after a compaction without having to remember to read
// the ledger).
const SHORT_STATUS = { "approved-with-notes": "approved+notes", "skipped-by-user": "SKIPPED" };
const shortStatus = (st) => SHORT_STATUS[st] ?? st;
// "<engine> <version>[ (untested)]": the label marks a version newer than the harness tested until
// this project verified it ($upgrade-engine). Callers pass `verified` (lib/engine-version.mjs).
// `[s, { verified }]` for a caller to spread into summarizeState / statusReport: `verified` is true
// when the project at `root` recorded a passing $upgrade-engine verification of its engine version.
export const withVerified = (s, root = process.env.HARNESS_PROJECT_DIR || process.cwd()) => [
  s,
  { verified: isProjectVerified(root, s?.engine?.engine, s?.engine?.engineVersion) },
];
const engineText = (s, verified) => {
  const v = s.engine?.engineVersion;
  const untested =
    !verified && v != null && classifyVersion(s.engine?.engine, v) === "untested-forward";
  return `${s.engine?.engineGate}:${s.engine?.engine} ${v ?? ""}${untested ? " (untested)" : ""}`;
};

export function summarizeState(s, { verified = false } = {}) {
  if (!s)
    return "[scope] no scope-state.json yet — run /new-game (or /setup-game for an existing project).";
  const g = (k) => shortStatus(s.gates?.[k]?.status ?? "?");
  const fixes = s.feature?.fixAttempts > 0 ? ` fix=${s.feature.fixAttempts}/${fixBudgetOf(s)}` : "";
  const unproven = activeOverride(s) ? ", not verified" : "";
  const feat = s.feature?.id
    ? ` | feature=${s.feature.id}:${s.feature.status ?? "?"}${unproven}${fixes}`
    : unproven && " | project done, not verified";
  const lane = s.lane ?? "production";
  const gates =
    lane === "prototype"
      ? "gates n/a (prototype — /promote to formalize)"
      : `gates A=${g("A_artDirection")} B=${g("B_gdd")} C=${g("C_readiness")}`;
  const ts = s.templateScan?.status;
  const tmpl = ts
    ? ` | tmpl=${ts}${s.templateScan.templateId ? `:${s.templateScan.templateId}` : ""}`
    : "";
  const uit = s.uiTemplates?.proposed
    ? ` | ui-tmpl=${s.uiTemplates.appliedAt ? "applied" : "proposed"}`
    : "";
  const vfx = s.vfxPlan?.proposed ? " | vfx=proposed" : "";
  const econ = s.economyModel?.lastVerdict?.verdict
    ? ` | econ=${s.economyModel.lastVerdict.verdict}`
    : s.economyModel?.proposed
      ? " | econ=proposed"
      : "";
  const growth = s.growthModel?.lastVerdict?.verdict
    ? ` | growth=${s.growthModel.lastVerdict.verdict}`
    : s.growthModel?.proposed
      ? " | growth=proposed"
      : "";
  const ref = referenceIntakeLine(s) + referenceProjectLine(s);
  return `[scope] lane=${lane} | stage=${s.stage} | ${gates} | engine=${engineText(s, verified)}${tmpl}${uit}${vfx}${econ}${growth}${ref}${feat}`;
}

// Ledger-only "what now?" hint — derived from stage + gates, never from files
// on disk (those are the orchestrator's job to check).
export function nextAction(s) {
  if (!s) return "run /new-game (or /setup-game for an existing project)";
  const sat = (k) => s.gates?.[k] && s.gates[k].status !== "pending";
  // Template-first: until the code-template scan is recorded, lead build-stage
  // hints with it (the gate hard-blocks the first new .gd/.tscn otherwise).
  const scanPending = (s.templateScan?.status ?? "pending") === "pending";
  const withScan = (msg) =>
    scanPending
      ? `template scan PENDING — run \`node .playdreams/scripts/match-template.mjs "<core mechanic>"\` (clone a match or stamp 'none'), then: ${msg}`
      : msg;
  if ((s.lane ?? "production") === "prototype") {
    if (s.stage === "intake" || s.stage === "discovery")
      return withScan("Civi: 1-2 page docs/game-brief.md (conversational approval — no doc gates)");
    if (s.engine?.engineGate !== "resolved")
      return "/select-engine (default godot), then build the kernel";
    if (s.stage === "done") return "project marked done";
    return withScan(
      "iterate (/write-plan -> /execute-plan); playtest round at each playable; /promote when fun is proven",
    );
  }
  switch (s.stage) {
    case "intake":
      return withScan("dispatch Civi: discovery -> docs/game-brief.md");
    case "discovery":
      return "when the brief lands: auto-route Jen (visual direction) -> Gate A";
    case "visual-direction":
      return sat("A_artDirection")
        ? "dispatch Civi: GDD (gds-gdd) -> Gate B"
        : "present Gate A (art direction) — STOP, ask, stamp";
    case "gdd":
      return sat("B_gdd")
        ? "/select-engine (engine gate before any Stage-3 dispatch)"
        : "present Gate B (GDD) — STOP, ask, stamp";
    case "engine-select":
      return s.engine?.engineGate === "resolved"
        ? "fresh dispatch: gds-game-architecture -> docs/technical-design.md"
        : "/select-engine (default godot)";
    case "tech-design":
      return sat("C_readiness")
        ? "Stage 3.5: /write-plan per feature, dependency-ordered"
        : "gds-check-implementation-readiness -> present Gate C — STOP, ask, stamp";
    case "implementation":
      return s.feature?.id
        ? `feature ${s.feature.id} is ${s.feature.status ?? "?"} — drive the loop (built -> reviewed -> fixed|done)`
        : withScan("next dependency-ordered feature -> /execute-plan its plan (+ wrapper)");
    case "reconcile":
      return "/reconcile (detect drift; update docs only with approval)";
    case "done":
      return "project marked done";
    default:
      return `unknown stage "${s.stage}" — inspect ${STATE_PATH}`;
  }
}

// Multi-line panel for /game-status. Deterministic, ledger-only; the /game-status command
// appends the non-ledger lines (companion inbox, sprint, milestones).
export function statusReport(s, { verified = false } = {}) {
  if (!s)
    return "[scope] no scope-state.json yet — run /new-game (or /setup-game for an existing project).";
  const lane = s.lane ?? "production";
  const lines = [];
  lines.push(
    `project: ${s.project?.name ?? "?"} (mode=${s.project?.mode ?? "?"}) | lane=${lane} | stage=${s.stage}`,
  );
  if (lane === "prototype") {
    lines.push("gates: n/a (prototype lane — /promote to formalize)");
  } else {
    const LABELS = {
      A_artDirection: "A art-direction",
      B_gdd: "B GDD",
      C_readiness: "C readiness",
    };
    for (const [k, label] of Object.entries(LABELS)) {
      const g = s.gates?.[k] ?? { status: "?" };
      const when = g.approvedAt ?? g.skippedAt;
      let line = `gate ${label}: ${g.status}${when ? ` (${when.slice(0, 10)})` : ""}`;
      if (g.notes) line += ` — "${g.notes}"`;
      lines.push(line);
    }
  }
  lines.push(`engine: ${engineText(s, verified)}`.trimEnd());
  // build-verify (Stage 5) runs inside export-android/export-ios only: say so where it never runs.
  if (s.engine?.engine === "unity" || s.engine?.engine === "web")
    lines.push(
      `build verify: not run — ${s.engine.engine} has no harness export path; feature checks are Godot-only`,
    );
  lines.push(
    `targets: ${"targets" in s ? (s.targets.length ? s.targets.join(", ") : "(none)") : "unset — ask the user (web / android / ios / windows)"}`,
  );
  if (s.templateScan?.status) {
    const t = s.templateScan;
    let line = `template scan: ${t.status}${t.templateId ? ` (${t.templateId})` : ""}`;
    if (t.notes) line += ` — "${t.notes}"`;
    lines.push(line);
  }
  if (s.uiTemplates?.proposed) {
    const u = s.uiTemplates;
    let line = `ui templates: ${u.appliedAt ? "applied" : "proposed"}`;
    if (u.consolidatedScreens?.length) line += ` (${u.consolidatedScreens.join(", ")})`;
    lines.push(line);
  }
  if (s.vfxPlan?.proposed) {
    lines.push(`vfx plan: proposed${s.vfxPlan.registryPage ? ` (${s.vfxPlan.registryPage})` : ""}`);
  }
  // Economy line (advisory): `economy: grind-wall (f2p day 9) — review at design-economy` /
  // `economy: not modeled`. lastVerdict is refreshed by economy-review.mjs on every real run.
  {
    const em = s.economyModel;
    const lv = em?.lastVerdict;
    const page = em?.registryPage ? ` — review at ${em.registryPage}` : "";
    lines.push(
      lv?.verdict
        ? `economy: ${lv.verdict}${lv.segment ? ` (${lv.segment}${lv.day != null ? ` day ${lv.day}` : ""})` : ""}${page}`
        : em?.proposed
          ? `economy: proposed${page}`
          : "economy: not modeled",
    );
  }
  // Growth line (advisory): `growth: marginal (roas 0.94) — review at growth-positioning` /
  // `growth: not modeled`. lastVerdict is refreshed by growth-review.mjs on every real run.
  {
    const gm = s.growthModel;
    const lv = gm?.lastVerdict;
    const page = gm?.registryPage ? ` — review at ${gm.registryPage}` : "";
    lines.push(
      lv?.verdict
        ? `growth: ${lv.verdict}${lv.roas != null ? ` (roas ${lv.roas})` : ""}${page}`
        : gm?.proposed
          ? `growth: proposed${page}`
          : "growth: not modeled",
    );
  }
  const override = activeOverride(s);
  if (s.feature?.id) {
    const status = override ? overrideLabel(override) : (s.feature.status ?? "?");
    const fixes =
      s.feature.fixAttempts > 0 ? `, fix ${s.feature.fixAttempts}/${fixBudgetOf(s)}` : "";
    lines.push(
      `feature: ${s.feature.id} (${status}${fixes})${s.feature.title ? ` — ${s.feature.title}` : ""}`,
    );
  }
  for (const o of openOverrides(s))
    if (o !== override || !o.feature) lines.push(`${o.feature ?? "project"}: ${overrideLabel(o)}`);
  lines.push(`updated: ${s.updatedAt}`);
  lines.push(`next: ${nextAction(s)}`);
  return lines.join("\n");
}
