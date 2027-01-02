#!/usr/bin/env node
// footage-clips — turn a GENRE into a list of clips to film, and turn a list of
// supplied clips into the named gaps that remain.
//
// The intake used to be passive: it took whatever footage existed and reported
// afterwards what it could not determine. This says up front what to film, and
// afterwards what is still unknown AND what would resolve it.
//
// Input is the pd-game-design-knowledge MCP's own genre document, saved verbatim to a
// file (`get_genre_details` returns markdown; the agent writes it, this parses it).
// Nothing here is per-game: a match-3, a runner or a merge game goes through the same
// lookup with no new authoring. If the MCP returns nothing, the plan degrades to the
// genre-independent clips and SAYS SO — it never substitutes a hand-written table.
import "./lib/script-run.mjs";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { pathToFileURL } from "node:url";
import {
  CAMERA_REGIMES,
  CLIP_IDS,
  CLIP_KINDS,
  clipById,
  clipsForDimension,
  dimensionClips,
  FILMING_CONDITIONS,
  is3d,
  RECORDED_DIMENSIONS,
  remedyFor,
} from "./footage-clip-catalogue.mjs";

export const SCHEMA_VERSION = 1;
export class ClipPlanError extends Error {}

// The MCP genre document's own bullet labels -> stable keys the catalogue triggers on.
// An unrecognised label is KEPT under a slugged key rather than dropped, so a new
// genre field shows up in the plan instead of vanishing.
const FIELD_ALIASES = {
  description: "description",
  coregameplayrules: "coreGameplayRules",
  coreloop: "coreLoop",
  winloseconditions: "winLose",
  additionalrules: "additionalRules",
  commonplayerinput: "input",
  screensandpopupsandcommonflow: "screens",
  powerupsboostersandotherspecialelements: "powerups",
  metagame: "metagame",
  themestropes: "themes",
  platformsmonetization: "platformsMonetization",
  additionalfeatures: "additionalFeatures",
  leveldesignbalance: "levelDesign",
  classicmodernexamples: "examples",
  aiimageprompt: "imagePrompt",
};

const slug = (label) => label.toLowerCase().replace(/[^a-z0-9]/g, "");

