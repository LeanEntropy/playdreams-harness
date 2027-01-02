import "../lib/script-run.mjs";
// Capture seeded, reachable player views (postcards) on the real GPU.
//
//   node sample.mjs --config postcard.config.json [--set fixed|heldout|both] [--limit N] [--heldout N]
//                   [--nonce N] [--run <label>] [--seeds 1203,4507]
//
// Writes <outDir>/<run>/: frames/<id>.png, records/<id>.json (full replay records), run.json,
// coverage.json + coverage.md. Then run sheet.mjs (contact sheet + auto flags) and judge-pack.mjs.
import fs from "node:fs";
import path from "node:path";
import { isEntrypoint } from "../entrypoint.mjs";
import { removeDir } from "../realgpu-perf/lib/launch.mjs";
import { takeLock } from "../realgpu-perf/lib/lock.mjs";
import { loadConfig, openGame, poseShot } from "./lib/capture.mjs";
import { buildSets, planningHash, planShot } from "./lib/plan.mjs";
import { buildCoverage, coverageMarkdown, hashState, makeRecord } from "./lib/record.mjs";

// The CLI runs only as the process entry: an import (the post-update smoke-import gate) runs nothing.
async function main() {
  const A = {};
  for (let i = 2; i < process.argv.length; i++) {
    const a = process.argv[i];
    if (a.startsWith("--"))
      A[a.slice(2)] =
        process.argv[i + 1] && !process.argv[i + 1].startsWith("--") ? process.argv[++i] : true;
  }
  if (!A.config) {
    console.error(
      "usage: node sample.mjs --config postcard.config.json [--set fixed|heldout|both] [--limit N]",
    );
    process.exit(2);
  }
  const cfg = loadConfig(A.config);
  const log = (...m) => console.log(`[postcard ${new Date().toISOString().slice(11, 19)}]`, ...m);
  const which = A.set ?? "both";
  const sets = buildSets(cfg, {
    nonce: A.nonce ? Number(A.nonce) : undefined,
    heldoutCount: A.heldout ? Number(A.heldout) : undefined,
  });
  let queue = A.seeds
    ? String(A.seeds)
        .split(",")
        .map((s) => ({ seed: Number(s), set: "adhoc" }))
    : [
        ...(which !== "heldout" ? sets.fixed.map((seed) => ({ seed, set: "fixed" })) : []),
        ...(which !== "fixed" ? sets.heldout.map((seed) => ({ seed, set: "heldout" })) : []),
      ];
  if (A.limit) queue = queue.slice(0, Number(A.limit));
  const runLabel = A.run ?? new Date().toISOString().replace(/[:.]/g, "-");
  const runDir = path.join(cfg.outDir, runLabel);
  for (const d of ["frames", "records"]) fs.mkdirSync(path.join(runDir, d), { recursive: true });
  const planned = queue.map((q) => ({ ...planShot(q.seed, cfg), set: q.set }));
  log(
    `${planned.length} shots planned (fixed ${sets.fixed.length}, held-out nonce ${sets.nonce}) -> ${runDir}`,
  );

  let lock = null;
  let game = null;
  const records = [];
  const failures = [];
  try {
    if (cfg.lock.take !== false) {
      lock = await takeLock({
        lockPath: cfg.lock.path,
        maxWaitMs: (cfg.lock.maxWaitMin ?? 20) * 60_000,
        info: { task: `postcard-sampler ${runLabel}`, runId: runLabel },
        log,
      });
      log(`GPU lock taken after ${Math.round(lock.waitedMs / 1000)} s (${lock.path})`);
    }
    game = await openGame(cfg, log);
    const run = {
      runId: runLabel,
      nonce: sets.nonce,
      configHash: planningHash(cfg),
      url: cfg.url,
      build: game.build,
      buildId: cfg.buildIdExpr ? await game.page.evaluate(cfg.buildIdExpr).catch(() => null) : null,
      adapter: game.adapter.renderer,
      window: game.windowMode,
    };
    const initialStateHash = hashState(game.initialState);
    fs.writeFileSync(
      path.join(runDir, "run.json"),
      JSON.stringify(
        {
          ...run,
          place: game.place,
          sets: { fixed: sets.fixed, heldout: sets.heldout },
          planned: planned.map((p) => ({ id: p.id, set: p.set, stratum: p.stratum })),
        },
        null,
        2,
      ),
    );
    for (const shot of planned) {
      const r = await poseShot(game.page, cfg, shot, game.place);
      if (!r.ok) {
        failures.push({ id: shot.id, set: shot.set, stratum: shot.stratum, rejected: r.rejected });
        log(
          `${shot.id} ${shot.stratum}: NO VALID POSE after ${r.rejected.length} candidates (${[...new Set(r.rejected.map((x) => x.reason))].slice(0, 3).join("; ")})`,
        );
        continue;
      }
      const image = path.join("frames", `${shot.id}.png`);
      await game.page.screenshot({ path: path.join(runDir, image) });
      const rec = makeRecord({
        shot,
        set: shot.set,
        attempt: r.attempt,
        rejected: r.rejected,
        pose: r.pose,
        probes: r.probes,
        state: r.state,
        run,
        place: game.place,
        initialStateHash,
        image,
      });
      fs.writeFileSync(
        path.join(runDir, "records", `${shot.id}.json`),
        JSON.stringify(rec, null, 2),
      );
      records.push(rec);
      log(
        `${shot.id} ${shot.set} ${shot.stratum} h=${shot.hour ?? "-"} attempt ${r.attempt.i + 1} (${r.rejected.length} rejected)`,
      );
    }
  } finally {
    if (game) {
      await game.context.close().catch(() => {});
      removeDir(game.profile);
    }
    lock?.release();
  }
  const cov = buildCoverage({ planned, records, failures });
  fs.writeFileSync(
    path.join(runDir, "coverage.json"),
    JSON.stringify({ ...cov, failures }, null, 2),
  );
  fs.writeFileSync(path.join(runDir, "coverage.md"), coverageMarkdown(cov));
  console.log(coverageMarkdown(cov));
  console.log(`run: ${runDir}`);
  if (game?.errors.length)
    console.log(`page errors: ${game.errors.length} (first: ${game.errors[0]})`);
}

if (isEntrypoint(import.meta.url)) await main();
