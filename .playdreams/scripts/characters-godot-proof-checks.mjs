// characters-godot-proof-checks — the pure half of characters-godot-proof.mjs: parse the one
// `PROOF <json>` line the Godot script prints and map what Godot read back to the ten checks, each
// { id, status, detail }. Nothing here runs Godot; characters-godot-proof.test.mjs covers it.
import { scanForErrors } from "./run-smoke.mjs";

export const CHECK_IDS = [
  "import",
  "digest",
  "skeleton",
  "body-clips",
  "face-clip",
  "head-offset",
  "eye-atlas",
  "socket",
  "loadout",
  "springs",
];

// Measured on the first real run (Godot 4.8.stable.official.6b1d9928d, fox Tail1-Tail8 spring,
// 1 m jolt of the root along X, 60 ticks/s): peak tail-tip deviation 2.5665 m (third frame), 4.5e-6 m
// 3 s later. With the simulator inactive both read 0. Move = 10% of the measured peak, settle ~200x
// the measured residual.
export const SPRING = { move: 0.25, settle: 0.001 };
export const TOL = { weight: 0.01, deg: 0.5, metres: 1e-4 };
export const HEAD = { times: [1, 0.5, 0.5, 0], deg: [30, 15, 15, 0] };
export const EYES = { times: [0.2, 0.6, 1.0, 1.08], bits: [1, 2, 3, 0] };
export const DIGEST_ERROR = "Character digest mismatch";

/** The PROOF payload, or null when the line is missing or not JSON. */
export function parseProof(output) {
  const line = String(output)
    .split(/\r?\n/)
    .find((l) => l.startsWith("PROOF "));
  if (!line) return null;
  try {
    return JSON.parse(line.slice(6));
  } catch {
    return null;
  }
}

const canon = (v) =>
  Array.isArray(v)
    ? v.map(canon)
    : v && typeof v === "object"
      ? Object.fromEntries(
          Object.keys(v)
            .sort()
            .map((k) => [k, canon(v[k])]),
        )
      : v;
const same = (a, b) => JSON.stringify(canon(a)) === JSON.stringify(canon(b));

// Manifest field → importer meta (README "What the importer sets").
const V2 = {
  sockets: "playdreams_sockets",
  loadouts: "playdreams_loadouts",
  springs: "playdreams_springs",
  faceClips: "playdreams_face_clips",
  defaultLoadout: "playdreams_default_loadout",
};

function importCheck(proof, manifest) {
  const bad = [];
  for (const [id, entry] of Object.entries(manifest.characters)) {
    const m = proof.metas?.[id] ?? {};
    const want = {
      playdreams_character: id,
      playdreams_revision: entry.rev,
      playdreams_outfit: entry.outfitRev,
      playdreams_sha256: entry.files.default.sha256,
      playdreams_clips: entry.clips,
    };
    for (const [field, meta] of Object.entries(V2))
      if (entry[field] !== undefined) want[meta] = entry[field];
    for (const key of new Set([...Object.keys(want), ...Object.keys(m)]))
      if (!same(m[key], want[key])) bad.push(`${id}.${key}`);
  }
  const n = Object.keys(manifest.characters).length;
  return bad.length
    ? ["fail", `metas differ from the manifest: ${bad.join(", ")}`]
    : ["pass", `${n} character(s): every meta equals its manifest field`];
}

const within = (got, want, tol) => typeof got === "number" && Math.abs(got - want) <= tol;

/**
 * Map a run to the checks. `expect` = { manifest, main, bones, morph: [{t, weight}], open? }.
 * `tamper` = the output of the one-byte-flipped import. `errors` = engine error lines of the run.
 */
