// camera-depth-lint — assert every 3D camera in the game declares its depth range, and that the
// range is narrow enough for the depth buffer to separate coplanar surfaces.
//
// THE DEFECT THIS EXISTS FOR. In the R&D run this came from, stacked pieces with exactly coplanar
// contact faces z-fought visibly. The camera's `near`/`far` had never been set, so the engine
// defaults applied — 0.05 and 4000 in Godot, a far/near ratio of 80,000 — and a depth buffer
// stretched over that range cannot separate two faces sharing a plane, especially under a
// telephoto fov where the whole subject sits in a thin slice of it.
//
// WHY A STATIC LINT AND NOT A PROBE. Flicker is a TEMPORAL, sub-pixel artifact. A scalar
// play-through never sees it; a screenshot taken at the wrong instant is clean, and one taken at
// the right instant is indistinguishable from a texture seam. So the runtime side of this harness
// (`run-fidelity.mjs`) does NOT catch it and does not claim to. What IS decidable is the
// precondition: a camera that never declared its depth range is running on a ratio no depth buffer
// can serve. That is a config read with no engine, no frame and no runtime — the cheapest check in
// the whole family, which is why it is a separate file rather than a mode of the probe runner.
//
// HONEST CEILING. Clearing this lint does not mean the game has no z-fighting; a sane depth range
// makes it far less likely and its absence makes it near-certain. It is a precondition, not a
// verdict on the rendered frame.
//
//   node camera-depth-lint.mjs [<projectRoot>] [--max-ratio <n>] [--json]

import "./lib/script-run.mjs";
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { resolveGameRoot } from "./game-dir.mjs";
import { report, unverifiable, verdict } from "./verdict.mjs";

// Godot 4 Camera3D defaults. A `.tscn` only serialises a property that differs from its default,
// so an ABSENT `near`/`far` means these values are live — the exact shape of the incident.
export const GODOT_DEFAULT_NEAR = 0.05;
export const GODOT_DEFAULT_FAR = 4000;
// The ceiling. `near` dominates depth precision, so the bound is on the RATIO rather than on
// either endpoint: 0.1/1000 and 1/10000 are both fine, 0.05/4000 is not. Generous on purpose — this
// is a lint for a range nobody chose, not a tuning opinion. Override per project with
// `fidelity.cameraDepthRatioMax` in .playdreams/config.json.
export const DEFAULT_MAX_RATIO = 10000;
export const UNIT = "camera(s) decided";

const SKIP_DIRS = new Set([
  ".git",
  ".godot",
  "node_modules",
  "Library",
  "Temp",
  "addons",
  ".import",
]);
// A property assignment through a reference (`$Camera3D.near = 0.1`, `cam.far = 100`) or a bare
// member set inside a Camera3D script. Only consulted to decide "set in code, undecidable here"
// versus "never set anywhere" — the two have different remedies and must not print the same.
const CODE_SET_RE = /(?:\.\s*(?:near|far)\s*=[^=]|^\s*(?:near|far)\s*=[^=])/m;

