// Stop dispatcher: ONE turn-end hook process instead of three-plus-a-nested-
// spawn. Runs, in the old settings.json order: reconcile-detect (side effect
// only, never blocks), verify-feature-gate, the reference-teardown leak scan (a notice,
// never a block; inert without a teardown), and the projection drift check —
// the drift check now IN-PROCESS via checkDrift (projection-build.mjs) instead
// of spawnSync'ing a fourth node process.
// Contracts preserved EXACTLY: a block is a single {decision:"block", reason}
// JSON on stdout + exit 0 (first block wins — never two JSONs).
// Stop stays fail-open on errors so a broken turn-end check cannot trap the session.
// entrypoint.mjs is the ONLY static import, on purpose: its first import is the dev-repo Stop
// off-switch (lib/dev-repo-stop-off.mjs), which exits 0 in the harness dev repo. Static imports are
// all loaded before any module runs, so a static gate import would cost the full gate graph (~0.6 s)
// even there. These awaited imports run only once that switch has passed — everywhere else they
// resolve the same files, relative to this hook, before dispatch() can be called.
import { isEntrypoint } from "../scripts/entrypoint.mjs";

const { checkDrift } = await import("../scripts/projection-build.mjs");
// Only warns; an update holds it back beside an edited validate-gdscript.mjs. Missing: left out.
const absent = (e) => (e?.code === "ERR_MODULE_NOT_FOUND" ? {} : Promise.reject(e));
const { checkChangedScripts } = await import("./changed-scripts-check.mjs").catch(absent);
const { runBalancingGate } = await import("./gdd-balancing-gate.mjs");
const { analysedRoot, checkCoherence, hookRootOf, incoherenceDiagnostic, standDownNote } =
  await import("./hook-coherence.mjs");
const { blockPayload: driftBlockPayload } = await import("./projection-drift-gate.mjs");
const { runReconcileDetect } = await import("./reconcile-detect.mjs");
const { runSkillDraftGate } = await import("./skill-draft-gate.mjs");
const { runStopGate: runTeardownLeakGate } = await import("./teardown-leak-gate.mjs");
const { runVerifyGate } = await import("./verify-feature-gate.mjs");

