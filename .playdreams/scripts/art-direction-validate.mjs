#!/usr/bin/env node
// art-direction-validate — validate Jen's art-direction.json against art-direction-schema.json,
// plus the art-direction-specific rules the generic draft-07-subset checker cannot express:
// the version/default policy, a hex-colour sweep over the whole palette subtree, a non-empty
// palette, and the assetSource enum on any assetMapping category that declares a `source`.
// Reuses the draft-07-subset validateNode exported by vfx-validate.mjs — the same deps-free
// posture as economy-validate / growth-validate, which already import it from there.
//
// CANONICAL PATH: .playdreams/var/jen/art-direction.json (paths.mjs ART_DIRECTION). The
// docs/art-direction.json spelling that appears in some prose has ZERO code consumers.
//
// GATE-A SEAM (deliberately NOT wired): gateAArtDirectionPrecheck / assertGateAArtDirection
// below are the entry points the Gate-A presentation path would call. Nothing in the harness
// calls them today — turning the gate on is a one-line change, on purpose.
import "./lib/script-run.mjs";
import nodeFs from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { badApprovedList, checkThemeFonts } from "./art-direction-fonts.mjs";
import { isEntrypoint } from "./entrypoint.mjs";
import { ART_DIRECTION } from "./paths.mjs";
import { EXIT } from "./verdict.mjs";
import { validateNode } from "./vfx-validate.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
// Ships under .playdreams/ui-schemas/ — the sibling family to the vfx/economy/growth/ui schemas.
export const ART_DIRECTION_SCHEMA = join(HERE, "..", "ui-schemas", "art-direction-schema.json");

// The schema version THIS build authors and fully understands.
export const SCHEMA_VERSION = 1;

// MIGRATION / DEFAULT POLICY.
//  * `schemaVersion` is the preferred field; `version` is the legacy alias one real project family
//    uses. Either is accepted. Both present and unequal is a hard error — the document cannot
//    say two things about its own shape.
//  * ABSENT version = version 1. That is the default, applied silently (every pre-schema file
//    in the fleet predates the field; failing them would be a validator inventing history).
//  * A version ABOVE SCHEMA_VERSION validates but WARNS — the shape may carry keys this build
//    does not know. It is not an error: the root is additionalProperties:true by design, and a
//    real file already declares 2 meaning "second revision", not "schema v2".
//  * MIGRATIONS maps fromVersion -> pure transform, applied in ascending order before schema
//    validation. Empty today: v1 and the observed v2 files are shape-compatible (verified
//    against every art-direction.json in the fleet). A future BREAKING bump adds an entry here
//    rather than a sentence asking an agent to remember the old shape.
export const MIGRATIONS = {};

// Resolve the declared version. -> { version, field, defaulted, error }
export function resolveVersion(doc) {
  const sv = doc?.schemaVersion;
  const v = doc?.version;
  if (sv != null && v != null && sv !== v)
    return {
      version: sv,
      field: "schemaVersion",
      defaulted: false,
      error: `version conflict: schemaVersion is ${sv} but version is ${v} — a document cannot declare two shapes.`,
    };
  if (sv != null) return { version: sv, field: "schemaVersion", defaulted: false };
  if (v != null) return { version: v, field: "version", defaulted: false };
  return { version: 1, field: null, defaulted: true };
}

// Apply the default + any registered migrations. Never mutates the input.
export function applyVersionDefaults(doc) {
  const { version, defaulted, error } = resolveVersion(doc);
  const out = { ...doc };
  let at = version;
  const applied = [];
  while (MIGRATIONS[at]) {
    Object.assign(out, MIGRATIONS[at](out));
    applied.push(at);
    at += 1;
  }
  if (defaulted) out.schemaVersion = 1;
  out.schemaVersion = at;
  return { doc: out, version: at, from: version, defaulted, applied, error };
}

const HEX_RE = /^#([0-9A-Fa-f]{3,4}|[0-9A-Fa-f]{6}|[0-9A-Fa-f]{8})$/;