// Parse `- **Label** - value` bullets, folding continuation lines into the value.
export function parseGenreDoc(markdown = "") {
  const fields = {};
  let current = null;
  for (const raw of String(markdown).split(/\r?\n/)) {
    const m = raw.match(/^\s*[-*]\s*\*\*(.+?)\*\*\s*[-:]\s*(.*)$/);
    if (m) {
      const key = FIELD_ALIASES[slug(m[1])] ?? slug(m[1]);
      current = key;
      fields[key] = m[2].trim();
      continue;
    }
    if (current && raw.trim() && !/^\s*#/.test(raw)) fields[current] += ` ${raw.trim()}`;
  }
  for (const k of Object.keys(fields)) fields[k] = fields[k].trim();
  return fields;
}

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const matches = (text, keywords) =>
  keywords.some((k) => new RegExp(`\\b${escapeRe(k)}\\b`, "i").test(text));

// Deterministic: does this genre call for this clip?
export function clipApplies(clip, fields = {}) {
  const t = clip.trigger ?? {};
  if (t.always) return true;
  const names = t.anyField ?? (t.field ? [t.field] : []);
  const texts = names.map((n) => (fields[n] ?? "").trim()).filter(Boolean);
  if (!texts.length) return false;
  if (!t.keywords) return true;
  return texts.some((text) => matches(text, t.keywords));
}

// The plan. `supplied` = clips the user filmed, in the plan even if the genre skipped them (A23);
// the rest are offers whose dimensions list as gaps with remedies. Unknown id THROWS (typo != supplied).
export function deriveClipPlan({
  genreId = null,
  genreName = null,
  genreDoc = null,
  fields = null,
  supplied = [],
  footageObtainable = undefined,
  dimension = undefined,
  cameraRegime = undefined,
  now = () => new Date().toISOString(),
} = {}) {
  for (const id of supplied)
    if (!CLIP_IDS.includes(id))
      throw new ClipPlanError(`unknown clip id "${id}" (known: ${CLIP_IDS.join(", ")})`);
  if (dimension !== undefined && !RECORDED_DIMENSIONS.includes(dimension))
    throw new ClipPlanError(
      `unknown dimension "${dimension}" (known: ${RECORDED_DIMENSIONS.join(", ")})`,
    );
  if (cameraRegime !== undefined && !CAMERA_REGIMES.includes(cameraRegime))
    throw new ClipPlanError(
      `unknown camera regime "${cameraRegime}" (known: ${CAMERA_REGIMES.join(", ")})`,
    );
  // The context a clip plan carries. Each key lands ONLY when it was stated, so an
  // unstated dimension leaves 2D output exactly as it was before this layer existed.
  //   footageObtainable=false — every clip remedy degrades to `no-further-footage-possible`
  //                            rather than printing a shot list nobody can take.
  //   dimension              — adds the 3D shot set on top of the genre-derived one (G7).
  //   cameraRegime=static    — suppresses the shots that need the camera to move.
  const ctx = {};
  if (footageObtainable !== undefined) ctx.footageObtainable = footageObtainable;
  if (dimension !== undefined) ctx.dimension = dimension;
  if (cameraRegime !== undefined) ctx.cameraRegime = cameraRegime;
  const f = fields ?? (genreDoc ? parseGenreDoc(genreDoc) : {});
  const fieldCount = Object.keys(f).length;
  const dim = dimensionClips({ dimension, cameraRegime });
  const picked = CLIP_KINDS.filter((c) => clipApplies(c, f) || supplied.includes(c.id));
  const clips = [...picked, ...dim.clips].map((c) => ({
    id: c.id,
    title: c.title,
    required: c.required === true,
    film: c.film,
    detail:
      c.detail && f[c.detail.field] ? { label: c.detail.prefix, text: f[c.detail.field] } : null,
    unlocks: [...c.unlocks],
    claims: [...c.claims],
    supplied: supplied.includes(c.id),
  }));
  // A shot this project cannot take is NOT an offer with a low priority — it is a
  // permanent observability limit, listed apart from the shot list so nobody films
  // against it, and its dimensions still surface as gaps (with an observability remedy).
  const unobtainableShots = dim.unobtainable.map((c) => ({
    id: c.id,
    title: c.title,
    limitKind: "observability",
    reason: c.unobtainable,
    unlocks: [...c.unlocks],
  }));
  const suppliedDims = new Set(clips.filter((c) => c.supplied).flatMap((c) => c.unlocks));
  const gaps = [];
  for (const c of [...clips, ...unobtainableShots])
    for (const dimId of c.unlocks)
      if (!suppliedDims.has(dimId) && !gaps.some((g) => g.dimension === dimId))
        gaps.push({ dimension: dimId, ...remedyFor(dimId, ctx) });
  return {
    schemaVersion: SCHEMA_VERSION,
    generatedAt: now(),
    context: ctx,
    genreId,
    genreName,
    genreFieldsRead: fieldCount,
    genreLookup: fieldCount
      ? "resolved"
      : "absent — no genre document was supplied, so only the genre-independent clips are listed",
    filmingConditions: FILMING_CONDITIONS,
    clips,
    unobtainableShots,
    supplied: [...supplied],
    resolvedDimensions: [...suppliedDims].sort(),
    gaps,
  };
}

// Which dimensions a set of clips could unlock (forward direction — it says a clip
// COULD carry the evidence, never that anybody measured it; the matrix still demands
// real evidence per dimension).
export function coverageFromClips(clipIds = []) {
  const resolvable = new Set();
  for (const id of clipIds) {
    const c = clipById(id);
    if (!c) throw new ClipPlanError(`unknown clip id "${id}"`);
    for (const d of c.unlocks) resolvable.add(d);
  }
  return [...resolvable].sort();
}

const wrap = (text, indent = "     ", width = 92) => {
  const out = [];
  let line = "";
  for (const word of String(text).split(/\s+/)) {
    if (line && (line + " " + word).length > width) {
      out.push(indent + line);
      line = word;
    } else line = line ? `${line} ${word}` : word;
  }
  if (line) out.push(indent + line);
  return out.join("\n");
};

// The capture brief, verbatim, for the user.
export function captureGuidance(plan) {
  const head = plan.genreName
    ? `${plan.genreName}${plan.genreId ? ` (${plan.genreId})` : ""}`
    : (plan.genreId ?? "unknown genre");
  const L = [`Footage to supply — ${head}`, ""];
  if (plan.genreFieldsRead === 0)
    L.push(
      wrap(
        `[!] ${plan.genreLookup}. The clips below are the genre-independent ones only; a genre lookup would add more.`,
        "",
      ),
      "",
    );
  if (is3d(plan.context?.dimension))
    L.push(
      wrap(
        `3D SHOTS INCLUDED — dimension ${plan.context.dimension}, camera regime ${plan.context.cameraRegime ?? "unknown"}. The genre-derived list below is flat-board shaped; the shots after it are the ones a 3D title needs and no genre asks for.`,
        "",
      ),
      "",
    );
  L.push("Before you film");
  for (const c of plan.filmingConditions) L.push(wrap(`- ${c}`, "  "));
  const req = plan.clips.filter((c) => c.required);
  const opt = plan.clips.filter((c) => !c.required);
  const render = (list, offset) =>
    list.forEach((c, i) => {
      L.push("", `  ${offset + i}. ${c.title}  [${c.id}]${c.supplied ? "  — SUPPLIED" : ""}`);
      L.push(wrap(c.film));
      if (c.detail) L.push(wrap(`From the genre entry — ${c.detail.label}: ${c.detail.text}`));
      L.push(wrap(`Unlocks: ${c.unlocks.join(", ")} · claims: ${c.claims.join("/")}`));
    });
  L.push("", "REQUIRED — there is no intake without this one");
  render(req, 1);
  L.push(
    "",
    "OPTIONAL — each one removes a guess",
    wrap(
      "Supply whatever you have. A clip you do not film is not a refusal and is never filled in with a plausible default: it becomes a named unknown in the capability matrix, carrying the line that would resolve it.",
      "  ",
    ),
  );
  render(opt, req.length + 1);
  if (plan.unobtainableShots?.length) {
    L.push("", "NOT FILMABLE ON THIS PROJECT — an observability limit, not a shot to request");
    for (const s of plan.unobtainableShots)
      L.push(wrap(`- ${s.title} [${s.id}] — ${s.reason}`, "  "));
  }
  if (plan.supplied.length) {
    L.push("", `SUPPLIED: ${plan.supplied.join(", ")}`, "STILL UNRESOLVED — and what resolves it");
    if (!plan.gaps.length) L.push("  (nothing — every clip in this plan was supplied)");
    for (const g of plan.gaps) L.push(wrap(`- ${g.dimension} — ${g.text}`, "  "));
  }
  return L.join("\n");
}

// ── CLI ──────────────────────────────────────────────────────────────────────

export const CLIP_FLAGS = new Set([
  "genre-doc",
  "genre-id",
  "genre-name",
  "supplied",
  "dimension",
  "camera-regime",
  "out",
  "json",
  "no-further-footage",
]);
const CLIP_BOOLEANS = new Set(["json", "no-further-footage"]);

const USAGE = `usage:
  node footage-clips.mjs [--genre-doc <genre-doc.md>] [--genre-id <id>] [--genre-name <name>]
                         [--dimension 2d|2.5d|3d] [--camera-regime static|dynamic|unknown]
                         [--supplied core-loop,loss] [--out <clip-plan.json>] [--json]
                         [--no-further-footage]
  node footage-clips.mjs --help

Turns a GENRE into the list of clips to film, and a list of supplied clips into the
named gaps that remain. --dimension adds the shots a 3D title needs that no genre
asks for (camera behaviour, aiming affordance, destruction aftermath, scale, replay,
orbit, materials); it defaults to 2d, which behaves exactly as before. Under
--camera-regime static the shots that need the camera to move are reported as
OBSERVABILITY limits instead of being offered as shots nobody can take.
Unrecognised flags exit nonzero rather than being silently ignored — a swallowed
--help used to print a degraded unknown-genre brief that looked like a real one.`;

const entry = process.argv[1];
if (entry && import.meta.url === pathToFileURL(entry).href) {
  const argv = process.argv.slice(2);
  const flag = (n) => {
    const i = argv.indexOf(`--${n}`);
    return i >= 0 ? argv[i + 1] : undefined;
  };
  const die = (msg, code = 2) => {
    console.error(`[X] ${msg}\n\n${USAGE}`);
    process.exit(code);
  };
  if (argv[0] === "--help" || argv[0] === "-h") {
    console.log(USAGE);
    process.exit(0);
  }
  const { unknownFlags } = await import("./footage-camera.mjs");
  const stray = unknownFlags(argv, CLIP_FLAGS, CLIP_BOOLEANS);
  if (stray.length) die(`unrecognised flag(s): ${stray.join(" ")}`);
  try {
    const docPath = flag("genre-doc");
    const plan = deriveClipPlan({
      genreId: flag("genre-id") ?? null,
      genreName: flag("genre-name") ?? null,
      genreDoc: docPath ? readFileSync(docPath, "utf8") : null,
      supplied: (flag("supplied") ?? "")
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean),
      footageObtainable: argv.includes("--no-further-footage") ? false : undefined,
      dimension: flag("dimension"),
      cameraRegime: flag("camera-regime"),
    });
    const out = flag("out");
    if (out) {
      mkdirSync(dirname(out), { recursive: true });
      writeFileSync(out, JSON.stringify(plan, null, 2) + "\n");
    }
    console.log(argv.includes("--json") ? JSON.stringify(plan, null, 2) : captureGuidance(plan));
    process.exit(0);
  } catch (e) {
    console.error(`[X] ${e.message}`);
    process.exit(1);
  }
}

export { clipsForDimension, remedyFor };
