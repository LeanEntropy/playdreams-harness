// The named shot registry for the Godot capture runner — the Godot twin of web-shots.mjs.
//
// A free-text capture label names a FILE, not a FRAMING. A shot declares the framing ONCE, in
// <gameDir>/shots.json, so a visual-polish pass can re-capture the exact same frame before and
// after a change: scene, camera, simulated time (fixed frame delta), RNG seed, resolution and an
// optional state-setup hook. run-capture-shot.mjs applies it through godot/shot_driver.gd.
//
// Same file name, location and strictness as the web registry (unknown keys are errors, the runner
// FAILS CLOSED on a malformed file); the shared keys (id, camera.pos/look/fov, viewport, simTimeMs,
// input, apply, doc) mean the same thing. Godot adds `scene`, `fps`, `seed`, `camera.node` (use the
// scene's own camera) and `camera.zoom` (2D); `apply` is a res:// GDScript path, not a JS hook name.
//
//   { "version": 1, "shots": [
//     { "id": "hero", "scene": "res://scenes/main.tscn", "camera": { "node": "View/Camera" },
//       "viewport": { "width": 1280, "height": 720 }, "simTimeMs": 2000, "fps": 60, "seed": 1,
//       "input": "frozen", "apply": "res://tests/visual/hero_setup.gd", "doc": "…" } ] }
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { SHOT_DEFAULT_SIM_MS, SHOT_DEFAULT_VIEWPORT } from "./web-shots.mjs";

export { SHOT_DEFAULT_SIM_MS, SHOT_DEFAULT_VIEWPORT };
export const SHOT_DEFAULT_FPS = 60;
export const SHOT_DEFAULT_SEED = 0;
const SHOT_ID_RE = /^[a-z0-9][a-z0-9-]*$/i;
const SCENE_RE = /^res:\/\/.+\.(tscn|scn)$/;
const APPLY_RE = /^res:\/\/.+\.gd$/;
const SHOT_KEYS = ["id", "scene", "camera", "viewport", "simTimeMs", "fps", "seed"];
const SHOT_KEYS_ALL = [...SHOT_KEYS, "input", "apply", "doc"];
const CAMERA_KEYS = ["node", "pos", "look", "fov", "zoom"];

const isVec = (v, n) =>
  Array.isArray(v) && v.length === n && v.every((x) => typeof x === "number" && Number.isFinite(x));
const isPosInt = (v) => Number.isInteger(v) && v > 0;
const isObj = (v) => typeof v === "object" && v !== null && !Array.isArray(v);

function validateCamera(cam, id, errors) {
  if (!isObj(cam)) return errors.push(`shot "${id}": camera must be an object`);
  const err = (m) => errors.push(`shot "${id}": ${m}`);
  for (const k of Object.keys(cam)) if (!CAMERA_KEYS.includes(k)) err(`unknown camera key "${k}"`);
  const has = (k) => k in cam;
  if (has("node")) {
    if (typeof cam.node !== "string" || cam.node === "" || cam.node.startsWith("/"))
      err("camera.node must be a NodePath relative to the scene root");
    for (const k of ["pos", "look", "fov", "zoom"])
      if (has(k)) err(`camera.node and camera.${k} are exclusive (the node keeps its own ${k})`);
    return;
  }
  if (!has("pos")) return err("camera needs `node` or `pos`");
  const is3d = isVec(cam.pos, 3);
  if (!is3d && !isVec(cam.pos, 2)) return err("camera.pos must be 2 (Camera2D) or 3 numbers");
  if (is3d && has("zoom")) err("camera.zoom is 2D only (a 3D pos uses fov)");
  if (!is3d && (has("look") || has("fov"))) err("camera.look/fov are 3D only (a 2D pos uses zoom)");
  if (has("look") && !isVec(cam.look, 3)) err("camera.look must be 3 numbers");
  if (has("fov") && !(Number.isFinite(cam.fov) && cam.fov > 0 && cam.fov < 180))
    err("camera.fov must be a number in (0, 180)");
  if (has("zoom") && !(Number.isFinite(cam.zoom) && cam.zoom > 0))
    err("camera.zoom must be a positive number");
}

function validateShot(shot, seen, errors) {
  if (!isObj(shot)) return errors.push("each shot must be an object");
  const id = shot.id;
  if (typeof id !== "string" || !SHOT_ID_RE.test(id))
    return errors.push(`shot id ${JSON.stringify(id)} must match ${SHOT_ID_RE}`);
  const err = (m) => errors.push(`shot "${id}": ${m}`);
  if (seen.has(id)) errors.push(`duplicate shot id "${id}"`);
  seen.add(id);
  for (const k of Object.keys(shot)) if (!SHOT_KEYS_ALL.includes(k)) err(`unknown key "${k}"`);
  if (typeof shot.scene !== "string" || !SCENE_RE.test(shot.scene))
    err("scene is required: a res:// .tscn/.scn path");
  if ("camera" in shot) validateCamera(shot.camera, id, errors);
  if ("viewport" in shot) {
    const v = shot.viewport;
    if (!isObj(v) || !isPosInt(v.width) || !isPosInt(v.height) || Object.keys(v).length !== 2)
      err("viewport must be exactly {width,height} positive integers");
  }
  if ("simTimeMs" in shot && !(Number.isInteger(shot.simTimeMs) && shot.simTimeMs >= 0))
    err("simTimeMs must be a non-negative integer");
  if ("fps" in shot && !(isPosInt(shot.fps) && shot.fps <= 240))
    err("fps must be an integer in [1, 240] (the fixed frame rate)");
  if ("seed" in shot && !(Number.isSafeInteger(shot.seed) && shot.seed >= 0))
    err("seed must be a non-negative integer");
  if ("input" in shot && shot.input !== "frozen")
    err('input must be "frozen" (the only comparison-grade mode)');
  if ("apply" in shot && !(typeof shot.apply === "string" && APPLY_RE.test(shot.apply)))
    err("apply must be a res:// .gd path (a script with apply(root, shot))");
  if ("doc" in shot && typeof shot.doc !== "string") err("doc must be a string");
}

