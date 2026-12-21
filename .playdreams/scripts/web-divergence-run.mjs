// The browser half of `run-web-smoke.mjs --divergence <spec.json>`: plays the control, the two
// takes and the optional recover script, each on a FRESH page from the same seed, through normal
// controls only (Playwright keyboard / mouse on the page), sampling the read-only
// `__GAME_TEST__.renderGameToText()` snapshot after every step. Judging is web-divergence.mjs.
//
// Time is stepped with `advanceTime` (the contract's fixed-timestep clock — it moves time, never
// state the player controls). The one other test API touched is `setSeed`, which is the matched
// start every run shares.
//
// Writes, under .playdreams/var/screenshots/web/divergence-<ts>/: one end-of-run PNG per run with
// a provenance sidecar (origin engine-capture; input scripted for the takes, none for the control;
// inputFile = `<spec file>#<run>`) and `divergence.json` (verdict, checks, the first observable
// outcome difference, side-effect counts, captures).
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { stampCaptureSidecar } from "./capture-provenance.mjs";
import { repoRoot, VAR_DIR } from "./paths.mjs";
import { line, unverifiable } from "./verdict.mjs";
import { evaluateDivergence, UNIT, validateSpec } from "./web-divergence.mjs";
import { launchGameTestPage } from "./web-run-util.mjs";

const ROOT = repoRoot(import.meta.url);
const TOOL = "web-divergence";

export function loadSpec(specPath) {
  if (!specPath) return { ok: false, reason: "no divergence spec given" };
  let raw;
  try {
    raw = JSON.parse(readFileSync(specPath, "utf8"));
  } catch (e) {
    return { ok: false, reason: `divergence spec unreadable (${specPath}): ${e.message}` };
  }
  const v = validateSpec(raw);
  return v.ok
    ? { ok: true, spec: v.spec }
    : { ok: false, reason: `divergence spec invalid: ${v.errors.join("; ")}` };
}

async function step(gp, s, stepMs) {
  if ("key" in s) {
    await gp.page.keyboard.down(s.key);
    await gp.advanceTime(s.holdMs ?? stepMs);
    await gp.page.keyboard.up(s.key);
  } else if ("click" in s) {
    await gp.page.mouse.click(s.click[0], s.click[1], s.button ? { button: s.button } : undefined);
    await gp.advanceTime(stepMs);
  } else await gp.advanceTime(s.wait);
}

// One run on a fresh page. `script` null = the no-input control (time only).
async function playRun({ playwright, url, launch, spec, script, png }) {
  const gp = await launch({ playwright, url });
  try {
    if (!gp.hasGameTest) return { ok: false, reason: "window.__GAME_TEST__ never appeared" };
    await gp.setSeed(spec.seed);
    const start = await gp.renderGameToText();
    const samples = [];
    if (script)
      for (const s of script) {
        await step(gp, s, spec.stepMs);
        samples.push(await gp.renderGameToText());
      }
    else {
      for (let t = 0; t < spec.idleMs; t += spec.stepMs)
        await gp.advanceTime(Math.min(spec.stepMs, spec.idleMs - t));
      samples.push(await gp.renderGameToText());
    }
    let shot = null;
    if (png) {
      try {
        await gp.page.screenshot({ path: png });
        shot = png;
      } catch {
        /* a failed capture never fails the judgement */
      }
    }
    const errors = [...(gp.pageErrors ?? []), ...(gp.consoleErrors ?? [])];
    return { ok: true, start, samples, end: samples.at(-1), png: shot, errors };
  } finally {
    await gp.close();
  }
}

const slug = (now = new Date()) => now.toISOString().replace(/[:.]/g, "-");

/**
 * Run the whole divergence pass. Never throws on a game problem; returns
 * { ok, status, line, reason?, checks, firstDifference, effects, captures, reportPath }.
 */
export async function runDivergencePass(
  playwright,
  url,
  specPath,
  { launch = launchGameTestPage, root = ROOT, outDir = null, now = new Date() } = {},
) {
  const loaded = loadSpec(specPath);
  const bail = (reason) => {
    const v = unverifiable(reason, { unit: UNIT });
    return { ok: false, status: v.status, line: line(TOOL, v), reason };
  };
  if (!loaded.ok) return bail(loaded.reason);
  const { spec } = loaded;
  const dir = outDir ?? path.join(root, VAR_DIR, "screenshots", "web", `divergence-${slug(now)}`);
  mkdirSync(dir, { recursive: true });
  const specLabel = path.basename(specPath);
  const plan = [
    { id: "control", script: null },
    ...spec.takes.map((t, i) => ({ id: `take${"AB"[i]}`, script: t.script })),
    ...(spec.recover ? [{ id: "recover", script: spec.recover.script }] : []),
  ];
  const runs = {};
  const captures = [];
  const errors = {};
  for (const p of plan) {
    const png = path.join(dir, `${p.id}.png`);
    const r = await playRun({ playwright, url, launch, spec, script: p.script, png });
    if (!r.ok) return bail(`${p.id}: ${r.reason}`);
    runs[p.id] = r;
    if (r.errors.length) errors[p.id] = r.errors;
    if (r.png) {
      const provenance = stampCaptureSidecar(r.png, {
        origin: "engine-capture",
        input: p.script ? "scripted" : "none",
        inputFile: `${specLabel}#${p.id}`,
        label: `divergence-${p.id}`,
        root,
      });
      captures.push({ run: p.id, pngPath: path.resolve(r.png), provenance });
    }
  }
  const res = evaluateDivergence(spec, {
    control: runs.control,
    takes: [runs.takeA, runs.takeB],
    recover: runs.recover,
  });
  const out = {
    ok: res.verdict.status === "pass",
    status: res.verdict.status,
    line: line(TOOL, res.verdict),
    ...(res.verdict.reason ? { reason: res.verdict.reason } : {}),
    seed: spec.seed,
    outcome: spec.outcome,
    checks: res.checks,
    firstDifference: res.firstDifference,
    effects: res.effects,
    outcomes: res.outcomes,
    captures,
    ...(Object.keys(errors).length ? { errors } : {}),
  };
  const reportPath = path.join(dir, "divergence.json");
  try {
    writeFileSync(reportPath, `${JSON.stringify(out, null, 2)}\n`);
    out.reportPath = path.resolve(reportPath);
  } catch {
    /* the verdict still returns */
  }
  return out;
}

export function printDivergence(d, log = console.log) {
  if (!d) return;
  if (d.skipped) return log(`[web-smoke] divergence: SKIP (${d.reason})`);
  log(`[web-smoke] divergence: ${d.line}`);
  for (const c of d.checks ?? [])
    log(`[web-smoke]   ${c.ok ? "ok  " : "FAIL"} ${c.check} — ${c.detail}`);
  const f = d.firstDifference;
  if (f)
    log(
      `[web-smoke]   first outcome difference: ${f.field} at step ${f.step}: ${JSON.stringify(f.a)} vs ${JSON.stringify(f.b)}`,
    );
  if (d.reportPath) log(`[web-smoke]   report: ${d.reportPath}`);
}
