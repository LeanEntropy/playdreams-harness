#!/usr/bin/env node
// blender-sprites — render a 3D model into a directional sprite sheet from a FIXED orthographic rig
// (iso8: 8 azimuths isometric; top4/top16: 4 or 16 top-down), transparent PNGs, ONE union crop for
// every direction so they stay registered, packed into <name>.png + <name>.sheet.json. Pin
// --ortho-scale across a set so every asset shares one pixels-per-unit (the pass line prints it).
//   node .playdreams/scripts/blender-sprites.mjs --model hero.glb --out art/sprites/hero [--name hero]
//     [--view iso8|top4|top16] [--size 256] [--ortho-scale 3.2] [--elevation 30] [--render eevee|workbench|cycles] [--pad 2]
import "./lib/help-gate.mjs";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { basename, extname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { recordArt, recordRoot } from "./art-registry-record.mjs";
import { blenderPreflight } from "./blender-bin.mjs";
import { runBlender, SCRIPTS_DIR } from "./blender-run.mjs";
import { packSheet } from "./jen-frames-atlas.mjs";
import { alphaBBox, cropRgba } from "./jen-remove-bg.mjs";
import { loadEnvOrExit } from "./lib/env-layers.mjs";
import { withPipelineEvent } from "./lib/pipeline-event.mjs";
import { makeProjectTempDir } from "./lib/project-tmp.mjs";
import { decodePng, encodePng } from "./png-codec.mjs";
import { report, unverifiable, verdict } from "./verdict.mjs";

// A sprite set renders many directions in one run (cycles on CPU is slow): it keeps the 10 min
// bound it always had, above the 5 min runner default.
const SPRITE_TIMEOUT_MS = 10 * 60 * 1000;

const TOOL = "blender-sprites";
const UNIT = "direction(s)";

export function unionBox(frames) {
  let box = null;
  for (const f of frames) {
    const b = alphaBBox(f.data, f.width, f.height);
    if (!b) continue;
    box = box
      ? {
          minX: Math.min(box.minX, b.minX),
          minY: Math.min(box.minY, b.minY),
          maxX: Math.max(box.maxX, b.maxX),
          maxY: Math.max(box.maxY, b.maxY),
        }
      : { ...b };
  }
  return box;
}

export function buildSheet(frames, meta, name, pad = 2) {
  const empty = frames.flatMap((f, i) => (alphaBBox(f.data, f.width, f.height) ? [] : [i]));
  if (empty.length)
    return {
      ok: false,
      reason: `direction(s) ${empty.join(", ")} rendered empty: the model is out of frame`,
    };
  const box = unionBox(frames);
  const cells = frames.map((f) => cropRgba(f.data, f.width, f.height, box, pad));
  const { sheet, contract } = packSheet(cells, { name, fps: 0, loop: false });
  const extra = {
    source: "blender-sprites",
    view: meta.view,
    directions: meta.frames.map((f) => f.azimuth),
    elevation: meta.elevation,
    orthoScale: meta.orthoScale,
    pxPerUnit: meta.pxPerUnit,
  };
  return { ok: true, cells, sheet, contract: { ...contract, ...extra } };
}

function parse(argv) {
  const flag = (n, d) => (argv.includes(n) ? argv[argv.indexOf(n) + 1] : d);
  const model = flag("--model");
  return {
    model,
    out: flag("--out"),
    name: flag("--name", model ? basename(model, extname(model)) : "sprite"),
    view: flag("--view", "iso8"),
    size: Number(flag("--size", 256)),
    orthoScale: flag("--ortho-scale"),
    elevation: flag("--elevation"),
    render: flag("--render", "eevee"),
    pad: Number(flag("--pad", 2)),
  };
}

function write(outDir, name, built) {
  mkdirSync(outDir, { recursive: true });
  for (const [i, c] of built.cells.entries())
    writeFileSync(join(outDir, `${name}_dir${String(i).padStart(2, "0")}.png`), encodePng(c));
  writeFileSync(join(outDir, `${name}.png`), encodePng(built.sheet));
  writeFileSync(join(outDir, `${name}.sheet.json`), `${JSON.stringify(built.contract, null, 2)}\n`);
}

// Provenance: provider "blender", model = the render engine. The rig (view/elevation/ortho scale)
// is recorded as the render actually resolved it, so an unpinned run still names its rig.
function register(root, o, file, rig) {
  const params = {
    size: o.size,
    view: rig.view ?? o.view,
    elevation: rig.elevation ?? o.elevation,
    orthoScale: rig.orthoScale ?? o.orthoScale,
  };
  recordArt(recordRoot(root), {
    files: [file],
    origin: "rendered",
    generator: { tool: TOOL, provider: "blender", model: o.render, op: "render", params },
    cost: { estUsd: 0, actualUsd: null, basis: "free" },
    label: o.name,
  });
}

export function main(argv, { preflight = blenderPreflight, run = runBlender, root } = {}) {
  loadEnvOrExit(".");
  const o = parse(argv);
  if (!o.model || !o.out)
    return report(
      TOOL,
      verdict({ status: "fail", unit: UNIT, reason: "usage: --model <file> --out <dir>" }),
    );
  const pre = preflight();
  if (!pre.ok) return report(TOOL, unverifiable(`${pre.reason}. ${pre.hint}`, { unit: UNIT }));
  const tmp = makeProjectTempDir("pd-sprites-");
  try {
    const model = resolve(o.model);
    const args = [
      "--model",
      model,
      "--out",
      tmp,
      "--view",
      o.view,
      "--size",
      String(o.size),
      "--render",
      o.render,
    ];
    if (o.orthoScale) args.push("--ortho-scale", String(o.orthoScale));
    if (o.elevation) args.push("--elevation", String(o.elevation));
    const blend = extname(model).toLowerCase() === ".blend" ? model : null;
    const script = join(SCRIPTS_DIR, "pd_sprite_render.py");
    const r = run({ bin: pre.bin, script, args, blend, timeoutMs: SPRITE_TIMEOUT_MS });
    if (!r.ok) return report(TOOL, verdict({ status: "fail", unit: UNIT, reason: r.reason }));
    const frames = r.result.frames.map((f) => decodePng(readFileSync(f.path)));
    const built = buildSheet(frames, r.result, o.name, o.pad);
    if (!built.ok)
      return report(TOOL, verdict({ status: "fail", unit: UNIT, reason: built.reason }));
    write(o.out, o.name, built);
    register(root, o, join(resolve(o.out), `${o.name}.png`), r.result);
    const n = frames.length;
    const detail = `${join(o.out, o.name)}.png at ${r.result.pxPerUnit.toFixed(2)} px/unit (pin --ortho-scale ${r.result.orthoScale.toFixed(4)} for the rest of the set)`;
    return report(TOOL, verdict({ status: "pass", checked: n, of: n, unit: UNIT, detail }));
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

const entry = process.argv[1];
if (entry && import.meta.url === pathToFileURL(entry).href)
  withPipelineEvent("blender-sprites", () => process.exit(main(process.argv.slice(2))), {
    untilExit: true,
  });
