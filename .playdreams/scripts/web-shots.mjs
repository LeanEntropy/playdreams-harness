// The named shot registry (1.5) for the web capture runner.
//
// A free-text --label names a FILE, not a FRAMING: two `--label hero` runs can pose
// a different camera, viewport, DPR and sim time, so they are not comparable and are
// never a baseline — which is why art-direction review has been judging a different
// framing run to run. A shot declares the framing ONCE, in the prototype's shots.json,
// and run-web-capture.mjs applies it.
//
// The registry is validated STRICTLY (unknown keys are errors) and the runner FAILS
// CLOSED on a malformed one: a silently-ignored misspelled key is exactly how two
// "identical" shots end up different. Validation lives here as code rather than as a
// schema the runner might not run.
//
//   { "version": 1, "shots": [
//     { "id": "hero", "camera": { "pos": [0,12,13], "look": [0,0,0], "fov": 55 },
//       "viewport": { "width": 1280, "height": 720 }, "dpr": 1,
//       "simTimeMs": 1000, "input": "frozen", "apply": "…", "doc": "…" } ] }
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

export const SHOT_DEFAULT_VIEWPORT = { width: 1280, height: 720 };
export const SHOT_DEFAULT_SIM_MS = 1000;
const SHOT_ID_RE = /^[a-z0-9][a-z0-9-]*$/i;
const SHOT_KEYS = ["id", "camera", "viewport", "dpr", "simTimeMs", "input", "apply", "doc"];
const CAMERA_KEYS = ["pos", "look", "fov"];

const isVec3 = (v) =>
  Array.isArray(v) && v.length === 3 && v.every((n) => typeof n === "number" && Number.isFinite(n));
const isPosInt = (v) => Number.isInteger(v) && v > 0;

function validateCamera(cam, id, errors) {
  if (typeof cam !== "object" || cam === null || Array.isArray(cam)) {
    errors.push(`shot "${id}": camera must be an object`);
    return;
  }
  for (const k of Object.keys(cam))
    if (!CAMERA_KEYS.includes(k)) errors.push(`shot "${id}": unknown camera key "${k}"`);
  if (Object.keys(cam).length === 0) errors.push(`shot "${id}": camera declares nothing`);
  if ("pos" in cam && !isVec3(cam.pos)) errors.push(`shot "${id}": camera.pos must be 3 numbers`);
  if ("look" in cam && !isVec3(cam.look))
    errors.push(`shot "${id}": camera.look must be 3 numbers`);
  if ("fov" in cam && !(Number.isFinite(cam.fov) && cam.fov > 0 && cam.fov < 180))
    errors.push(`shot "${id}": camera.fov must be a number in (0, 180)`);
}

function validateShot(shot, seen, errors) {
  if (typeof shot !== "object" || shot === null || Array.isArray(shot)) {
    errors.push("each shot must be an object");
    return;
  }
  const id = shot.id;
  if (typeof id !== "string" || !SHOT_ID_RE.test(id)) {
    errors.push(`shot id ${JSON.stringify(id)} must match ${SHOT_ID_RE}`);
    return;
  }
  if (seen.has(id)) errors.push(`duplicate shot id "${id}"`);
  seen.add(id);
  for (const k of Object.keys(shot))
    if (!SHOT_KEYS.includes(k)) errors.push(`shot "${id}": unknown key "${k}"`);
  if ("camera" in shot) validateCamera(shot.camera, id, errors);
  if ("viewport" in shot) {
    const v = shot.viewport;
    if (!v || typeof v !== "object" || !isPosInt(v.width) || !isPosInt(v.height))
      errors.push(`shot "${id}": viewport must be {width,height} positive integers`);
  }
  if ("dpr" in shot && !(Number.isFinite(shot.dpr) && shot.dpr > 0 && shot.dpr <= 4))
    errors.push(`shot "${id}": dpr must be a number in (0, 4]`);
  if ("simTimeMs" in shot && !(Number.isInteger(shot.simTimeMs) && shot.simTimeMs >= 0))
    errors.push(`shot "${id}": simTimeMs must be a non-negative integer`);
  if ("input" in shot && shot.input !== "frozen")
    errors.push(`shot "${id}": input must be "frozen" (the only comparison-grade mode)`);
  for (const k of ["apply", "doc"])
    if (k in shot && typeof shot[k] !== "string")
      errors.push(`shot "${id}": ${k} must be a string`);
}

// Pure. { ok, errors, shots } — `shots` is [] whenever ok is false.
export function validateShotRegistry(raw) {
  const errors = [];
  if (typeof raw !== "object" || raw === null || Array.isArray(raw))
    return {
      ok: false,
      errors: ["shots.json must be an object { version, shots: [...] }"],
      shots: [],
    };
  if ("version" in raw && raw.version !== 1)
    errors.push(`unsupported shots.json version ${raw.version}`);
  if (!Array.isArray(raw.shots)) errors.push("shots.json must carry a `shots` array");
  else {
    const seen = new Set();
    for (const shot of raw.shots) validateShot(shot, seen, errors);
  }
  return { ok: errors.length === 0, errors, shots: errors.length === 0 ? raw.shots : [] };
}

export function loadShots(dir) {
  const p = path.join(path.resolve(dir), "shots.json");
  if (!existsSync(p))
    return {
      ok: false,
      path: p,
      shots: [],
      errors: [`no shots.json at ${p} — --shot needs a registry (--label is the ad-hoc path)`],
    };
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

// Pure: the comparison-grade framing record written next to the PNG. Deliberately
// carries NO timestamp, so two runs of the same shot produce a BYTE-IDENTICAL sidecar.
export function shotSidecar(shot, viewport, applied) {
  return {
    shot: shot.id,
    camera: shot.camera ?? null,
    viewport: { width: viewport.width, height: viewport.height },
    dpr: viewport.deviceScaleFactor ?? 1,
    simTimeMs: shot.simTimeMs ?? SHOT_DEFAULT_SIM_MS,
    input: shot.input ?? "frozen",
    apply: shot.apply ?? null,
    appliedByTemplate: applied,
  };
}

// Pure: a shot OWNS its viewport and DPR. Inheriting the runner's default is exactly
// the drift the registry exists to remove.
export function viewportForShot(shot) {
  const v = shot.viewport ?? SHOT_DEFAULT_VIEWPORT;
  return { width: v.width, height: v.height, deviceScaleFactor: shot.dpr ?? 1 };
}