// Any string ANYWHERE under `palette` that starts with '#' must be a real hex. This is the one
// pixel-adjacent rule worth having: it is decidable, it catches the exact typo class the schema
// cannot (#GGG, #12345, a stray trailing space) and it holds across all three real palette
// shapes — flat name->hex, grouped name->{hex, role}, and palettes carrying scalars and prose.
export function badHexColors(palette, path = "palette", out = []) {
  if (typeof palette === "string") {
    if (palette.startsWith("#") && !HEX_RE.test(palette))
      out.push(
        `${path}: "${palette}" is not a valid hex colour (#RGB, #RGBA, #RRGGBB, #RRGGBBAA).`,
      );
    return out;
  }
  if (Array.isArray(palette)) {
    for (const [i, v] of palette.entries()) badHexColors(v, `${path}[${i}]`, out);
    return out;
  }
  if (palette && typeof palette === "object")
    for (const [k, v] of Object.entries(palette)) badHexColors(v, `${path}.${k}`, out);
  return out;
}

const ASSET_SOURCES = ["asset-bank", "web", "genai"];

// `assetMapping` is polymorphic across real files (array of {asset, method}, or object of
// category -> anything), so it is shape-unconstrained in the schema. The ONE decidable rule:
// a category object that declares a `source` must declare a sanctioned one.
export function badAssetSources(assetMapping, out = []) {
  const entries = Array.isArray(assetMapping)
    ? assetMapping.map((v, i) => [`[${i}]`, v])
    : Object.entries(assetMapping ?? {});
  for (const [key, val] of entries) {
    if (!val || typeof val !== "object" || Array.isArray(val)) continue;
    if (typeof val.source === "string" && !ASSET_SOURCES.includes(val.source))
      out.push(`assetMapping.${key}.source: "${val.source}" not in [${ASSET_SOURCES.join(", ")}].`);
  }
  return out;
}

// Public: validate a parsed art direction against a parsed schema.
// -> { ok, errors[], warnings[], version, versionDefaulted }
export function validateArtDirection(doc, schema) {
  if (doc == null)
    return {
      ok: false,
      errors: ["no art direction (null/absent)"],
      warnings: [],
      version: null,
      versionDefaulted: false,
    };
  const errors = [];
  const warnings = [];
  const norm = applyVersionDefaults(doc);
  if (norm.error) errors.push(norm.error);
  if (norm.applied.length)
    warnings.push(`migrated from v${norm.from} (applied ${norm.applied.join(", ")}).`);
  if (norm.from > SCHEMA_VERSION)
    warnings.push(
      `declares version ${norm.from}, above the ${SCHEMA_VERSION} this build authors — unknown keys are accepted (root is additionalProperties:true) but not understood.`,
    );
  validateNode(norm.doc, schema, schema, "", errors);
  if (norm.doc.palette && typeof norm.doc.palette === "object") {
    if (!Object.keys(norm.doc.palette).length) errors.push("palette: must not be empty.");
    errors.push(...badHexColors(norm.doc.palette));
  }
  if (norm.doc.assetMapping) errors.push(...badAssetSources(norm.doc.assetMapping));
  errors.push(...badApprovedList(norm.doc));
  return {
    ok: errors.length === 0,
    errors,
    warnings,
    version: norm.from,
    versionDefaulted: norm.defaulted,
  };
}