export function judge({ proof, expect, tamper, errors = [] }) {
  const out = [];
  const add = (id, [status, detail]) => out.push({ id, status, detail });
  if (!proof) {
    for (const id of CHECK_IDS) add(id, ["fail", "the proof script never printed a PROOF line"]);
    return out;
  }
  add("import", importCheck(proof, expect.manifest));
  add(
    "digest",
    String(tamper).includes(DIGEST_ERROR)
      ? ["pass", `a one-byte-flipped GLB is refused: "${DIGEST_ERROR}"`]
      : ["fail", `the flipped GLB imported without "${DIGEST_ERROR}"`],
  );
  add(
    "skeleton",
    proof.bones === expect.bones
      ? ["pass", `${proof.bones} bones, as inspected`]
      : ["fail", `Godot has ${proof.bones} bones, the inspected GLB ${expect.bones}`],
  );
  const clips = proof.clips ?? [];
  const names = new Set(clips.map((c) => c.name));
  const missing = expect.manifest.characters[expect.main].clips.filter((c) => !names.has(c));
  const short = clips.filter((c) => c.loops < 2 || !(c.moved > 0));
  add(
    "body-clips",
    missing.length || short.length || errors.length || !clips.length
      ? [
          "fail",
          [
            missing.length && `missing ${missing.join(", ")}`,
            short.length && `under two loops or still: ${short.map((c) => c.name).join(", ")}`,
            errors.length && `engine error: ${errors[0]}`,
            !clips.length && "no clips played",
          ]
            .filter(Boolean)
            .join("; "),
        ]
      : ["pass", `${clips.length} clip(s), two loops each at 60 ticks/s, no engine error`],
  );
  const face = proof.face ?? [];
  const faceOk =
    face.length === expect.morph.length &&
    expect.morph.every((k, i) => within(face[i]?.weight, k.weight, TOL.weight));
  add(
    "face-clip",
    faceOk
      ? [
          "pass",
          `jawOpen within ${TOL.weight} of the key at ${expect.morph.map((k) => k.t).join("/")} s`,
        ]
      : [
          "fail",
          `jawOpen ${JSON.stringify(face.map((f) => f.weight))} vs keys ${JSON.stringify(expect.morph.map((k) => k.weight))}`,
        ],
  );
  const head = proof.head ?? [];
  const headOk =
    proof.head_bound === true &&
    head.length === HEAD.deg.length &&
    HEAD.deg.every((d, i) => within(head[i]?.deg, d, TOL.deg));
  add(
    "head-offset",
    headOk
      ? [
          "pass",
          `local nod ${head.map((h) => h.deg.toFixed(2)).join("/")}° at ${HEAD.times.join("/")} s`,
        ]
      : [
          "fail",
          proof.head_bound !== true
            ? "head_offset.gd did not bind (no playdreams_head_offset meta?)"
            : `local nod ${JSON.stringify(head.map((h) => h.deg))}°, want ${HEAD.deg.join("/")}`,
        ],
  );
  add("eye-atlas", eyeCheck(proof));
  add("socket", socketCheck(proof.socket));
  add("loadout", loadoutCheck(proof.loadout, expect.loadouts));
  add("springs", springCheck(proof.springs));
  return out;
}

function eyeCheck(proof) {
  const eyes = proof.eyes ?? [];
  if (proof.eyes_bound !== true) return ["fail", "eye_atlas.gd did not bind the head"];
  const bits = eyes.map((e) => e.bits);
  if (!same(bits, EYES.bits))
    return ["fail", `bits ${bits.join("/")}, want ${EYES.bits.join("/")}`];
  // Left lid paints pixel 0, right lid pixel 1: a closed lid differs from the open texture.
  const open = proof.open ?? [];
  const wrong = eyes.filter((e) =>
    [1, 2].some((side, px) => ((e.bits & side) !== 0) !== !same(e.pixels?.[px], open[px])),
  );
  return wrong.length
    ? ["fail", `the albedo does not follow the lids at ${wrong.map((e) => e.t).join(", ")} s`]
    : ["pass", `left/right/both/open at ${EYES.times.join("/")} s, read back from the albedo`];
}

function socketCheck(s) {
  if (!s?.found) return ["fail", "no socket offset node"];
  return within(s.pos_error, 0, TOL.metres) && within(s.basis_error, 0, TOL.metres)
    ? [
        "pass",
        `socket = bone global × offset (pos ${s.pos_error.toExponential(1)} m, basis ${s.basis_error.toExponential(1)})`,
      ]
    : ["fail", `socket off by ${s.pos_error} m / basis ${s.basis_error}`];
}

function loadoutCheck(l, names) {
  const want = [names.free, names.carry, names.free];
  const ok =
    l?.setup === true &&
    l.carry === true &&
    l.free === true &&
    l.placed_carry === 1 &&
    l.placed_free === 0 &&
    same(l.changed, want) &&
    l.current === names.free;
  return ok
    ? ["pass", `lantern on (1 item) then off (0); loadout_changed ${l.changed.join(" → ")}`]
    : ["fail", `loadout run ${JSON.stringify(l ?? null)}`];
}

function springCheck(s) {
  const d = s?.deviations ?? [];
  if (!s?.built || !d.length)
    return ["fail", "PlayDreamsCharacterSprings.build returned no simulator"];
  const peak = Math.max(...d);
  const settled = d[d.length - 1];
  return peak > SPRING.move && settled < SPRING.settle
    ? [
        "pass",
        `tail tip peak ${peak.toFixed(4)} m > ${SPRING.move}, ${settled.toFixed(4)} m < ${SPRING.settle} after 3 s`,
      ]
    : [
        "fail",
        `tail tip peak ${peak.toFixed(4)} m (want > ${SPRING.move}), after 3 s ${settled.toFixed(4)} m (want < ${SPRING.settle})`,
      ];
}

export const runErrors = (output) => scanForErrors(output);
