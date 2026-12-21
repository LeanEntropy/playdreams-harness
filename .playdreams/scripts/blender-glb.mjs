#!/usr/bin/env node
// blender-glb — inspect and clean an imported (often AI-generated) rigged GLB for the game: find the
// generator's helper meshes BY ROLE (unskinned, off the rig, untextured, small; never by name, so a
// small skinned eye survives), scale to a height with the feet at z=0, turn it to face an axis, and
// prove the result by RE-IMPORTING it: helpers gone, every other mesh kept, height, feet, facing,
// joints and clips held. The export lands at --out only on a pass, so a bad clean never reaches the
// game. --keep / --remove override any classification (the user's call wins).
//   node .playdreams/scripts/blender-glb.mjs inspect --model hero.glb [--stills <dir>] [--report r.json]
//   node .playdreams/scripts/blender-glb.mjs clean --model hero.glb --out Game/art/chars/hero.glb
//     [--height 1.7] [--facing +Z|-Z|+X|-X] [--keep a,b] [--remove a,b] [--tex-max 1024]
//     [--expect-clips Idle,Walk] [--in-place] [--report r.json]
// Every Blender run is bounded: 5 min by default, --timeout-sec N for a heavy model.
import "./lib/script-run.mjs";
import { copyFileSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, extname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { blenderPreflight } from "./blender-bin.mjs";
import { runBlender, SCRIPTS_DIR } from "./blender-run.mjs";
import { loadEnvOrExit } from "./lib/env-layers.mjs";
import { makeProjectTempDir } from "./lib/project-tmp.mjs";
import { report, unverifiable, verdict } from "./verdict.mjs";

const TOOL = "blender-glb";
const UNIT = "check(s)";
const SCRIPT = join(SCRIPTS_DIR, "pd_glb_qa.py");
export const AXES = ["+Z", "-Z", "+X", "-X"];
/** A helper is at most this fraction of the model's height (Tripo's icosphere is ~2-5%). */
export const HELPER_MAX_RATIO = 0.15;
/** An in-place clip may drift this fraction of the model's height between its first and last frame. */
export const IN_PLACE_MAX_RATIO = 0.05;

/**
 * Decide each mesh's role from the facts pd_glb_qa.py measured. Only a rigged model has helpers:
 * a mesh that is not skinned, not parented to the rig, carries no texture and is small cannot be
 * part of the animated character. A loose mesh that fails any of those tests is KEPT with a
 * warning: removal on a guess is how a legitimate part gets lost.
 */
export function classifyMeshes(meshes, { joints = 0 } = {}, { keep = [], remove = [] } = {}) {
  return meshes.map((m) => {
    const out = (role, reason, rm = false) => ({ name: m.name, role, reason, remove: rm });
    if (keep.includes(m.name)) return out("kept-by-user", "--keep");
    if (remove.includes(m.name)) return out("removed-by-user", "--remove", true);
    if (!joints) return out("static", "no rig in the file");
    if (m.skinned) return out("skinned", "deformed by the rig");
    if (m.rigParent) return out("attachment", "parented to the rig");
    if (!m.textured && m.sizeRatio <= HELPER_MAX_RATIO)
      return out(
        "helper",
        `unskinned, off the rig, untextured, ${Math.round(m.sizeRatio * 100)}% of the height`,
        true,
      );
    return out(
      "loose",
      "not skinned or parented: it will not follow the rig (kept; --remove it if it is debris)",
    );
  });
}

/** Blender world XY facing -> glTF axis (glTF +Z = Blender -Y; glTF's front is +Z). */
export function facingAxis(xy) {
  if (!Array.isArray(xy)) return null;
  const [x, y] = xy;
  if (Math.abs(x) > Math.abs(y)) return x > 0 ? "+X" : "-X";
  return y > 0 ? "-Z" : "+Z";
}

/** The re-import verdict: every promise the clean made, checked on the exported file. */
export function glbVerdict(after, plan, opts = {}) {
  const fails = [];
  const names = new Set(after.meshes.map((m) => m.name));
  let checked = 0;
  for (const n of plan.remove) {
    checked++;
    if (names.has(n)) fails.push(`${n} still present`);
  }
  for (const n of plan.keep) {
    checked++;
    if (!names.has(n)) fails.push(`${n} was lost`);
  }
  if (opts.height) {
    checked++;
    if (Math.abs(after.height - opts.height) > opts.height * 0.01)
      fails.push(`height ${after.height} m, not ${opts.height}`);
    checked++;
    if (Math.abs(after.minZ) > 0.001) fails.push(`feet at z=${after.minZ}, not 0`);
  }
  if (opts.facing) {
    checked++;
    const got = facingAxis(after.facing);
    if (got !== opts.facing)
      fails.push(`faces ${got ?? "an unreadable direction"}, not ${opts.facing}`);
  }
  if (Number.isInteger(opts.sourceJoints)) {
    checked++;
    if (after.joints !== opts.sourceJoints)
      fails.push(`${after.joints} joints, the source had ${opts.sourceJoints}`);
  }
  const clips = new Set(after.clips.map((c) => c.name));
  for (const n of opts.sourceClips ?? []) {
    checked++;
    if (!clips.has(n)) fails.push(`clip ${n} was lost`);
  }
  for (const n of opts.expectClips ?? []) {
    checked++;
    if (!clips.has(n)) fails.push(`expected clip ${n} is missing`);
  }
  for (const c of after.clips) {
    checked++;
    if (!(c.seconds > 0)) fails.push(`clip ${c.name} is empty`);
    if (opts.inPlace && c.travel > IN_PLACE_MAX_RATIO * (after.height || 1))
      fails.push(`clip ${c.name} travels ${c.travel} m (not in place)`);
  }
  if (!checked) return unverifiable("nothing to check on the re-import", { unit: UNIT });
  return fails.length
    ? verdict({ status: "fail", checked, of: checked, unit: UNIT, reason: fails.join("; ") })
    : verdict({ status: "pass", checked, of: checked, unit: UNIT });
}

const list = (s) =>
  s
    ? String(s)
        .split(",")
        .map((x) => x.trim())
        .filter(Boolean)
    : [];

function qa(bin, args, timeoutMs) {
  const r = runBlender({ bin, script: SCRIPT, args, timeoutMs });
  if (!r.ok) throw new Error(r.reason);
  return r.result;
}

export function main(argv, { preflight = blenderPreflight } = {}) {
  loadEnvOrExit(".");
  const [mode] = argv;
  const flag = (n, d) => (argv.includes(n) ? argv[argv.indexOf(n) + 1] : d);
  const fail = (reason) => report(TOOL, verdict({ status: "fail", unit: UNIT, reason }));
  const model = flag("--model");
  const out = flag("--out");
  if (!["inspect", "clean"].includes(mode) || !model)
    return fail("usage: inspect|clean --model <file.glb> [--out <file.glb>] (see the header)");
  if (mode === "clean" && !out) return fail("clean needs --out <file.glb>");
  if (out && extname(out).toLowerCase() !== ".glb") return fail("--out must end in .glb");
  const facing = flag("--facing");
  if (facing && !AXES.includes(facing)) return fail(`--facing must be one of ${AXES.join(" ")}`);
  const height = flag("--height") === undefined ? null : Number(flag("--height"));
  if (height !== null && !(height > 0)) return fail(`--height must be a positive number of metres`);
  const texMax = flag("--tex-max");
  if (texMax !== undefined && !(Number.isInteger(Number(texMax)) && Number(texMax) > 0))
    return fail("--tex-max must be a positive integer (pixels)");
  const tsec = flag("--timeout-sec");
  if (tsec !== undefined && !(Number(tsec) > 0))
    return fail("--timeout-sec must be a positive number");
  const timeoutMs = tsec === undefined ? null : Number(tsec) * 1000;
  const pre = preflight();
  if (!pre.ok) return report(TOOL, unverifiable(`${pre.reason}. ${pre.hint}`, { unit: UNIT }));
  const src = resolve(model);
  const writeReport = (o) =>
    flag("--report") && writeFileSync(flag("--report"), `${JSON.stringify(o, null, 2)}\n`);
  try {
    const stills = flag("--stills");
    const before = qa(
      pre.bin,
      [
        "--mode",
        "inspect",
        "--model",
        src,
        ...(stills && mode === "inspect" ? ["--stills", resolve(stills)] : []),
      ],
      timeoutMs,
    );
    const roles = classifyMeshes(before.meshes, before, {
      keep: list(flag("--keep")),
      remove: list(flag("--remove")),
    });
    if (mode === "inspect") {
      writeReport({ before, roles });
      console.log(JSON.stringify({ ...before, roles }, null, 2));
      return 0;
    }
    const plan = {
      remove: roles.filter((r) => r.remove).map((r) => r.name),
      keep: roles.filter((r) => !r.remove).map((r) => r.name),
    };
    const tmp = makeProjectTempDir("pd-glb-");
    try {
      const staged = join(tmp, "clean.glb");
      const args = [
        "--mode",
        "clean",
        "--model",
        src,
        "--out",
        staged,
        "--remove",
        plan.remove.join(","),
      ];
      if (height) args.push("--height", String(height));
      if (facing) args.push("--facing", facing);
      if (texMax) args.push("--tex-max", texMax);
      const cleaned = qa(pre.bin, args, timeoutMs);
      const after = qa(pre.bin, ["--mode", "inspect", "--model", staged], timeoutMs);
      const v = glbVerdict(after, plan, {
        height,
        facing,
        inPlace: argv.includes("--in-place"),
        expectClips: list(flag("--expect-clips")),
        sourceJoints: before.joints,
        sourceClips: before.clips.map((c) => c.name),
      });
      writeReport({ before, roles, cleaned, after, verdict: v });
      for (const r of roles.filter((x) => x.role === "loose"))
        console.log(`[${TOOL}] note: ${r.name} ${r.reason}`);
      if (v.status === "pass") {
        mkdirSync(dirname(resolve(out)), { recursive: true });
        copyFileSync(staged, out);
      }
      return report(TOOL, v);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  } catch (e) {
    return fail(e.message);
  }
}

const entry = process.argv[1];
if (entry && import.meta.url === pathToFileURL(entry).href)
  process.exit(main(process.argv.slice(2)));
