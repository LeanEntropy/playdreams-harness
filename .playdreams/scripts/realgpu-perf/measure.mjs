import "../lib/script-run.mjs";
// Opt-in real-GPU perf measurement (WebGL2). Headed real Chrome only.
//
//   node .playdreams/scripts/realgpu-perf/measure.mjs --config <abs perf-gate.config.json> --tier <name> [--session <label>] [--views a,b]
//                    [--window-ms N] [--warmup-ms N] [--phases cold,warm] [--lock-external] [--no-presented]
//
// Order: probe device -> take the GPU lock (bounded wait, never steals) -> fresh temp profile ->
// headed Chrome with the tier's flags -> assert the adapter FROM THE GAME'S OWN CONTEXT ->
// per view: COLD window (first visit, no warm-up) then WARM window (after warmupMs), each one an
// attempt written to attempts.jsonl BEFORE it starts -> gate -> close what we launched, delete profile, release lock.
// Exit (verdict.mjs): 0 PASS, 1 FAIL, 2 PENDING (unverifiable), 3 INVALID (absent: adapter or config
// abort, no valid attempt). Guide: .playdreams/engines/web/agent-extensions/_realgpu-perf.md
import fs from "node:fs";
import path from "node:path";
import { isEntrypoint } from "../entrypoint.mjs";
import { absent, report } from "../verdict.mjs";
import { summarize, windowStats } from "./lib/analyze.mjs";
import { loadConfig, tierBudgets, validateTier } from "./lib/config.mjs";
import { evaluateDevice, probeDevice, probeNvidia } from "./lib/device.mjs";
import { freezeViteClient } from "./lib/devserver.mjs";
import { evaluateSession, formatGate, gateVerdict } from "./lib/gate.mjs";
import { install, measureWindow, readAdapter } from "./lib/instrument.mjs";
import { checkAdapter, launchChrome, loadChromium, removeDir } from "./lib/launch.mjs";
import { takeLock, verifyExternalLock } from "./lib/lock.mjs";
import { endAttempt, readAttempts, startAttempt } from "./lib/manifest.mjs";
import { parsePresented, startTrace, stopTrace } from "./lib/trace.mjs";

function args(argv) {
  const o = {};
  for (let i = 2; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith("--")) continue;
    const [k, v] = a.slice(2).split("=");
    if (v !== undefined) o[k] = v;
    else if (argv[i + 1] && !argv[i + 1].startsWith("--")) o[k] = argv[++i];
    else o[k] = true;
  }
  return o;
}

