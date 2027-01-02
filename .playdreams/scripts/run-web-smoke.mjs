// The web runtime gate — the web-lane analog of run-smoke.mjs (Godot) / unity-playmode-smoke.
// Boots the prototype (fresh `dist` build + preview by default, or the live `dev` server),
// drives it through the window.__GAME_TEST__ contract via Playwright (loaded from the
// PROTOTYPE's own node_modules), and asserts: no console/page errors, gameplay progression
// (the `frame` counter advances after advanceTime), and a clean mobile-viewport pass.
// `--full` additionally runs the prototype's own `npm test`.
//
//   node run-web-smoke.mjs --dir <abs> [--prototype <id>] [--framework phaser|three] [--mode dev|dist] [--full] [--determinism]
//                       [--divergence <spec.json>]   (input-decides-outcome pass: web-divergence.mjs)
//
// Writes an additive `smoke` record into .playdreams/var/state/feature-verify.json
// ({ok, prototypeId, framework, url, details}) via the shared writer (feature-verify-record.mjs)
// — verify-feature.mjs reads `smoke.ok` + the freshness stamp, so the extra fields pass through
// untouched. With `--full`, the prototype's own `npm test` result is ALSO promoted to a
// top-level `tests` record (the gate checks `tests.ok`; before this it was hand-typed).
// Exit 0 = PASS, 1 = FAIL.
import "./lib/help-gate.mjs";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { readFeatureId, stampFreshness, writeVerifyRecord } from "./feature-verify-record.mjs";
import { withPipelineEvent } from "./lib/pipeline-event.mjs";
import { SCOPE_STATE } from "./paths.mjs";
import { PERF_REPORT } from "./perf-verdict.mjs";
import { printDeterminism, runDeterminismPass } from "./web-determinism.mjs";
import { startServer as startDevServer } from "./web-dev-server.mjs";
import { printDivergence, runDivergencePass } from "./web-divergence-run.mjs";
import {
  bootPreview,
  buildDist,
  loadPlaywright,
  parseFlags,
  runNpmScriptSync,
} from "./web-run-util.mjs";
import {
  runDesktopPass,
  runMobilePass,
  runTouchPass,
  shouldRunTouchPass,
} from "./web-smoke-passes.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const HARNESS_ROOT = path.resolve(here, "..", "..");

function usage() {
  console.error(
    "usage: node run-web-smoke.mjs --dir <abs> [--prototype <id>] [--framework phaser|three] [--mode dev|dist] [--full] [--touch] [--determinism] [--divergence <spec.json>]",
  );
}

// Declared mobile targets from the workspace's scope-state (defensive: absent/
// corrupt ledger reads as none — the touch pass then skips, never traps).
function readTargets() {
  try {
    const s = JSON.parse(readFileSync(path.join(HARNESS_ROOT, SCOPE_STATE), "utf8"));
    return Array.isArray(s.targets) ? s.targets : [];
  } catch {
    return [];
  }
}

// Boot the prototype and hand back its URL + a cleanup() to tear down whatever we
// booted. `dev` reuses/starts the persistent dev server (never stopped here — the
// registry owns its lifetime). `dist` is a one-shot build+preview, killed on cleanup.
async function resolveUrl({ dir, mode }) {
  if (mode === "dev") {
    const r = await startDevServer(dir, { noHmr: true });
    if (!r.ok) throw new Error(`dev server: ${r.error}`);
    if (r.reused && !r.noHmr)
      console.error(
        "[web-smoke] WARNING: reusing a dev server started with HMR ON — a concurrent file save can reload the page mid-run (stop it and re-run for a harness-owned, HMR-off server)",
      );
    return { url: r.url, cleanup: async () => {} };
  }
  const build = buildDist(dir);
  if (!build.ok) throw new Error(`npm run build failed (exit ${build.exitCode}):\n${build.output}`);
  const preview = await bootPreview(dir);
  if (!preview.ok) throw new Error(`npm run preview: ${preview.error}`);
  return { url: preview.url, cleanup: async () => preview.stop() };
}