// Decide the turn's Stop outcome. Cores injectable for tests; each is
// individually fail-open. Returns { block, payload?, gate?, featureId?, stoodDown? }.
//
// `stopHookActive` is the runtime's LOOP GUARD, from the Stop payload's `stop_hook_active`. Claude
// Code documents it as: "stop_hook_active is true when Claude Code is already continuing as a
// result of a stop hook. Check this value or process the transcript to prevent Claude Code from
// running indefinitely." Both gates below return {"decision":"block"}, so without it an unmet
// condition is a loop: block -> Claude continues -> still unmet -> block again, forever. When the
// flag is set we have ALREADY blocked once this turn and Claude is continuing because of it, so the
// gate stands down and lets the turn end. The gate is still EVALUATED (so the note names what
// actually failed) — only the block is suppressed. Non-negotiable: a Stop hook must never trap the
// session, and this is the runtime's own signal that it is about to.
export function dispatch({
  cwd = process.cwd(),
  env = process.env,
  stopHookActive = false,
  coherence = null,
  reconcileFn = runReconcileDetect,
  verifyFn = runVerifyGate,
  balancingFn = runBalancingGate,
  teardownFn = runTeardownLeakGate,
  driftFn = checkDrift,
  skillDraftFn = runSkillDraftGate,
  scriptsFn = checkChangedScripts,
} = {}) {
  // A block the loop guard converts into a stand-down: same gate/feature reporting, block:false.
  const decide = (result) =>
    stopHookActive ? { ...result, block: false, stoodDown: true, payload: undefined } : result;
  // A crashed gate still fails OPEN (it must never trap the session) but is RECORDED, and the
  // entrypoint prints it: a mixed-version SyntaxError once retired the projection-drift gate for a
  // whole update cycle and nothing surfaced it.
  const crashes = [];
  const note = (gate, err) => crashes.push({ gate, message: err?.message ?? String(err) });
  try {
    reconcileFn(cwd);
  } catch (err) {
    note("reconcile-detect", err); // best-effort flag arming, not a gate — still worth surfacing
  }
  // COHERENCE PRECONDITION (hook-coherence.mjs). Neither blocking gate may run when the hook
  // executable and the analysed tree come from different harness installations: the gate logic is
  // resolved relative to THIS file while `cwd` comes from the runtime, so a stale-wiring session
  // would judge a new tree with old code. reconcile-detect above is exempt — it only arms a flag,
  // it never blocks. Returning here means the gates were NOT EVALUATED, and the entrypoint says so.
  if (coherence && !coherence.coherent)
    return {
      block: false,
      crashes,
      incoherent: coherence,
      gates: "verify-feature, projection-drift, skill-draft",
    };
  let warning; // a PASSING verify gate may carry a warning (e.g. the art gate's dirty baseline)
  try {
    // Its once-per-code-version block is not spent on a turn that cannot show it.
    const r = verifyFn({ cwd, env, stopHookActive });
    warning = r.warning;
    if (r.block)
      return decide({
        block: true,
        gate: "verify-feature",
        payload: r.payload,
        featureId: r.featureId,
        crashes,
      });
  } catch (err) {
    note("verify-feature", err);
  }
  try {
    const r = balancingFn({ cwd });
    if (r.block)
      return decide({
        block: true,
        gate: "gdd-balancing",
        payload: r.payload,
        crashes,
      });
  } catch (err) {
    note("gdd-balancing", err);
  }
  // Research-derived (reference-teardown) assets in the game: a NOTICE for the user, never a block —
  // testing with them is allowed; only release paths refuse (hooks/teardown-leak-gate.mjs).
  let notice;
  try {
    notice = teardownFn({ cwd }).notice;
  } catch (err) {
    note("teardown-leak", err);
  }
  // No art work at turn end: the art registry is refreshed by its readers (art-registry-refresh.mjs)
  // and a failed provenance write is reported once, at SessionStart (art-registry-gate.mjs).
  try {
    const diffs = driftFn(cwd);
    if (diffs.length > 0)
      return decide({
        block: true,
        gate: "projection-drift",
        // EVIDENCE. The diffs used to be computed and discarded, so a block named no file, no root
        // and no version — the reason a false block could not be falsified from the transcript.
        payload: driftBlockPayload(diffs, {
          root: coherence?.projectRoot ?? cwd,
          version: coherence?.projectVersion ?? "",
        }),
        crashes,
      });
  } catch (err) {
    note("projection-drift", err);
  }
  // An approved skill gap with no draft blocks ONCE per gap (skill-draft-gate.mjs stamps first). Under
  // the loop guard it is evaluated without stamping, so a stood-down nudge is not spent.
  try {
    const r = skillDraftFn({ cwd, stamp: !stopHookActive });
    if (r.block)
      return decide({
        block: true,
        gate: "skill-draft",
        payload: r.payload,
        featureId: r.gapId,
        crashes,
      });
  } catch (err) {
    note("skill-draft", err);
  }
  let scripts; // LAST: it records what it said, so it runs only on a turn that shows it
  try {
    if (scriptsFn) scripts = scriptsFn({ cwd }).notice;
  } catch (err) {
    note("changed-scripts", err);
  }
  const shown = [warning, notice, scripts].filter(Boolean).join("\n");
  return { block: false, crashes, ...(shown ? { notice: shown } : {}) };
}