const TOOL = "realgpu-measure";
// The CLI runs only as the process entry: an import (the post-update smoke-import gate) runs nothing.
async function main() {
  const A = args(process.argv);
  if (!A.config || !A.tier) {
    process.exit(
      report(
        TOOL,
        absent(
          "usage: measure.mjs --config <perf-gate.config.json> --tier <name> [--session label] [--views a,b] [--lock-external]",
        ),
      ),
    );
  }
  const overrides = {};
  if (A["window-ms"]) overrides.windowMs = Number(A["window-ms"]);
  if (A["warmup-ms"]) overrides.warmupMs = Number(A["warmup-ms"]);
  if (A.phases) overrides.phases = String(A.phases).split(",");
  if (A["no-presented"]) overrides.presented = false;
  const cfg = loadConfig(A.config, overrides);
  const tier = { name: A.tier, ...cfg.tiers[A.tier] };
  const tierErrs = validateTier(A.tier, cfg.tiers[A.tier]);
  if (tierErrs.length) {
    process.exit(report(TOOL, absent(tierErrs.join("; "))));
  }
  const views = A.views
    ? cfg.views.filter((v) => String(A.views).split(",").includes(v.id))
    : cfg.views;
  const session = A.session ?? new Date().toISOString().replace(/[:.]/g, "-");
  const sessionDir = path.join(cfg.outDir, session);
  fs.mkdirSync(sessionDir, { recursive: true });
  const log = (...m) => console.log(`[realgpu ${new Date().toISOString().slice(11, 19)}]`, ...m);
  const hitchMs = cfg.thresholds.hitchMs ?? 50;

  let lock = null;
  let context = null;
  let profile = null;
  let aborted = true;
  try {
    // 1. GPU lock
    if (A["lock-external"]) {
      const v = verifyExternalLock(cfg.lock.path);
      log(
        `lock held externally by parent pid ${v.holder.pid} (${v.holder.task ?? "?"}) at ${v.path}`,
      );
    } else {
      lock = await takeLock({
        lockPath: cfg.lock.path,
        waitOn: cfg.lock.waitOn ?? [],
        maxWaitMs: (cfg.lock.maxWaitMin ?? 20) * 60_000,
        maxHoldMs: 30 * 60_000,
        info: { task: `realgpu-perf-gate ${A.tier} ${session}`, runId: session },
        log,
      });
      log(`GPU lock taken after ${Math.round(lock.waitedMs / 1000)} s: ${lock.path}`);
    }
    // 2. device state (with the lock held, so our own queue is not the load)
    const device = await probeDevice();
    const devicePending = evaluateDevice(device, cfg.device);
    log(
      `device: power=${device.power.source} cpu=${device.cpu.busyPct}% gpu=${device.gpu ? `${device.gpu.name} ${device.gpu.utilPct}%` : "n/a"}${devicePending.length ? ` -> PENDING (${devicePending.join(", ")})` : ""}`,
    );

    // 3. headed real Chrome, fresh profile
    const { chromium, from } = await loadChromium(cfg.projectDir);
    const launched = await launchChrome(chromium, { tier, window: cfg.window, tag: A.tier });
    context = launched.context;
    profile = launched.profile;
    log(
      `Chrome launched (${from}), window ${launched.options.windowMode}, flags: ${launched.options.args.join(" ")}`,
    );
    const page = context.pages()[0] ?? (await context.newPage());
    const pageErrors = [];
    page.on("pageerror", (e) => pageErrors.push(String(e).slice(0, 300)));
    await page.addInitScript(install, { drawWrap: cfg.drawWrap !== false });
    const buildLabel = cfg.freezeDevServer
      ? await freezeViteClient(page)
      : (cfg.buildLabel ?? "as served by url");
    let navigations = 0;
    page.on("framenavigated", (f) => {
      if (f === page.mainFrame()) navigations++;
    });
    await page.goto(cfg.url, { waitUntil: "load", timeout: 120_000 });
    const navBaseline = navigations;
    await page.waitForFunction(cfg.readyExpr, null, { timeout: cfg.readyTimeoutMs });
    const navMs = await page.evaluate(() =>
      Math.round(performance.getEntriesByType("navigation")[0]?.loadEventEnd ?? 0),
    );

    // 4. adapter assert from the game's own context
    const adapter = await page.evaluate(readAdapter, {
      rendererExpr: cfg.rendererExpr,
      canvasSelector: cfg.canvasSelector,
    });
    const adapterCheck = checkAdapter(adapter, tier);
    log(
      `adapter: "${adapter.renderer}" (source ${adapter.source}, WebGL${adapter.webgl}, dpr ${adapter.dpr}, buffer ${adapter.drawingBuffer?.join("x")}, timer ext ${adapter.timerExt})`,
    );
    if (!adapterCheck.ok) {
      const id = startAttempt(sessionDir, { view: "*", phase: "launch", tier: A.tier });
      endAttempt(sessionDir, id, "REJECTED", { reasons: adapterCheck.reasons, adapter });
      throw Object.assign(
        new Error(`GPU assert failed, stopping (no fallback): ${adapterCheck.reasons.join("; ")}`),
        { code: "ADAPTER" },
      );
    }
    if (adapter.dpr !== 1) log(`WARNING: devicePixelRatio ${adapter.dpr} != 1`);
    const buildId = cfg.buildIdExpr ? await page.evaluate(cfg.buildIdExpr).catch(() => null) : null;
    if (cfg.prewarmExpr) {
      log("prewarm (compileAsync etc.)");
      await page.evaluate(cfg.prewarmExpr);
    }
    const cdp = cfg.presented ? await context.newCDPSession(page) : null;

    // 5. per view, per phase: an attempt each
    for (const v of views) {
      for (const phase of cfg.phases) {
        const id = startAttempt(sessionDir, {
          view: v.id,
          phase,
          tier: A.tier,
          adapter: adapter.renderer,
        });
        try {
          if (phase === "cold" || !cfg.phases.includes("cold")) {
            if (v.setupExpr) await page.evaluate(v.setupExpr);
          }
          const driveExpr = v.driveExpr ?? cfg.driveExpr ?? null;
          if (phase === "warm") {
            if (driveExpr)
              await page.evaluate(measureWindow, {
                ms: v.warmupMs ?? cfg.warmupMs,
                untimed: true,
                driveExpr,
              });
            else await page.waitForTimeout(v.warmupMs ?? cfg.warmupMs);
          }
          if (navigations !== navBaseline)
            throw new Error(
              `page navigated/reloaded ${navigations - navBaseline}x since load (HMR or game reload): numbers would mix documents`,
            );
          if (cdp) await startTrace(cdp);
          const raw = await page.evaluate(measureWindow, {
            ms: v.windowMs ?? cfg.windowMs,
            hitchMs,
            infoExpr: cfg.infoExpr,
            controlEvery: 8,
            driveExpr,
          });
          if (navigations !== navBaseline) throw new Error("page navigated during the window");
          let presented = { usable: false, reasons: ["disabled"] };
          if (cdp) {
            const tr = await stopTrace(cdp);
            presented = parsePresented(tr.events, {
              dataLoss: tr.dataLoss,
              renderedFrames: raw.intervals.length,
            });
          }
          const stats = windowStats(raw, { hitchMs });
          stats.presented = {
            usable: presented.usable,
            reasons: presented.reasons,
            ...(presented.usable ? summarize(presented.intervals) : {}),
            dropped: presented.dropped?.length ?? null,
          };
          const gpuAfter = probeNvidia();
          const result = {
            id,
            view: v.id,
            phase,
            coldKind:
              phase === "cold"
                ? v === views[0]
                  ? "page-load + first view visit"
                  : "first view visit"
                : null,
            tier: A.tier,
            adapter,
            adapterCheck,
            windowMode: launched.options.windowMode,
            flags: launched.options.args,
            url: cfg.url,
            build: buildLabel,
            driven: driveExpr ? "harness-driven frames (driveExpr)" : "game's own rAF loop",
            buildId,
            navMs,
            device,
            gpuAfter,
            devicePending,
            pageErrors: [...pageErrors],
            stats,
          };
          const file = path.join(sessionDir, `${v.id}.${phase}.${id}.json`);
          fs.writeFileSync(file, JSON.stringify(result, null, 2));
          endAttempt(sessionDir, id, "COMPLETE", { result: path.basename(file) });
          const s = stats;
          log(
            `${v.id}/${phase}: ${s.frames} frames in ${s.elapsedMs} ms | rAF p50/p95/p99 ${s.raf.p50}/${s.raf.p95}/${s.raf.p99} | >${hitchMs}ms ${s.over50} | presented ${s.presented.usable ? `p95 ${s.presented.p95}` : `unavailable (${s.presented.reasons.join(",")})`} | GPU p95 ${s.gpu.p95} (${s.gpu.timing}) ctrl p95 ${s.control?.p95 ?? "n/a"} | draws ${s.draws.max} tris ${s.tris.max}`,
          );
          if (s.vsyncTrap.flag) log(`VSYNC TRAP: ${s.vsyncTrap.message}`);
        } catch (e) {
          endAttempt(sessionDir, id, "FAILED", { error: String(e?.message ?? e).slice(0, 500) });
          log(`${v.id}/${phase} FAILED: ${e?.message ?? e}`);
          if (page.isClosed()) throw e;
        }
      }
    }
    aborted = false;
  } catch (e) {
    console.error(e?.message ?? e);
    if (e?.diagnosis) console.error(JSON.stringify(e.diagnosis, null, 2));
    aborted = true;
  } finally {
    // Close only what this script launched (the Playwright context owns its Chrome processes).
    if (context) await context.close().catch(() => {});
    if (profile) removeDir(profile);
    lock?.release();
  }

  // 6. gate over everything in the session (earlier attempts included)
  const { attempts, malformed } = readAttempts(sessionDir);
  const results = new Map();
  for (const a of attempts)
    if (a.result) {
      try {
        results.set(a.id, JSON.parse(fs.readFileSync(path.join(sessionDir, a.result), "utf8")));
      } catch {}
    }
  const gate = evaluateSession({
    attempts,
    results,
    tier: A.tier,
    requiredViews: cfg.views.map((v) => v.id),
    phases: cfg.phases,
    thresholds: cfg.thresholds,
    budgetsFor: (phase) => tierBudgets(cfg, A.tier, phase),
  });
  if (malformed) gate.pending.push(`manifest-malformed-lines:${malformed}`);
  fs.writeFileSync(path.join(sessionDir, "gate.json"), JSON.stringify(gate, null, 2));
  console.log(formatGate(gate));
  console.log(`session: ${sessionDir}`);
  process.exitCode = report(
    TOOL,
    aborted
      ? absent("INVALID: the run aborted (adapter, lock or config): see the error above")
      : gateVerdict(gate),
  );
}

if (isEntrypoint(import.meta.url)) await main();
