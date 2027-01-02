#!/usr/bin/env node
// blender-prop — gate and export a low-poly prop: a pre-export mesh audit (n-gons, non-manifold
// edges, loose geometry, zero-area faces, triangle budget) and a per-engine export (Godot and web:
// .glb; Unity: .fbx, or .glb with --format glb when the project has glTFast). The export lands at
// --out only when the audit passes, so a failing prop never reaches the game.
//   node .playdreams/scripts/blender-prop.mjs --model crate.blend --engine godot --out Game/art/props/crate.glb
//     [--format glb|fbx] [--tri-budget 1500] [--report audit.json]
import "./lib/script-run.mjs";
import { copyFileSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, extname, join, relative, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { recordArt, recordRoot } from "./art-registry-record.mjs";
import { blenderPreflight } from "./blender-bin.mjs";
import { runBlender, SCRIPTS_DIR } from "./blender-run.mjs";
import { loadEnvOrExit } from "./lib/env-layers.mjs";
import { makeProjectTempDir } from "./lib/project-tmp.mjs";
import { escapesDir } from "./lib/win-cmd.mjs";
import { report, unverifiable, verdict } from "./verdict.mjs";

const TOOL = "blender-prop";
const UNIT = "mesh(es)";
export const ENGINE_FORMAT = { godot: "glb", web: "glb", unity: "fbx" };
const RULES = [
  ["ngons", "n-gon face(s)"],
  ["nonManifoldEdges", "non-manifold edge(s)"],
  ["looseVerts", "loose vertex(es)"],
  ["looseEdges", "loose edge(s)"],
  ["zeroAreaFaces", "zero-area face(s)"],
];

export function propVerdict(audits, { triBudget = null } = {}) {
  if (!audits.length) return unverifiable("the model held no mesh objects", { unit: UNIT });
  const failures = [];
  let tris = 0;
  for (const a of audits) {
    tris += a.tris;
    for (const [key, label] of RULES)
      if (a[key] > 0) failures.push(`${a.object}: ${a[key]} ${label}`);
  }
  if (Number.isFinite(triBudget) && tris > triBudget)
    failures.push(`${tris} triangles over the ${triBudget} budget`);
  const n = audits.length;
  return failures.length
    ? verdict({ status: "fail", checked: n, of: n, unit: UNIT, reason: failures.join("; ") })
    : verdict({ status: "pass", checked: n, of: n, unit: UNIT, detail: `${tris} tris` });
}

/** Lineage (plan 2026-12-09 step 11): the export is a `rendered` record from Blender; the source
 *  model is named by its project path when it lives in the project (it is not media, so no parent). */
export function recordProp(root, { out, model, engine, format, tris }) {
  if (!root) return { artId: null };
  const rel = relative(resolve(root), resolve(model));
  const input = rel && !escapesDir(rel) ? rel.split("\\").join("/") : null;
  return recordArt(root, {
    files: [out],
    origin: "rendered",
    generator: {
      tool: TOOL,
      provider: "blender",
      model: null,
      op: "export",
      params: { engine, format, tris, ...(input ? { input } : {}) },
    },
    cost: { estUsd: 0, actualUsd: null, basis: "free" },
  });
}

export function main(argv, { root } = {}) {
  loadEnvOrExit(".");
  const flag = (n, d) => (argv.includes(n) ? argv[argv.indexOf(n) + 1] : d);
  const model = flag("--model");
  const out = flag("--out");
  const engine = flag("--engine");
  const format = flag("--format", ENGINE_FORMAT[engine]);
  const budget = flag("--tri-budget");
  const fail = (reason) => report(TOOL, verdict({ status: "fail", unit: UNIT, reason }));
  if (!model || !out || !engine)
    return fail("usage: --model <file> --engine godot|unity|web --out <file>");
  if (!format) return fail(`unknown engine "${engine}" (godot, unity or web)`);
  if (extname(out).toLowerCase() !== `.${format}`)
    return fail(`--out must end in .${format} for ${engine}`);
  const triBudget = budget === undefined ? null : Number(budget);
  if (triBudget !== null && !(Number.isInteger(triBudget) && triBudget > 0))
    return fail(`--tri-budget must be a positive integer, got "${budget}"`);
  const pre = blenderPreflight();
  if (!pre.ok) return report(TOOL, unverifiable(`${pre.reason}. ${pre.hint}`, { unit: UNIT }));
  const tmp = makeProjectTempDir("pd-prop-");
  try {
    const staged = join(tmp, `export.${format}`);
    const src = resolve(model);
    const blend = extname(src).toLowerCase() === ".blend" ? src : null;
    const args = ["--model", src, "--out", staged, "--format", format];
    const script = join(SCRIPTS_DIR, "pd_prop_export.py");
    const r = runBlender({ bin: pre.bin, script, args, blend });
    if (!r.ok) return fail(r.reason);
    const v = propVerdict(r.result.audits, { triBudget });
    if (flag("--report"))
      writeFileSync(
        flag("--report"),
        `${JSON.stringify({ audits: r.result.audits, verdict: v }, null, 2)}\n`,
      );
    if (v.status === "pass") {
      mkdirSync(dirname(resolve(out)), { recursive: true });
      copyFileSync(staged, out);
      const tris = r.result.audits.reduce((n, a) => n + a.tris, 0);
      recordProp(recordRoot(root), { out, model, engine, format, tris });
    }
    return report(TOOL, v);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

const entry = process.argv[1];
if (entry && import.meta.url === pathToFileURL(entry).href)
  process.exit(main(process.argv.slice(2)));