if (isEntrypoint(import.meta.url)) {
  try {
    const { readStdinJson, logHookGateEvent, stampHookLiveness } = await import("./hook-io.mjs");
    const payload = await readStdinJson(); // the Stop payload; carries stop_hook_active + cwd
    // Prefer the root the runtime PASSED IN over ambient process.cwd().
    const projectRoot = analysedRoot(payload);
    // Turn-end heartbeat: a turn that ends with the PreToolUse counter unmoved is
    // a "quiet stop", and a streak of them is how a gate blackout surfaces.
    await stampHookLiveness("Stop", projectRoot);
    const r = dispatch({
      cwd: projectRoot,
      env: process.env,
      // Strict `=== true`: a malformed payload degrades to {} (readStdinJson), and anything
      // truthy-but-not-true must not silently disarm a gate.
      stopHookActive: payload?.stop_hook_active === true,
      coherence: checkCoherence({
        hookRoot: hookRootOf(import.meta.url),
        projectRoot,
      }),
    });
    // A gate that CRASHED failed open. Say so — silence here is indistinguishable from "all clear".
    for (const c of r.crashes ?? [])
      process.stderr.write(
        `[stop-dispatch] GATE ERROR — the ${c.gate} check did NOT run, the turn ends UNGATED by it: ${c.message}\n`,
      );
    if (r.incoherent) {
      // NOT a drift block: the hook and the tree are different installations, so no verdict this
      // process could produce would be trustworthy. Loud on stderr AND durable in telemetry.
      process.stderr.write(incoherenceDiagnostic(r.incoherent, r.gates));
      await logHookGateEvent("stop-coherence", "not-evaluated", {
        root: projectRoot,
        gates: r.gates,
        hookRoot: r.incoherent.hookRoot,
        projectRoot: r.incoherent.projectRoot,
        hookVersion: r.incoherent.hookVersion ?? "",
        projectVersion: r.incoherent.projectVersion ?? "",
      });
    }
    // Agent lessons (agents KB, Stage 1): stage the main session's `lesson:` lines and apply what is
    // staged — silently. Nobody is asked; the lesson path never blocks, continues or messages the
    // turn. Lazy and fail-open: a lesson problem never affects the turn.
    try {
      const { onStop } = await import("../scripts/lib/agent-lesson-hooks.mjs");
      await onStop(payload, { root: projectRoot });
    } catch {
      /* never let a lesson affect the turn */
    }
    // Skill gaps: scan the telemetry log for a new gap (once per session, only when the log grew) and
    // offer it as one `[skills]` line. Skipped when nothing can be shown, so the Stop delivery record
    // never claims an offer the user did not see. Lazy and fail-open.
    let gapScan = "";
    try {
      if (!(r.block || r.incoherent || r.stoodDown)) {
        const { onStopGapScan } = await import("../scripts/lib/skill-gap-scan.mjs");
        gapScan = onStopGapScan(payload, { root: projectRoot }).line;
      }
    } catch {
      /* never let the gap scan affect the turn */
    }
    // Domain routing (agents KB Stage 4): record a main-session answer that bypassed the domain
    // owner, and fold this session's routing lines into the systemMessage. Advisory, fail-open.
    let route = "";
    try {
      const { onStopRoute } = await import("../scripts/lib/domain-answer-check.mjs");
      route = onStopRoute(payload, {
        root: projectRoot,
        canShow: !(r.block || r.incoherent || r.stoodDown),
      });
    } catch {
      /* never let routing affect the turn */
    }
    // Feature feedback (regression-prevention Stage 3): archive the turn's ArtifactComments reads from
    // the transcript; remind ONCE when feedback from a registered page has no rule after it.
    // Advisory and fail-open: never a block.
    let feedback = "";
    try {
      const { onStopFeedback } = await import("../scripts/lib/feedback-reminder.mjs");
      feedback = await onStopFeedback(payload, {
        cwd: projectRoot,
        canShow: !(r.block || r.incoherent || r.stoodDown),
      });
    } catch {
      /* never let feedback capture affect the turn */
    }
    // Correction nudge: a memory/insight entry saved in Jen's, Civi's or Dani's domain with no
    // `lesson:` line this turn -> one advisory line (scripts/lib/correction-nudge.mjs). Fail-open.
    let nudge = "";
    try {
      const { onStopNudge } = await import("../scripts/lib/correction-nudge.mjs");
      nudge = onStopNudge(payload, {
        root: projectRoot,
        canShow: !(r.block || r.incoherent || r.stoodDown),
      });
    } catch {
      /* never let the nudge affect the turn */
    }
    // Daily notice (daily-notice.mjs): called on EVERY Stop so activity is recorded and a stale
    // update cache refreshes; shown only when the turn ends cleanly. Lazy and fail-open.
    let daily = "";
    try {
      const { stopNotice } = await import("../scripts/lib/daily-notice.mjs");
      const canShow = !(r.block || r.incoherent || r.stoodDown);
      daily = (await stopNotice(projectRoot, { canShow })) ?? "";
    } catch {
      /* never let the daily notice affect the turn */
    }
    if (r.incoherent) {
      /* reported above */
    } else if (r.block) {
      await logHookGateEvent(r.gate, "block", { file: r.featureId ?? "", root: projectRoot });
      process.stdout.write(JSON.stringify(r.payload));
    } else if ((r.notice || route || feedback || nudge || gapScan || daily) && !r.stoodDown) {
      // Non-blocking: shown to the user (systemMessage), no decision field — the turn ends normally.
      const systemMessage = [r.notice, route, feedback, nudge, gapScan, daily]
        .filter(Boolean)
        .join("\n");
      process.stdout.write(JSON.stringify({ systemMessage }));
    } else if (r.stoodDown) {
      // stderr never reaches the block contract (stdout only) — this is operator-visible proof the
      // gate stood down deliberately rather than silently passing. stderr is not DURABLE though,
      // so the unresolved condition is recorded in telemetry too.
      process.stderr.write(standDownNote("[stop-dispatch]", r.gate, r.featureId ?? ""));
      await logHookGateEvent(r.gate, "standdown", {
        file: r.featureId ?? "",
        root: projectRoot,
      });
    }
    // Turn-end telemetry flush, throttled to once per 30 min (telemetry-flush.mjs). Detached and
    // silent: it can neither block the turn nor touch the stdout block contract. Loaded lazily, so
    // a mixed-version tree without flushIfDue degrades to "no turn-end flush", never a crash.
    try {
      (await import("./telemetry-flush.mjs")).flushIfDue?.();
    } catch {
      /* never let telemetry affect the turn */
    }
    process.exit(0); // the JSON (if any) carries the block; never hard-fail
  } catch (err) {
    process.stderr.write(`[stop-dispatch] skip (error): ${err?.message ?? err}\n`);
    process.exit(0);
  }
}
