// device-perf-verdict — the representative-renderer performance verdict (plan v2 §6). Compares the
// two INDEPENDENT device sources against a declared device-class budget and returns one of exactly
// three statuses:
//
//   pass          — measured on a real renderer, inside budget, and the two sources do not disagree
//   fail          — measured, and over budget
//   unverifiable  — NOT measured on a real renderer. Never a pass. This is the status for a missing
//                   device, a software-GL context, a headless/dummy renderer, an engine sample that
//                   the OS sample contradicts, and for any static/lint input.
//
// The rule that gives this module its point (§6.2): `run-perf.mjs` and any static asset lint are
// STRUCTURALLY unable to see GPU, texture or draw-call cost, so they are accepted here only as
// `advisory` sources and can never move the status off `unverifiable` on their own. A clean lint
// with a failing device run fails.
import "./lib/script-run.mjs";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { canonicalStringify } from "./release-verify-core.mjs";

// ── the declared device class ────────────────────────────────────────────────
// Target decided by the user for this project: a MID-RANGE Android phone roughly three years old
// (Pixel 6a / Snapdragon 7-series class). Every number below is `assumed` — derived from that class
// decision, NOT measured on a device — and says so in its own record, so a report can state which
// budgets are evidence and which are still hypotheses. A budget flips to `measured` only when a
// calibration run on the named device class produces it.
export const DEVICE_CLASSES = {
  "midrange-android-3yr": {
    label: "mid-range Android, ~3 years old",
    exemplars: "Pixel 6a / Snapdragon 7-series class",
    budgets: {
      minFps: {
        value: 47,
        provenance: "assumed",
        why: "60 Hz panel with headroom for thermal throttle",
      },
      frameMsP95: {
        value: 29,
        provenance: "assumed",
        why: "p95 inside two vsync intervals at 60 Hz",
      },
      gpuCompletionMsP95: {
        value: 24,
        provenance: "assumed",
        why: "GPU bucket must not itself fill the frame",
      },
      drawCalls: { value: 120, provenance: "assumed", why: "2D casual on a tiled mobile GPU" },
      memoryMb: { value: 256, provenance: "assumed", why: "peak resident PSS on a 4 GB device" },
      textureMemMb: {
        value: 96,
        provenance: "assumed",
        why: "the cost footage-derived art inflates first",
      },
      jankPct: {
        value: 5,
        provenance: "assumed",
        why: "platform jank rate on a healthy casual title",
      },
      firstUseStallMs: {
        value: 120,
        provenance: "assumed",
        why: "the sprite_death precedent: 219 ms / 13 dropped frames was a real defect",
      },
    },
  },
};

export const DEFAULT_DEVICE_CLASS = "midrange-android-3yr";

// The digest of the exact budget VALUES a verdict was measured against. It is frozen into the
// release contract and re-checked by release-policy, so a budget loosened after the fact cannot
// resurrect an earlier pass — the verdict simply stops matching the contract it claims to satisfy.
export function budgetDigest(budgets) {
  const flat = Object.fromEntries(
    Object.entries(budgets ?? {}).map(([k, v]) => [k, v?.value ?? v ?? null]),
  );
  return `sha256:${createHash("sha256").update(canonicalStringify(flat)).digest("hex")}`;
}

export function resolveBudgets(deviceClass = DEFAULT_DEVICE_CLASS, overrides = {}) {
  const cls = DEVICE_CLASSES[deviceClass];
  if (!cls) throw new Error(`unknown device class "${deviceClass}"`);
  const budgets = {};
  for (const [k, v] of Object.entries(cls.budgets))
    budgets[k] =
      overrides[k] != null
        ? { value: Number(overrides[k]), provenance: "project-override", why: "config.json" }
        : v;
  return { deviceClass, label: cls.label, exemplars: cls.exemplars, budgets };
}

// Metric → budget key and direction. Everything except fps is an upper bound.
const RULES = [
  ["fps", "minFps", "min"],
  ["frameMsP95", "frameMsP95", "max"],
  ["gpuCompletionMsP95", "gpuCompletionMsP95", "max"],
  ["drawCalls", "drawCalls", "max"],
  ["memoryMb", "memoryMb", "max"],
  ["textureMemMb", "textureMemMb", "max"],
  ["jankPct", "jankPct", "max"],
  ["firstUseStallMs", "firstUseStallMs", "max"],
];

// A renderer we will accept a number from. Anything else is not a representative renderer, and a
// number taken from it is not evidence about the shipped build.
export function rendererIsRepresentative(engine = {}) {
  const name = String(engine.rendererName ?? engine.displayServer ?? "").toLowerCase();
  if (!name) return { ok: false, reason: "the probe reported no renderer name" };
  if (/headless|dummy/.test(name))
    return {
      ok: false,
      reason: `dummy/headless renderer (${name}) — cannot see GPU or texture cost at all`,
    };
  if (/swiftshader|llvmpipe|softpipe|software/.test(name))
    return {
      ok: false,
      reason: `software-GL renderer (${name}) — rejected exactly as local-launch-smoke rejects it for launch`,
    };
  return { ok: true, reason: name };
}

