// Scope-state CLI for direct invocation and the stable scope-state.mjs entrypoint.

import "./lib/script-run.mjs";
import { isEntrypoint } from "./entrypoint.mjs";
import { beginFeature, resumeFeature, startFeature } from "./feature-start.mjs";
import { resolveProjectEngine } from "./game-dir.mjs";
import { gateAInspirationRefusal } from "./gate-a-inspiration.mjs";
import { adoptBrownfieldAt } from "./lib/brownfield-adopt.mjs";
import { commitEngineGate, versionForGate } from "./lib/engine-version-detect.mjs";
import { reasonRefusal } from "./lib/outcome-reason.mjs";
import {
  gateAgentEvent,
  initState,
  loadState,
  resolveEngineGate,
  saveState,
  setFixBudget,
  stampEconomyModelProposed,
  stampGate,
  stampGrowthModelProposed,
  stampTemplateScan,
  stampUiTemplatesApplied,
  stampUiTemplatesProposed,
  stampVfxPlanProposed,
} from "./scope-state.mjs";
import { runSetFeatureStatus, runSetStage } from "./scope-state-done.mjs";
import { emit, learn } from "./scope-state-events.mjs";
import { runGenreCli } from "./scope-state-genre.mjs";
import { referenceClips, referenceCorpusProblems } from "./scope-state-reference.mjs";
import { runReferenceCli } from "./scope-state-reference-cli.mjs";
import { emitGateDecision, runRecordRejection } from "./scope-state-rejections.mjs";
import { statusReport, summarizeState, withVerified } from "./scope-state-report.mjs";

export { startFeature };

// --status: one line when this computer has another Godot than the game (lib/engine-mismatch.mjs).
async function printEngineMismatch(root) {
  try {
    if (resolveProjectEngine(root) !== "godot") return;
    const { godotMismatch, mismatchStatusLine } = await import("./lib/engine-mismatch.mjs");
    const { binProblem, resolveEngineVersionCached } = await import("./engine-version.mjs");
    const { wrongRecord, wrongRecordStatusLine } = await import("./lib/engine-record.mjs");
    const installed = resolveEngineVersionCached({ root })?.majorMinor;
    const bad = installed ? null : binProblem({ root, onlyWhenSet: true });
    const line =
      (bad && `engine program: ${bad}`) ||
      mismatchStatusLine(godotMismatch({ root, installed })) ||
      wrongRecordStatusLine(wrongRecord({ root, installed }));
    if (line) console.log(line);
  } catch {
    /* never fail the panel on the version check */
  }
}