export function walkFiles(root, exts, out = [], depth = 0) {
  if (depth > 12) return out;
  let entries;
  try {
    entries = readdirSync(root, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const e of entries) {
    if (SKIP_DIRS.has(e.name)) continue;
    const p = path.join(root, e.name);
    if (e.isDirectory()) walkFiles(p, exts, out, depth + 1);
    else if (exts.some((x) => e.name.endsWith(x))) out.push(p);
  }
  return out;
}

// Pure: every Camera3D node in a Godot `.tscn`, with whatever depth range it declares.
// -> [{ node, near, far, nearExplicit, farExplicit }]
export function godotCameras(tscn) {
  const cameras = [];
  let current = null;
  for (const raw of String(tscn).split(/\r?\n/)) {
    const line = raw.trim();
    if (line.startsWith("[")) {
      if (current) cameras.push(current);
      current = null;
      const m = line.match(/^\[node\s+name="([^"]*)"[^\]]*\btype="Camera3D"/);
      if (m) current = { node: m[1], near: null, far: null };
      continue;
    }
    if (!current) continue;
    const p = line.match(/^(near|far)\s*=\s*([-\d.eE+]+)\s*$/);
    if (p) current[p[1]] = Number(p[2]);
  }
  if (current) cameras.push(current);
  return cameras.map((c) => ({
    node: c.node,
    nearExplicit: c.near != null,
    farExplicit: c.far != null,
    near: c.near ?? GODOT_DEFAULT_NEAR,
    far: c.far ?? GODOT_DEFAULT_FAR,
  }));
}

// Pure: every Camera component in a Unity `.unity`/`.prefab` YAML document. Unity ALWAYS serialises
// both clip planes, so a Unity camera is always decidable — there is no implicit-default case.
export function unityCameras(yaml) {
  const cameras = [];
  let inCamera = false;
  let current = null;
  for (const raw of String(yaml).split(/\r?\n/)) {
    if (/^---\s/.test(raw)) {
      if (current) cameras.push(current);
      current = null;
      inCamera = false;
      continue;
    }
    if (/^Camera:\s*$/.test(raw)) {
      inCamera = true;
      current = { node: "Camera", near: null, far: null };
      continue;
    }
    if (!inCamera || !current) continue;
    const n = raw.match(/^\s*near clip plane:\s*([-\d.eE+]+)/);
    if (n) current.near = Number(n[1]);
    const f = raw.match(/^\s*far clip plane:\s*([-\d.eE+]+)/);
    if (f) current.far = Number(f[1]);
  }
  if (current) cameras.push(current);
  return cameras
    .filter((c) => c.near != null && c.far != null)
    .map((c) => ({ ...c, nearExplicit: true, farExplicit: true }));
}

// Pure: decide one camera. -> { status: "ok"|"violation"|"undecidable", ratio, reason? }
export function judgeCamera(cam, { maxRatio = DEFAULT_MAX_RATIO, codeAssignsRange = false } = {}) {
  const implicit = !cam.nearExplicit || !cam.farExplicit;
  if (implicit && codeAssignsRange) {
    return {
      status: "undecidable",
      ratio: null,
      reason:
        "the scene leaves the depth range at the engine default, and project code assigns `near`/`far` somewhere — a static read cannot say what the ratio ends up being",
    };
  }
  if (!(cam.near > 0)) {
    return {
      status: "violation",
      ratio: null,
      reason: `near is ${cam.near}, which cannot be a depth range`,
    };
  }
  const ratio = cam.far / cam.near;
  if (implicit) {
    return {
      status: "violation",
      ratio,
      reason: `the depth range is never set (near=${cam.near}, far=${cam.far} are engine defaults), giving a far/near ratio of ${Math.round(ratio)} — a depth buffer stretched that far cannot separate coplanar surfaces`,
    };
  }
  if (ratio > maxRatio) {
    return {
      status: "violation",
      ratio,
      reason: `far/near is ${Math.round(ratio)} (near=${cam.near}, far=${cam.far}), over the ${maxRatio} ceiling — raise near or lower far`,
    };
  }
  return { status: "ok", ratio };
}

// Pure: decide a whole discovered set. `cameras` is [{ file, ...camera }].
export function lintCameras(cameras, opts = {}) {
  const rows = cameras.map((c) => ({ ...c, ...judgeCamera(c, opts) }));
  const violations = rows.filter((r) => r.status === "violation");
  const undecidable = rows.filter((r) => r.status === "undecidable");
  const decided = rows.length - undecidable.length;
  return { rows, decided, of: rows.length, violations, undecidable };
}

// Pure: the verdict. Zero cameras is UNVERIFIABLE, not a pass — a 2D game genuinely has no 3D
// camera, and so does a 3D project this walk failed to read; the two are not distinguishable from
// here and neither is evidence that the depth ranges are sane.
export function cameraVerdict(res) {
  if (res.of === 0) {
    return unverifiable(
      "no 3D camera was found in any scene under the game directory — there is nothing here whose depth range could be judged",
      { of: 0, unit: UNIT },
    );
  }
  if (res.violations.length) {
    return verdict({
      status: "fail",
      checked: res.decided,
      of: res.of,
      unit: UNIT,
      reason: `${res.violations.length} camera(s) have an unusable depth range: ${res.violations
        .map((v) => `${v.file}:${v.node} — ${v.reason}`)
        .join(" | ")}`,
    });
  }
  if (res.decided === 0) {
    return unverifiable(
      `all ${res.of} camera(s) set their depth range in code, so a static read decided none of them`,
      { of: res.of, unit: UNIT },
    );
  }
  if (res.undecidable.length) {
    return unverifiable(
      `${res.undecidable.length} of ${res.of} camera(s) set their depth range in code and could not be decided statically`,
      { checked: res.decided, of: res.of, unit: UNIT },
    );
  }
  return verdict({ status: "pass", checked: res.decided, of: res.of, unit: UNIT });
}

// Impure: discover every camera under a game root, plus whether project code assigns a depth range.
export function discover(gameRoot) {
  const cameras = [];
  for (const file of walkFiles(gameRoot, [".tscn"])) {
    for (const c of godotCameras(readFileSync(file, "utf8"))) {
      cameras.push({ ...c, file: path.relative(gameRoot, file).replaceAll("\\", "/") });
    }
  }
  for (const file of walkFiles(gameRoot, [".unity", ".prefab"])) {
    for (const c of unityCameras(readFileSync(file, "utf8"))) {
      cameras.push({ ...c, file: path.relative(gameRoot, file).replaceAll("\\", "/") });
    }
  }
  let codeAssignsRange = false;
  for (const file of walkFiles(gameRoot, [".gd", ".cs"])) {
    const src = readFileSync(file, "utf8");
    if (/Camera3D|\bCamera\b/.test(src) && CODE_SET_RE.test(src)) {
      codeAssignsRange = true;
      break;
    }
  }
  return { cameras, codeAssignsRange };
}

function readMaxRatio(projectRoot) {
  try {
    const cfg = JSON.parse(
      readFileSync(path.join(projectRoot, ".playdreams", "config.json"), "utf8"),
    );
    const n = cfg?.fidelity?.cameraDepthRatioMax;
    return Number.isFinite(n) && n > 0 ? n : DEFAULT_MAX_RATIO;
  } catch {
    return DEFAULT_MAX_RATIO;
  }
}

function main() {
  const argv = process.argv.slice(2);
  const json = argv.includes("--json");
  const ratioAt = argv.indexOf("--max-ratio");
  // `ratioAt` is -1 when --max-ratio is absent, and `-1 + 1` is index 0 — which would silently
  // swallow the project directory and lint the CURRENT directory instead. Guard the arithmetic.
  const ratioValueAt = ratioAt >= 0 ? ratioAt + 1 : -1;
  const positional = argv.filter((a, i) => !a.startsWith("--") && i !== ratioValueAt);
  const projectRoot = path.resolve(positional[0] ?? process.cwd());
  let gameRoot = projectRoot;
  try {
    gameRoot = resolveGameRoot(projectRoot);
  } catch {
    /* an unresolvable gameDir simply means the project root IS the game root */
  }
  try {
    if (!statSync(gameRoot).isDirectory()) gameRoot = projectRoot;
  } catch {
    gameRoot = projectRoot;
  }
  const maxRatio = ratioAt >= 0 ? Number(argv[ratioAt + 1]) : readMaxRatio(projectRoot);
  const { cameras, codeAssignsRange } = discover(gameRoot);
  const res = lintCameras(cameras, { maxRatio, codeAssignsRange });
  const v = cameraVerdict(res);
  if (json)
    console.log(JSON.stringify({ verdict: v, maxRatio, gameRoot, rows: res.rows }, null, 2));
  process.exit(report("camera-depth-lint", v));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main();
}