// Flatten the two sources into one metric set, recording WHICH source each number came from so the
// record never implies the engine measured something only the OS saw (or the reverse).
export function mergeMetrics({ engine = null, os = null } = {}) {
  const metrics = {};
  const provenance = {};
  const put = (k, v, src) => {
    if (Number.isFinite(v)) {
      metrics[k] = Number(v);
      provenance[k] = src;
    }
  };
  if (engine) {
    put("fps", engine.fps?.p50 ?? engine.fps?.mean, "engine");
    put("frameMsP95", engine.frameMs?.p95, "engine");
    put("drawCalls", engine.drawCalls?.max, "engine");
    put("textureMemMb", engine.textureMemMb?.max, "engine");
    put("memoryMb", engine.staticMemMb?.max, "engine");
    put("firstUseStallMs", engine.firstUseStallMs?.worst ?? engine.worstFirstUseStallMs, "engine");
  }
  if (os) {
    put("gpuCompletionMsP95", os.framestats?.gpuCompletionMs?.p95, "os");
    put("jankPct", os.summary?.jankPct, "os");
    if (Number.isFinite(os.memory?.totalPssMb)) put("memoryMb", os.memory.totalPssMb, "os");
    if (!Number.isFinite(metrics.frameMsP95)) put("frameMsP95", os.framestats?.frameMs?.p95, "os");
  }
  return { metrics, provenance };
}

// Do the two sources tell the same story? The engine's fps and the compositor's presented fps are
// the one quantity BOTH can see, so that is the cross-check. `unavailable` is its own answer and is
// not silently treated as agreement.
export function corroborate({ engine = null, os = null, tolerancePct = 25 } = {}) {
  const engineFps = engine?.fps?.p50 ?? engine?.fps?.mean;
  const osFps = os?.present?.presentedFps;
  if (!Number.isFinite(engineFps) || !Number.isFinite(osFps) || osFps <= 0)
    return {
      state: "unavailable",
      detail:
        "no independent OS present-timing read (gfxinfo/SurfaceFlinger coverage of a game drawing to its own surface is partial) — this verdict rests on ONE source",
    };
  const deltaPct = (Math.abs(engineFps - osFps) / Math.max(engineFps, osFps)) * 100;
  return {
    state: deltaPct <= tolerancePct ? "agree" : "disagree",
    engineFps: Number(engineFps.toFixed(2)),
    osFps: Number(osFps.toFixed(2)),
    deltaPct: Number(deltaPct.toFixed(1)),
    detail:
      deltaPct <= tolerancePct
        ? `engine ${engineFps.toFixed(1)} fps vs compositor ${osFps.toFixed(1)} fps — within ${tolerancePct}%`
        : `engine ${engineFps.toFixed(1)} fps vs compositor ${osFps.toFixed(1)} fps differ by ${deltaPct.toFixed(0)}% — an engine counter that disagrees with the compositor does not pass alone`,
  };
}

// The verdict. `sources` is the full evidence set; anything whose kind is not a device measurement
// is carried as advisory and can never contribute a pass.
export function devicePerfVerdict({
  engine = null,
  os = null,
  advisory = [],
  deviceClass = DEFAULT_DEVICE_CLASS,
  overrides = {},
  device = null,
} = {}) {
  const budget = resolveBudgets(deviceClass, overrides);
  const base = {
    deviceClass,
    budgets: budget.budgets,
    budgetDigest: budgetDigest(budget.budgets),
    device,
    advisory: advisory.map((a) => ({ ...a, canPass: false })),
  };
  const unverifiable = (reason) => ({
    ...base,
    ok: false,
    status: "unverifiable",
    reason,
    metrics: {},
    breaches: [],
  });

  if (!device?.ok)
    return unverifiable(
      device?.reason ??
        "no valid device — a representative-renderer perf number cannot be obtained without one, and a missing device is UNVERIFIABLE, never a pass",
    );
  if (!engine)
    return unverifiable("the in-engine probe produced no sample from the packaged build");
  const rend = rendererIsRepresentative(engine);
  if (!rend.ok) return unverifiable(`not a representative renderer: ${rend.reason}`);

  const cor = corroborate({ engine, os });
  if (cor.state === "disagree") return { ...unverifiable(cor.detail), corroboration: cor };

  const { metrics, provenance } = mergeMetrics({ engine, os });
  const breaches = [];
  const checked = [];
  const unchecked = [];
  for (const [metric, key, dir] of RULES) {
    const b = budget.budgets[key]?.value;
    const v = metrics[metric];
    if (!Number.isFinite(v) || !Number.isFinite(b)) {
      unchecked.push(metric);
      continue;
    }
    checked.push(metric);
    const ok = dir === "min" ? v >= b : v <= b;
    if (!ok)
      breaches.push({ metric, value: v, budget: b, direction: dir, source: provenance[metric] });
  }
  if (!checked.length)
    return { ...unverifiable("the run produced no comparable metric"), corroboration: cor };
  return {
    ...base,
    ok: breaches.length === 0,
    status: breaches.length === 0 ? "pass" : "fail",
    confidence: cor.state === "agree" ? "corroborated" : "single-source",
    corroboration: cor,
    metrics,
    provenance,
    checked,
    unchecked,
    breaches,
    renderer: rend.reason,
  };
}

export const EXIT = { pass: 0, fail: 1, unverifiable: 2 };

// CLI: node device-perf-verdict.mjs --run <device-perf-run.json> [--device-class <c>]
const entry = process.argv[1];
if (entry && import.meta.url === pathToFileURL(entry).href) {
  const argv = process.argv.slice(2);
  const flag = (n) => {
    const i = argv.indexOf(`--${n}`);
    return i >= 0 ? argv[i + 1] : undefined;
  };
  const runPath = flag("run");
  if (!runPath) {
    console.error(
      "usage: device-perf-verdict.mjs --run <device-perf-run.json> [--device-class <c>]",
    );
    process.exit(2);
  }
  const run = JSON.parse(readFileSync(runPath, "utf8"));
  const v = devicePerfVerdict({ ...run, deviceClass: flag("device-class") ?? run.deviceClass });
  console.log(JSON.stringify(v, null, 2));
  process.exit(EXIT[v.status] ?? 2);
}