// Pure verdict cores + pass runners live in web-smoke-passes.mjs (re-exported
// for existing importers/tests).
export {
  frameProgressed,
  shouldRunTouchPass,
  touchCounter,
  touchVerdict,
} from "./web-smoke-passes.mjs";

// Persist the advisory perf sample for perf-verdict.mjs (B2). Best-effort.
// Never from a software (or unknown) adapter: that fps measures the CPU rasteriser, not a GPU.
function writePerfReport(perf, prototypeId, adapter) {
  if (!perf || perf.notPerf) return;
  try {
    const p = path.join(HARNESS_ROOT, PERF_REPORT);
    mkdirSync(path.dirname(p), { recursive: true });
    writeFileSync(
      p,
      JSON.stringify(
        {
          source: "web-smoke",
          prototypeId,
          ...perf,
          adapter: adapter?.renderer ?? null,
          at: new Date().toISOString(),
        },
        null,
        2,
      ) + "\n",
    );
  } catch {
    /* advisory */
  }
}

// Pure: the top-level `tests` record derived from the prototype's own `npm test` run
// (`--full`). The data already existed inside `smoke.details.ownTests` — the gate checks
// the TOP-LEVEL `tests` section, so before this it was hand-typed by the agent. Returns
// null when the suite wasn't run (no `--full`) — the section is then simply not written.
export function testsRecordFrom(ownTests) {
  if (!ownTests) return null;
  return { ok: !!ownTests.ok, exitCode: ownTests.exitCode ?? null, source: "npm test" };
}

function printSummary(record) {
  const { details } = record;
  console.log(
    `[web-smoke] desktop: ${details.desktop?.ok ? "PASS" : "FAIL"}` +
      (details.desktop
        ? ` (frame ${details.desktop.frameBefore} -> ${details.desktop.frameAfter})`
        : ""),
  );
  if (details.desktop && !details.desktop.ok) {
    for (const e of details.desktop.consoleErrors) console.log(`[web-smoke]   console error: ${e}`);
    for (const e of details.desktop.pageErrors) console.log(`[web-smoke]   page error: ${e}`);
    for (const e of details.desktop.gameErrors ?? []) console.log(`[web-smoke]   game error: ${e}`);
    if (details.desktop.reason) console.log(`[web-smoke]   ${details.desktop.reason}`);
  }
  console.log(`[web-smoke] mobile (390x844): ${details.mobile?.ok ? "PASS" : "FAIL"}`);
  if (details.desktop?.adapter)
    console.log(
      `[web-smoke] adapter: ${details.desktop.adapter.label}${details.desktop.adapter.source ? ` (${details.desktop.adapter.source})` : ""}`,
    );
  if (details.desktop?.perf?.notPerf)
    console.log(
      `[web-smoke] perf: not reported — ${details.desktop.adapter?.software ? "software renderer" : "unknown adapter"}; an fps here measures the CPU rasteriser, not a GPU (use a real-GPU perf diagnostic for any perf claim)`,
    );
  else if (details.desktop?.perf)
    console.log(
      `[web-smoke] perf (advisory, ${details.desktop.adapter?.renderer ?? "?"}): ~${details.desktop.perf.fps} fps sampled — judge via node .playdreams/scripts/perf-verdict.mjs`,
    );
  if (details.touch) {
    if (details.touch.skipped) console.log(`[web-smoke] touch: SKIP (${details.touch.reason})`);
    else {
      console.log(
        `[web-smoke] touch: ${details.touch.ok ? "PASS" : "FAIL"}${details.touch.counterChecked ? ` (tap delta ${details.touch.delta})` : ""}`,
      );
      if (details.touch.note) console.log(`[web-smoke]   ${details.touch.note}`);
      if (!details.touch.ok)
        for (const e of [
          ...(details.touch.consoleErrors ?? []),
          ...(details.touch.pageErrors ?? []),
          ...(details.touch.gameErrors ?? []),
        ])
          console.log(`[web-smoke]   touch error: ${e}`);
    }
  }
  printDeterminism(details.determinism);
  printDivergence(details.divergence);
  if (details.ownTests)
    console.log(
      `[web-smoke] npm test: ${details.ownTests.ok ? "PASS" : "FAIL"} (exit ${details.ownTests.exitCode})`,
    );
  console.log(`[web-smoke] RESULT: ${record.ok ? "PASS" : "FAIL"}  url=${record.url}`);
}

