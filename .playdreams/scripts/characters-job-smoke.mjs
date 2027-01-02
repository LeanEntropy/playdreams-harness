#!/usr/bin/env node
// characters-job-smoke — real-Blender proof for Character Studio local jobs (characters-blender.mjs
// on blender-run.mjs). In a scratch copy under the project tmp dir it runs:
//   - bake_tint on a 2048-square atlas (the stock fox carries no texture atlas, so a flat grey
//     baseline JPEG is built here) with a half mask and a tint, checking the tint arithmetic;
//   - edit_rig on the stock CC0 fox: add one bone under Head, verified by the package's own checks.
// Each job runs twice and its output digest must be identical. One verdict line; no Blender (or
// Node older than 22.13 is not needed here) -> unverifiable.
//   node .playdreams/scripts/characters-job-smoke.mjs [--keep]
import "./lib/script-run.mjs";
import { createHash } from "node:crypto";
import { cpSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { blenderPreflight } from "./blender-bin.mjs";
import { characterBlenderRunner } from "./characters-blender.mjs";
import { loadEnvOrExit } from "./lib/env-layers.mjs";
import { makeProjectTempDir } from "./lib/project-tmp.mjs";
import { report, unverifiable, verdict } from "./verdict.mjs";

const TOOL = "characters-job-smoke";
const UNIT = "check(s)";
const PACKAGE = fileURLToPath(new URL("../studio-plugins/characters/", import.meta.url));
const SIZE = 2048;
const TINT = [0x56, 0xc4, 0xd5];
const sha = (b) => createHash("sha256").update(b).digest("hex");

const segment = (marker, body) => {
  const len = Buffer.alloc(2);
  len.writeUInt16BE(body.length + 2);
  return Buffer.concat([Buffer.from([0xff, marker]), len, body]);
};

/** A flat mid-grey 2048-square baseline JPEG: every 8x8 block is DC 0 (grey 128) and an EOB. */
export function flatGreyJpeg(size = SIZE) {
  const dim = [size >> 8, size & 255];
  const dqt = segment(0xdb, Buffer.from([0, ...Array(64).fill(1)]));
  const sof = segment(0xc0, Buffer.from([8, ...dim, ...dim, 1, 1, 0x11, 0]));
  // Standard luminance DC table (category 0 = "00"); an AC table whose one code "0" is EOB.
  const dcBits = [0, 1, 5, 1, 1, 1, 1, 1, 1, 0, 0, 0, 0, 0, 0, 0];
  const dc = segment(
    0xc4,
    Buffer.from([0x00, ...dcBits, ...Array.from({ length: 12 }, (_, i) => i)]),
  );
  const ac = segment(0xc4, Buffer.from([0x10, 1, ...Array(15).fill(0), 0x00]));
  const sos = segment(0xda, Buffer.from([1, 1, 0x00, 0, 63, 0]));
  const blocks = (size / 8) ** 2; // 3 zero bits each
  const scan = Buffer.alloc(Math.ceil((blocks * 3) / 8));
  return Buffer.concat([
    Buffer.from([0xff, 0xd8]),
    dqt,
    sof,
    dc,
    ac,
    sos,
    scan,
    Buffer.from([0xff, 0xd9]),
  ]);
}

/** Tint bytes + a 1-bit mask (little-endian bit order) selecting the top half of the atlas. */
function tintParams() {
  const bits = Buffer.alloc((SIZE * SIZE) / 8);
  bits.fill(0xff, 0, bits.length / 2);
  return Buffer.concat([Buffer.from(TINT), bits]);
}

function checkBake(out) {
  const plane = SIZE * SIZE * 4;
  if (out.length !== plane * 2) return `bake output is ${out.length} bytes`;
  const px = (base, row) => [...out.subarray(base + row * SIZE * 4, base + row * SIZE * 4 + 4)];
  const [top, bottom] = [px(0, 0), px(0, SIZE - 1)];
  const tinted = top.slice(0, 3).map((v, i) => Math.floor((v * TINT[i] + 127) / 255));
  if (JSON.stringify(px(plane, 0)) !== JSON.stringify([...tinted, top[3]]))
    return `masked texel ${px(plane, 0)} is not ${tinted}`;
  if (JSON.stringify(px(plane, SIZE - 1)) !== JSON.stringify(bottom))
    return "an unmasked texel changed";
  return null;
}

// The fox fixture names an optional skeleton root the rig checks refuse; drop it in the scratch copy
// (the package's rig.test.mjs does the same) and repin rev.json. → the new model digest.
export function stripSkeletonRoot(base) {
  const raw = readFileSync(join(base, "model.glb"));
  const end = 20 + raw.readUInt32LE(12);
  const doc = JSON.parse(raw.subarray(20, end));
  delete doc.skins[0].skeleton;
  const bin = raw.subarray(end + 8);
  let json = JSON.stringify(doc);
  json = json.padEnd(Math.ceil(json.length / 4) * 4);
  const head = Buffer.alloc(20);
  const total = 20 + json.length + 8 + bin.length;
  for (const [i, n] of [0x46546c67, 2, total, json.length, 0x4e4f534a].entries())
    head.writeUInt32LE(n, i * 4);
  const binHead = Buffer.alloc(8);
  binHead.writeUInt32LE(bin.length, 0);
  binHead.writeUInt32LE(0x004e4942, 4);
  const glb = Buffer.concat([head, Buffer.from(json), binHead, bin]);
  writeFileSync(join(base, "model.glb"), glb);
  const info = JSON.parse(readFileSync(join(base, "rev.json"), "utf8"));
  info.outputs.glb = `sha256:${sha(glb)}`;
  writeFileSync(join(base, "rev.json"), JSON.stringify(info));
  return sha(glb);
}

/** A joint's bind-space head: solve IBM * [p, 1] = [0, 0, 0, 1] (Cramer's rule on the 3x3 part). */
export function bindHead(glb, name) {
  const end = 20 + glb.readUInt32LE(12);
  const doc = JSON.parse(glb.subarray(20, end));
  const skin = doc.skins[0];
  const acc = doc.accessors[skin.inverseBindMatrices];
  const view = doc.bufferViews[acc.bufferView];
  const k = skin.joints.findIndex((j) => doc.nodes[j].name === name);
  const at = end + 8 + (view.byteOffset ?? 0) + (acc.byteOffset ?? 0) + k * 64;
  const m = (r, c) => glb.readFloatLE(at + (c * 4 + r) * 4); // column-major
  const a = [0, 1, 2].map((r) => [0, 1, 2].map((c) => m(r, c)));
  const b = [0, 1, 2].map((r) => -m(r, 3));
  const det = (x) =>
    x[0][0] * (x[1][1] * x[2][2] - x[1][2] * x[2][1]) -
    x[0][1] * (x[1][0] * x[2][2] - x[1][2] * x[2][0]) +
    x[0][2] * (x[1][0] * x[2][1] - x[1][1] * x[2][0]);
  const d = det(a);
  return [0, 1, 2].map((i) => det(a.map((row, r) => row.map((v, c) => (c === i ? b[r] : v)))) / d);
}

async function twice(label, job, check, results) {
  const a = await job();
  const b = await job();
  const fault = check(a) ?? (sha(a) === sha(b) ? null : "output digest differs between runs");
  results.push({ label, fault, digest: sha(a).slice(0, 12) });
}

export async function main(argv = process.argv.slice(2)) {
  loadEnvOrExit(".");
  const pre = blenderPreflight();
  if (!pre.ok) return report(TOOL, unverifiable(`${pre.reason}. ${pre.hint}`, { unit: UNIT }));
  const dir = makeProjectTempDir("char-job-smoke-");
  const results = [];
  try {
    const characters = join(dir, "characters");
    cpSync(join(PACKAGE, "fixtures", "fox"), join(characters, "fox"), { recursive: true });
    const blenderRun = characterBlenderRunner({ bin: pre.bin, stageRoot: join(dir, "stage") });
    const jpeg = flatGreyJpeg();
    const params = tintParams();
    await twice("bake_tint", () => blenderRun("bake_tint", { jpeg, params }), checkBake, results);
    const { computeRig } = await import(
      pathToFileURL(join(PACKAGE, "server", "edit-rig.mjs")).href
    );
    const rev = "r0-legacy";
    const model = stripSkeletonRoot(join(characters, "fox", "revs", rev));
    // Tail1's one child is Tail2. Rooting the new bone at Tail2's head keeps the importer's guess of
    // Tail1's bone direction (toward its children) and so every existing pose bone unchanged.
    const glb = readFileSync(join(characters, "fox", "revs", rev, "model.glb"));
    const head = bindHead(glb, "Tail2");
    const tip = head.map((v, i) => v + (i === 1 ? 0.05 : 0));
    const edit = { op: "add", parent: "Tail1", name: "SmokeAnchor", points: [head, tip] };
    const ctx = { paths: { characters }, blenderRun };
    const rig = async () => (await computeRig(ctx, { id: "fox", rev, model, edit })).glb;
    await twice("edit_rig add bone", rig, () => null, results);
  } catch (e) {
    const cause = e?.cause ? ` (${String(e.cause).slice(0, 300)})` : "";
    results.push({ label: "run", fault: `${e?.message ?? e}${cause}` });
  } finally {
    if (!argv.includes("--keep")) rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
  }
  const faults = results.filter((r) => r.fault).map((r) => `${r.label}: ${r.fault}`);
  const detail = `${pre.version.text}; ${results.map((r) => `${r.label} ${r.digest ?? "-"}`).join(", ")}`;
  return report(
    TOOL,
    faults.length
      ? verdict({
          status: "fail",
          checked: results.length,
          of: 2,
          unit: UNIT,
          reason: faults.join("; "),
        })
      : verdict({ status: "pass", checked: 2, of: 2, unit: UNIT, detail }),
  );
}

const entry = process.argv[1];
if (entry && import.meta.url === pathToFileURL(entry).href) process.exitCode = await main();