// CLI: node .playdreams/scripts/scope-state.mjs --summary | --status
//      ... stamp-gate --gate B_gdd [--variant approved|approved-with-notes|skipped-by-user] [--notes "..."] [--reason <code>]
//              (--reason is required with approved-with-notes on A/B: the owner's code list)
//      ... record-rejection --gate A_artDirection|B_gdd|C_readiness --notes "<verbatim>" --reason <code>   (stays pending; C is ledger-only)
//      ... set-stage --to gdd   (--to done asks for proof, like --status done; scope-state-done.mjs)
//      ... set-genre [<taxonomy-id>]   (intake; no id = normalize the ledger's own genre; scope-state-genre.mjs)
//      ... set-feature --start <id> [--title "..."] | --status <s> [--override-rejection "<reason>"]
//              [--unverified "<reason>"]   (the USER only: close without proof, "done, not verified")
//      ... set-feature --resume <id>   (re-activate a feature that has a baseline: status built, new epoch)
//      ... set-fix-budget --feature <id> --n <n>   (user override for the active feature)
//      ... resolve-engine --engine godot --version 4.7
//      ... adopt-brownfield --engine <godot|unity|web> [--version 4.7] [--lane production|prototype] [--name "..."]
//      ... stamp-template-scan --status none|skipped-by-user [--notes "..."]
//      ... stamp-ui-templates [--registry-page art-ui-templates]   (one-shot: Jen, after publishing)
//      ... stamp-ui-templates-applied --screens pause_screen,game_over
//      ... stamp-vfx-plan [--registry-page art-vfx-plan]           (one-shot: Jen, after publishing the juice plan)
//      ... stamp-economy-model [--registry-page design-economy]    (one-shot: Civi, after publishing the economy review)
//      ... stamp-growth-model [--registry-page growth-positioning]   (one-shot: Dani, after publishing the positioning review)
//      ... add-reference-clip --id clip-01 --source <video> (--sha256 <hex> | --bytes N --mtime N)
//              [--extraction "<name>"] [--fps 29.629] [--width 720] [--height 1558] [--frames 1675]
//      ... list-reference-clips
//      ... stamp-reference-clip-spans --clip clip-01 --spans level-855-retry-clear,level-860-clear
//      ... migrate-reference-clips [--extractions <extractions.json>]   (fold the extraction registry in)
//      ... check-reference-corpus  [--extractions <extractions.json>]   (exit 1 if the ledger under-describes it)
//      ... stamp-reference-intake --status in-progress|validated|refused [--title "..."] [--developer "..."]
//              [--store-id 123] [--links a,b] [--video <path>] [--spans span-02,span-05] [--matrix <json>] [--refusal "..."]
// Gate and stage telemetry and lesson events are best-effort (scope-state-events.mjs).
// The reference-lane verbs live in scope-state-reference-cli.mjs.
export async function runCli(argv = process.argv.slice(2)) {
  const usageError = (message) => {
    console.error(`[scope] ${message}`);
    process.exit(2);
  };
  const flag = (name) => {
    const i = argv.indexOf(`--${name}`);
    return i >= 0 && argv[i + 1] !== undefined ? argv[i + 1] : undefined;
  };
  const needState = () => loadState() || usageError("no scope-state.json — run /new-game");
  // Anchor panel flags to argv[0] so a subcommand argument (e.g. `set-feature
  // --status fixed`) can't be mistaken for the `--status` panel request.
  if (argv[0] === "--summary") console.log(summarizeState(...withVerified(loadState())));
  else if (argv[0] === "--status") {
    console.log(statusReport(...withVerified(loadState())));
    await printEngineMismatch(process.env.HARNESS_PROJECT_DIR || process.cwd());
    // Every advisory offer the SessionStart banner can collapse into its `[offers]` line, detected
    // by the banner's own code. Loaded defensively: a pre-fix project has no banner-fit.mjs.
    try {
      const { pendingOffers } = await import("../hooks/banner-fit.mjs");
      const lines = await pendingOffers(process.env.HARNESS_PROJECT_DIR || process.cwd());
      console.log(
        lines.length ? `offers:\n${lines.map((l) => `  ${l}`).join("\n")}` : "offers: none pending",
      );
    } catch {
      /* never fail the panel on the offers section */
    }
  } else if (argv[0] === "stamp-gate") {
    const gate = flag("gate");
    const variant = flag("variant") ?? "approved";
    const s = needState();
    // approved-with-notes is a "revised" outcome for the gate's owner: it needs a reason code.
    const ev = gateAgentEvent(gate, variant);
    const refusal =
      (ev &&
        reasonRefusal({
          ...ev,
          reason: flag("reason"),
          codes: (await import("./telemetry.mjs")).REASON_CODES[ev.agent],
          script: ".playdreams/scripts/scope-state.mjs",
          argv,
        })) ||
      (gate === "A_artDirection" ? gateAInspirationRefusal(s, variant) : null);
    if (refusal) {
      console.error(`[scope] ${refusal}`);
      process.exit(1);
    }
    const next = stampGate(s, gate, undefined, { variant, notes: flag("notes") });
    saveState(next);
    await learn("gate", s, next, gate);
    const g = next.gates[gate];
    await emit("gate", {
      gate,
      status: g.status,
      decidedAt: g.approvedAt ?? g.skippedAt,
    });
    // Gap-2: the owning agent's accept/revise event as a byproduct (best-effort), with its attempt
    // and the deliverable's recorded revision (scope-state-rejections.mjs).
    await emitGateDecision(s, gate, variant, { reason: flag("reason"), notes: flag("notes") });
    // The owner's notes are a ruling the role gets with its next matching task.
    if (flag("notes")) (await import("./lib/memory-past.mjs")).rememberGates(".", next);
    console.log(`[scope] gate ${gate}: ${g.status}`);
  } else if (argv[0] === "record-rejection") {
    process.exit(await runRecordRejection(argv));
  } else if (argv[0] === "set-stage") {
    await runSetStage(argv, { flag, needState });
  } else if (argv[0] === "set-genre") {
    process.exitCode = runGenreCli(argv, { loadState, saveState });
  } else if (argv[0] === "resolve-engine") {
    const engine = flag("engine") ?? "godot";
    const sel = versionForGate({ root: ".", engine, flagVersion: flag("version") });
    const nx = sel.error ? null : resolveEngineGate(needState(), engine, sel.version);
    const { error } = commitEngineGate({ root: ".", engine, ...sel, commit: () => saveState(nx) });
    if (error) usageError(error); // config is staged first: ledger and config never disagree
    if (engine === "godot" && nx.intake !== "import")
      (await import("./lib/engine-mismatch.mjs")).alignNewGame({ root: ".", version: sel.version });
    await emit("gate", { gate: "engine", status: "resolved", decidedAt: nx.engine.resolvedAt });
    console.log(`[scope] engine resolved: ${engine} ${sel.version ?? "(version unset)"}`);
    if (sel.line) console.log(sel.line);
  } else if (argv[0] === "adopt-brownfield") {
    // /setup-game creates an import ledger if absent and resolves the detected engine without
    // requiring B_gdd. Never assume a default engine or stamp A/B without the user's decision.
    const engine = flag("engine");
    if (!engine) {
      console.error(
        "[scope] adopt-brownfield requires --engine <godot|unity|web> (the DETECTED engine — no default)",
      );
      process.exit(2);
    }
    let s = loadState();
    if (!s) s = initState({ name: flag("name"), mode: "import", lane: flag("lane") });
    // Refuses (GateError, nonzero exit, before any write) while the placement is unrecorded.
    const next = adoptBrownfieldAt(".", s, { engine, engineVersion: flag("version") });
    saveState(next);
    await emit("gate", { gate: "engine", status: "resolved", decidedAt: next.engine.resolvedAt });
    console.log(
      `[scope] brownfield adopted: engine ${next.engine.engine} ${next.engine.engineVersion ?? "?"} (intake=import); Gates A/B still pending — drive them with the user`,
    );
  } else if (argv[0] === "set-feature" && flag("start")) {
    // Feature START (the /execute-plan production step; a legacy GDS story starts through
    // sprint-status.mjs). Sets the ledger feature + stamps its UI baseline; a no-op for prototype/web.
    needState();
    const r = beginFeature(".", flag("start"), { title: flag("title") ?? null });
    if (!r.started && /already in flight|is in flight/.test(r.reason)) {
      console.error(`[scope] ${r.reason}`);
      process.exit(1);
    }
    console.log(
      r.started
        ? `[scope] feature ${r.featureId}: started (UI baseline: ${r.uiFiles} Jen-class file(s))`
        : `[scope] feature start skipped: ${r.reason}`,
    );
  } else if (argv[0] === "set-feature" && flag("resume")) {
    // Later work on a feature that already has a UI baseline: no rebaseline, status built, new epoch.
    needState();
    const r = resumeFeature(".", flag("resume"), { title: flag("title") ?? null });
    if (!r.resumed && !/prototype|web engine/.test(r.reason)) {
      console.error(`[scope] feature resume refused: ${r.reason}`);
      process.exit(1);
    }
    console.log(
      r.resumed
        ? `[scope] feature ${r.featureId}: resumed (built, new verify epoch; baseline kept)`
        : `[scope] feature resume skipped: ${r.reason}`,
    );
  } else if (argv[0] === "set-feature") {
    await runSetFeatureStatus(argv, { flag, needState });
  } else if (argv[0] === "set-fix-budget") {
    const s = needState();
    const id = flag("feature");
    const n = Number(flag("n"));
    if (!id || id !== s.feature?.id) usageError("--feature must name the active feature.");
    if (!Number.isSafeInteger(n) || n < 1) usageError("--n must be a positive integer.");
    saveState(setFixBudget(s, n));
    console.log(`[scope] feature ${id}: fix budget ${n}`);
  } else if (argv[0] === "stamp-template-scan") {
    // Manual outcomes. The matcher records empty scans itself and only apply-template
    // has the chosen template id needed for a matched scan.
    const status = flag("status");
    if (status === "matched")
      usageError("'matched' is stamped by apply-template.mjs, which records the chosen templateId");
    try {
      const next = stampTemplateScan(needState(), { status, notes: flag("notes") });
      saveState(next);
      const t = next.templateScan;
      console.log(`[scope] template scan: ${t.status}${t.notes ? ` (${t.notes})` : ""}`);
    } catch (e) {
      usageError(e.message);
    }
  } else if (argv[0] === "stamp-ui-templates") {
    // Jen calls this AFTER successfully publishing the consolidation registry page,
    // so the one-shot fires once (the session-banner nudge stops).
    const next = stampUiTemplatesProposed(needState(), { registryPage: flag("registry-page") });
    saveState(next);
    console.log(
      `[scope] ui templates: proposed${next.uiTemplates.registryPage ? ` (${next.uiTemplates.registryPage})` : ""}`,
    );
  } else if (argv[0] === "stamp-ui-templates-applied") {
    const screens = (flag("screens") ?? "")
      .split(",")
      .map((x) => x.trim())
      .filter(Boolean);
    const next = stampUiTemplatesApplied(needState(), { screens });
    saveState(next);
    console.log(`[scope] ui templates: applied (${screens.join(", ") || "none"})`);
  } else if (argv[0] === "stamp-vfx-plan") {
    // Jen calls this AFTER publishing/reviewing the vfx-plan.json (companion art-vfx-plan page),
    // so the one-shot juice nudge fires once (the session-banner nudge stops).
    const next = stampVfxPlanProposed(needState(), { registryPage: flag("registry-page") });
    saveState(next);
    console.log(
      `[scope] vfx plan: proposed${next.vfxPlan.registryPage ? ` (${next.vfxPlan.registryPage})` : ""}`,
    );
  } else if (argv[0] === "stamp-economy-model") {
    // Civi calls this AFTER publishing the design-economy companion review page, so the one-shot
    // economy nudge fires once (the session-banner nudge stops).
    const next = stampEconomyModelProposed(needState(), { registryPage: flag("registry-page") });
    saveState(next);
    console.log(
      `[scope] economy model: proposed${next.economyModel.registryPage ? ` (${next.economyModel.registryPage})` : ""}`,
    );
  } else if (await runReferenceCli(argv, { flag, needState, saveState })) {
    /* the reference-lane verbs live in scope-state-reference-cli.mjs */
  } else if (argv[0] === "check-reference-corpus") {
    const { EXTRACTIONS_REGISTRY, readJsonSafe } = await import("./paths.mjs");
    const reg = readJsonSafe(flag("extractions") ?? EXTRACTIONS_REGISTRY, {});
    const problems = referenceCorpusProblems(needState(), reg);
    if (!problems.length) {
      console.log(
        `[scope] [V] reference corpus: ${referenceClips(needState()).length} clip(s), every stamped extraction is in the ledger and every clip carries an integrity witness`,
      );
      process.exit(0);
    }
    console.error(`[scope] [X] ${problems.length} reference-corpus problem(s):`);
    for (const p of problems) console.error(`  - ${p}`);
    process.exit(1);
  } else if (argv[0] === "stamp-growth-model") {
    // Dani calls this AFTER publishing the growth-positioning companion review page, so the
    // one-shot growth nudge fires once (the session-banner nudge stops).
    const next = stampGrowthModelProposed(needState(), { registryPage: flag("registry-page") });
    saveState(next);
    console.log(
      `[scope] growth model: proposed${next.growthModel.registryPage ? ` (${next.growthModel.registryPage})` : ""}`,
    );
  }
}

if (isEntrypoint(import.meta.url)) await runCli();