// I/O helper: load the art direction + schema from disk and validate. Injectable fs for tests.
// ABSENT-FILE POLICY: an absent file is reported (absent:true, ok:false) and the CLI exits 0 —
// "no art direction to validate" is not a validation failure. Callers that need it to exist say
// so explicitly (--require, or the Gate-A seam, which treats absent as blocking).
export function validateArtDirectionFile({
  adPath,
  schemaPath = ART_DIRECTION_SCHEMA,
  fsLike = nodeFs,
} = {}) {
  const base = { warnings: [], version: null, versionDefaulted: false, adPath };
  let schema;
  try {
    schema = JSON.parse(fsLike.readFileSync(schemaPath, "utf8"));
  } catch (e) {
    return {
      ...base,
      ok: false,
      errors: [`cannot read schema ${schemaPath}: ${e.message}`],
      absent: false,
    };
  }
  if (!adPath || !fsLike.existsSync(adPath))
    return {
      ...base,
      ok: false,
      errors: [`art direction not found at ${adPath ?? "(unset)"}`],
      absent: true,
    };
  let doc;
  try {
    doc = JSON.parse(fsLike.readFileSync(adPath, "utf8"));
  } catch (e) {
    return {
      ...base,
      ok: false,
      errors: [`art direction is not valid JSON: ${e.message}`],
      absent: false,
    };
  }
  return { ...validateArtDirection(doc, schema), adPath, absent: false };
}

// ── Gate-A seam — NOT WIRED ────────────────────────────────────────────────────────────────
// The Gate-A presentation path (and the stamp precondition) would call this. It differs from
// the plain validator in exactly one way: an ABSENT file is BLOCKING, because Gate A cannot be
// presented against an artifact that does not exist. Nothing calls it today.
export function gateAArtDirectionPrecheck({
  root = ".",
  schemaPath = ART_DIRECTION_SCHEMA,
  fsLike = nodeFs,
} = {}) {
  const res = validateArtDirectionFile({ adPath: join(root, ART_DIRECTION), schemaPath, fsLike });
  return { ...res, gate: "A_artDirection", blocked: !res.ok };
}

// Throwing form — the one-liner a caller uses. Message names every offending key.
export function assertGateAArtDirection(opts = {}) {
  const res = gateAArtDirectionPrecheck(opts);
  if (res.blocked)
    throw new Error(
      [
        `Gate A cannot be presented: ${res.adPath} ${res.absent ? "does not exist" : "is structurally invalid"}.`,
        ...res.errors.map((e) => `  - ${e}`),
      ].join("\n"),
    );
  return res;
}

// CLI: node art-direction-validate.mjs [--art-direction <path>] [--schema <path>] [--root <dir>]
//                                      [--require] [--theme <path>]...
// Defaults to <root>/.playdreams/var/jen/art-direction.json. JSON verdict to stdout; exit 0 ok /
// 1 fail. Absent -> exit 0 unless --require. Each --theme (ui-spec/tokens JSON, .tres, .uss/.css)
// adds the I293 font check: a font outside typography.approved fails (1); no approved list, or an
// unreadable theme, is unverifiable (2) — never a pass.
export function main(argv, log = console.log) {
  const flag = (n) => {
    const i = argv.indexOf(`--${n}`);
    return i >= 0 ? argv[i + 1] : undefined;
  };
  const themes = argv.flatMap((a, i) => (a === "--theme" && argv[i + 1] ? [argv[i + 1]] : []));
  const require_ = argv.includes("--require");
  const adPath = flag("art-direction") ?? join(flag("root") ?? ".", ART_DIRECTION);
  const res = validateArtDirectionFile({
    adPath,
    schemaPath: flag("schema") ?? ART_DIRECTION_SCHEMA,
  });
  let code = res.ok || (res.absent && !require_) ? EXIT.pass : EXIT.fail;
  // A font check against an art direction that is not there has nothing to check against.
  if (themes.length && res.absent) code = EXIT.absent;
  if (themes.length && !res.absent) {
    const ad = JSON.parse(nodeFs.readFileSync(adPath, "utf8"));
    const read = (p) => {
      try {
        return { path: p, text: nodeFs.readFileSync(p, "utf8") };
      } catch {
        return { path: `${p} (unreadable)`, text: "" };
      }
    };
    res.fonts = checkThemeFonts(ad, themes.map(read));
    if (res.fonts.status === "fail") code = EXIT.fail;
    else if (res.fonts.status === "unverifiable" && code === EXIT.pass) code = EXIT.unverifiable;
  }
  log(JSON.stringify(res, null, 2));
  return code;
}

if (isEntrypoint(import.meta.url)) process.exitCode = main(process.argv.slice(2));