async function main() {
  const args = parseFlags(process.argv.slice(2), ["full", "touch", "determinism"]);
  if (!args.dir) {
    usage();
    process.exit(1);
    return;
  }
  const mode = args.mode === "dev" ? "dev" : "dist";

  let playwright;
  try {
    playwright = loadPlaywright(args.dir);
  } catch (e) {
    console.log(
      JSON.stringify({ ok: false, status: "playwright_missing", error: String(e.message || e) }),
    );
    process.exit(1);
    return;
  }

  let resolved;
  try {
    resolved = await resolveUrl({ dir: args.dir, mode });
  } catch (e) {
    console.log(
      JSON.stringify({ ok: false, status: "boot_failed", error: String(e.message || e) }),
    );
    process.exit(1);
    return;
  }

  const details = {
    desktop: null,
    mobile: null,
    touch: null,
    determinism: null,
    divergence: null,
    ownTests: null,
  };
  try {
    details.desktop = await runDesktopPass(playwright, resolved.url);
    details.mobile = await runMobilePass(playwright, resolved.url);
    details.touch = shouldRunTouchPass({ targets: readTargets(), force: !!args.touch })
      ? await runTouchPass(playwright, resolved.url)
      : {
          skipped: true,
          reason: "no mobile target declared (scope-state.targets) — pass --touch to force",
        };
    // Opt-in for one version (1.1): it goes red on any prototype with genuine
    // wall-clock leakage, which is a TRUE positive but lands as a sudden red on
    // existing work. Default it on once the live prototypes are clean.
    details.determinism = args.determinism
      ? await runDeterminismPass(playwright, resolved.url)
      : { skipped: true, reason: "pass --determinism to run the replay/no-NaN/invariant pass" };
    // Opt-in: a spec names the outcome field and both takes' expected values (web-smoke SKILL.md).
    details.divergence = args.divergence
      ? await runDivergencePass(playwright, resolved.url, path.resolve(args.divergence))
      : {
          skipped: true,
          reason: "pass --divergence <spec.json> to run the input-decides-outcome pass",
        };
    writePerfReport(details.desktop?.perf, args.prototype ?? null, details.desktop?.adapter);
    if (args.full) details.ownTests = runNpmScriptSync(args.dir, ["test"]);
  } finally {
    try {
      await resolved.cleanup();
    } catch {
      /* best effort */
    }
  }

  const ok = !!(
    details.desktop?.ok &&
    details.mobile?.ok &&
    (details.touch?.skipped || details.touch?.ok) &&
    (details.determinism?.skipped || details.determinism?.ok) &&
    (details.divergence?.skipped || details.divergence?.ok) &&
    (!args.full || details.ownTests?.ok)
  );
  const featureId = readFeatureId(HARNESS_ROOT);
  const record = stampFreshness(
    {
      ok,
      prototypeId: args.prototype ?? null,
      framework: args.framework ?? null,
      url: resolved.url,
      details,
    },
    { featureId, root: HARNESS_ROOT },
  );
  // Fail-OPEN at the boundary (a failed record write never traps the runner) and FAIL-CLOSED
  // at the gate (an unwritten record simply isn't there, so the Stop gate blocks).
  const w = writeVerifyRecord("smoke", record, { root: HARNESS_ROOT });
  if (!w.ok) console.error(`[web-smoke] WARNING: could not record the smoke verdict: ${w.error}`);
  const tests = testsRecordFrom(details.ownTests);
  if (tests)
    writeVerifyRecord("tests", stampFreshness(tests, { featureId, root: HARNESS_ROOT }), {
      root: HARNESS_ROOT,
    });
  printSummary(record);
  process.exit(ok ? 0 : 1);
}

const entry = process.argv[1];
if (entry && import.meta.url === pathToFileURL(entry).href) {
  withPipelineEvent("run-web-smoke", main, { untilExit: true }).catch((e) => {
    console.error(String(e.stack || e));
    process.exit(1);
  });
}
