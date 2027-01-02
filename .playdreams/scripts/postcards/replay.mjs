import "../lib/script-run.mjs";
// Re-pose one recorded frame from its replay record (no re-sampling) and check it resolves to the same pose.
//   node replay.mjs --config postcard.config.json --record <run>/records/<id>.json [--out file.png]
// Exit 0 = same pose; 1 = pose differs or the recorded candidate is no longer valid (world or rules changed).
import fs from "node:fs";
import path from "node:path";
import { isEntrypoint } from "../entrypoint.mjs";
import { removeDir } from "../realgpu-perf/lib/launch.mjs";
import { takeLock } from "../realgpu-perf/lib/lock.mjs";
import { report, verdict } from "../verdict.mjs";
import { loadConfig, openGame, poseShot } from "./lib/capture.mjs";
import { planningHash } from "./lib/plan.mjs";
import { hashState, missingRecordKeys, poseDiff } from "./lib/record.mjs";

// The CLI runs only as the process entry: an import (the post-update smoke-import gate) runs nothing.
async function main() {
  const A = {};
  for (let i = 2; i < process.argv.length; i++)
    if (process.argv[i].startsWith("--")) A[process.argv[i].slice(2)] = process.argv[i + 1];
  if (!A.config || !A.record) {
    console.error(
      "usage: node replay.mjs --config postcard.config.json --record <run>/records/<id>.json",
    );
    process.exit(2);
  }
  const cfg = loadConfig(A.config);
  const rec = JSON.parse(fs.readFileSync(A.record, "utf8"));
  const miss = missingRecordKeys(rec);
  if (miss.length) throw new Error(`record incomplete, cannot replay: ${miss.join(", ")}`);
  const warn = [];
  if (rec.run.configHash !== planningHash(cfg))
    warn.push("planning config changed since capture (the record, not the seed, is replayed)");
  const shot = {
    id: rec.id,
    seed: rec.seed,
    slot: rec.slot,
    stratum: rec.stratum,
    hour: rec.hour,
    camera: rec.camera,
    params: rec.params,
    candidates: [rec.candidate],
  };
  let lock = null;
  let game = null;
  let outcome = "the replay did not complete";
  try {
    if (cfg.lock.take !== false)
      lock = await takeLock({
        lockPath: cfg.lock.path,
        maxWaitMs: (cfg.lock.maxWaitMin ?? 20) * 60_000,
        info: { task: `postcard replay ${rec.id}` },
      });
    game = await openGame(cfg);
    if (hashState(game.initialState) !== rec.initialStateHash)
      warn.push("initial game state differs from the capture (build or save changed)");
    const r = await poseShot(game.page, cfg, shot, game.place, { onlyAttempt: rec.attempt });
    if (!r.ok)
      console.log(`recorded candidate ${rec.attempt} is no longer valid: ${r.rejected[0]?.reason}`);
    else {
      const out = A.out ?? path.join(path.dirname(A.record), `${rec.id}.replay.png`);
      await game.page.screenshot({ path: out });
      const d = poseDiff(rec.pose, r.pose);
      console.log(
        d.length ? `POSE DIFFERS:\n  ${d.join("\n  ")}` : `same pose; replay frame ${out}`,
      );
      outcome = d.length ? "the recorded pose no longer resolves the same" : null;
    }
  } finally {
    if (game) {
      await game.context.close().catch(() => {});
      removeDir(game.profile);
    }
    lock?.release();
  }
  for (const w of warn) console.log(`WARNING: ${w}`);
  const one = { checked: 1, of: 1, unit: "replayed frame(s)" };
  process.exitCode = report(
    "postcard-replay",
    outcome
      ? verdict({ status: "fail", ...one, reason: outcome })
      : verdict({ status: "pass", ...one, detail: "same pose" }),
  );
}

if (isEntrypoint(import.meta.url)) await main();