// Pure. { ok, errors, shots } — `shots` is [] whenever ok is false.
export function validateShotRegistry(raw) {
  const errors = [];
  if (!isObj(raw))
    return {
      ok: false,
      errors: ["shots.json must be an object { version, shots: [...] }"],
      shots: [],
    };
  for (const k of Object.keys(raw))
    if (k !== "version" && k !== "shots") errors.push(`unknown top-level key "${k}"`);
  if ("version" in raw && raw.version !== 1)
    errors.push(`unsupported shots.json version ${raw.version}`);
  if (!Array.isArray(raw.shots)) errors.push("shots.json must carry a `shots` array");
  else {
    const seen = new Set();
    for (const shot of raw.shots) validateShot(shot, seen, errors);
  }
  return { ok: errors.length === 0, errors, shots: errors.length === 0 ? raw.shots : [] };
}

export const shotsPath = (gameDir) => path.join(path.resolve(gameDir), "shots.json");

export function loadGodotShots(gameDir) {
  const p = shotsPath(gameDir);
  if (!existsSync(p)) return { ok: false, path: p, shots: [], errors: [`no shots.json at ${p}`] };
  let raw;
  try {
    raw = JSON.parse(readFileSync(p, "utf8"));
  } catch (e) {
    return {
      ok: false,
      path: p,
      shots: [],
      errors: [`shots.json is not valid JSON: ${e.message}`],
    };
  }
  return { ...validateShotRegistry(raw), path: p };
}

// Pure: the shot with every default made explicit — what the driver runs and what is hashed.
// `frames` is derived, never declared: simTimeMs at the fixed fps, rounded to a whole frame.
export function resolveShot(shot) {
  const fps = shot.fps ?? SHOT_DEFAULT_FPS;
  const simTimeMs = shot.simTimeMs ?? SHOT_DEFAULT_SIM_MS;
  const v = shot.viewport ?? SHOT_DEFAULT_VIEWPORT;
  return {
    id: shot.id,
    scene: shot.scene,
    camera: shot.camera ?? null,
    viewport: { width: v.width, height: v.height },
    simTimeMs,
    fps,
    frames: Math.round((simTimeMs * fps) / 1000),
    seed: shot.seed ?? SHOT_DEFAULT_SEED,
    input: shot.input ?? "frozen",
    apply: shot.apply ?? null,
  };
}

const stable = (v) =>
  Array.isArray(v)
    ? `[${v.map(stable).join(",")}]`
    : isObj(v)
      ? `{${Object.keys(v)
          .sort()
          .map((k) => `${JSON.stringify(k)}:${stable(v[k])}`)
          .join(",")}}`
      : JSON.stringify(v);

// Pure: sha256 of the resolved definition (key order and `doc` never change the hash).
export const shotHash = (resolved) => createHash("sha256").update(stable(resolved)).digest("hex");

// Pure: the reproduction record written beside the PNG. NO timestamp, so two runs of the same
// shot on an unchanged project produce a byte-identical sidecar exactly when the PNGs match.
export function godotShotSidecar(resolved, { info = {}, project = {}, png = {} } = {}) {
  return {
    shot: resolved.id,
    shotHash: shotHash(resolved),
    def: resolved,
    godot: info.godot ?? null,
    renderer: info.renderer ?? null,
    adapter: info.adapter ?? null,
    size: { window: info.window ?? null, canvas: info.canvas ?? null },
    processFrames: info.process_frames ?? null,
    physicsFrames: info.physics_frames ?? null,
    physicsTicksPerSecond: info.physics_tps ?? null,
    project: { commit: project.commit ?? null, dirty: project.dirty ?? null },
    png: { sha256: png.sha256 ?? null, width: png.width ?? null, height: png.height ?? null },
  };
}

// Pure: compare two decoded RGBA images. `channelTolerance` = the largest per-channel delta that
// still counts as equal; `maxDiffRatio` = the share of pixels allowed beyond it. Defaults: exact.
export function compareRgba(a, b, { channelTolerance = 0, maxDiffRatio = 0 } = {}) {
  if (a.width !== b.width || a.height !== b.height)
    return { same: false, reason: `size ${a.width}x${a.height} != ${b.width}x${b.height}` };
  let diff = 0;
  let maxDelta = 0;
  for (let i = 0; i < a.data.length; i += 4) {
    let px = 0;
    for (let c = 0; c < 4; c++) px = Math.max(px, Math.abs(a.data[i + c] - b.data[i + c]));
    if (px > maxDelta) maxDelta = px;
    if (px > channelTolerance) diff++;
  }
  const ratio = diff / (a.width * a.height);
  return { same: ratio <= maxDiffRatio, diffPixels: diff, diffRatio: ratio, maxDelta };
}
