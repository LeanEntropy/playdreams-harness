import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import {
  ART_DIRECTION_SCHEMA,
  applyVersionDefaults,
  assertGateAArtDirection,
  badAssetSources,
  badHexColors,
  gateAArtDirectionPrecheck,
  main,
  resolveVersion,
  SCHEMA_VERSION,
  validateArtDirection,
  validateArtDirectionFile,
} from "./art-direction-validate.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";

// Read the real schema FRESH per call — no test shares a mutable schema object.
const schema = () => JSON.parse(readFileSync(ART_DIRECTION_SCHEMA, "utf8"));

// The derived required core is `palette` ALONE (the only key present in every real
// art-direction.json in the fleet). Everything else is optional and shape-only.
const minimal = () => ({ palette: { primary: "#59C778" } });

// An in-memory fs stand-in: { path -> contents }, always seeded with the REAL schema at its real
// path (every entry point reads it) and slash-normalised so a Windows join() still resolves.
function fakeFs(files) {
  const norm = (p) => String(p).replaceAll("\\", "/");
  const table = { [norm(ART_DIRECTION_SCHEMA)]: readFileSync(ART_DIRECTION_SCHEMA, "utf8") };
  for (const [k, v] of Object.entries(files)) table[norm(k)] = v;
  return {
    existsSync: (p) => Object.hasOwn(table, norm(p)),
    readFileSync: (p) => {
      if (!Object.hasOwn(table, norm(p))) throw new Error(`ENOENT: ${p}`);
      return table[norm(p)];
    },
  };
}

test("the required core is palette alone — a bare palette validates", () => {
  const r = validateArtDirection(minimal(), schema());
  assert.deepEqual(r.errors, []);
  assert.equal(r.ok, true);
});

test("a missing palette is the one structural hard failure", () => {
  const r = validateArtDirection({ project: "x", artStyle: "pixel" }, schema());
  assert.equal(r.ok, false);
  assert.match(r.errors.join("\n"), /missing required "palette"/);
});

test("an empty palette fails — an art direction with no colours is not one", () => {
  const r = validateArtDirection({ palette: {} }, schema());
  assert.equal(r.ok, false);
  assert.match(r.errors.join("\n"), /palette: must not be empty/);
});

test("the root stays additionalProperties:true — an unrecognised key is a project's business", () => {
  const r = validateArtDirection({ ...minimal(), someProjectSpecificBlock: { a: 1 } }, schema());
  assert.equal(r.ok, true);
});

test("all three real palette shapes validate: flat, grouped, and mixed with scalars/prose", () => {
  const flat = { palette: { background: "#0A0E1A", accent: "#F9DC5C" } };
  const grouped = {
    palette: { ownership: { playerBlue: { hex: "#3FA0EE", role: "owned", tintShader: true } } },
  };
  const mixed = {
    palette: { feltTop: "#1c3b24", feltWatermarkAlpha: 0.08, discipline: "reserved" },
  };
  for (const doc of [flat, grouped, mixed])
    assert.deepEqual(validateArtDirection(doc, schema()).errors, []);
});

test("a bad hex anywhere under palette fails, at any nesting depth", () => {
  assert.deepEqual(badHexColors({ a: "#59C778" }), []);
  assert.deepEqual(badHexColors({ a: "#abcd" }), []); // #RGBA is legal
  assert.deepEqual(badHexColors({ a: "#12345678" }), []); // #RRGGBBAA is legal
  assert.equal(badHexColors({ a: "#GGGGGG" }).length, 1);
  assert.equal(badHexColors({ a: "#12345" }).length, 1);
  assert.match(badHexColors({ g: { c: { hex: "#12345" } } })[0], /palette\.g\.c\.hex/);
  assert.match(badHexColors({ list: ["#00ff00", "#nope"] })[0], /palette\.list\[1\]/);
  // A non-'#' string under palette is prose or a role note, never a colour — never flagged.
  assert.deepEqual(badHexColors({ discipline: "ownership colours are reserved" }), []);
});

test("an off-enum sources.assetSource is a hard error (the plan's named proof case)", () => {
  const r = validateArtDirection(
    { ...minimal(), sources: { assetSource: "midjourney" } },
    schema(),
  );
  assert.equal(r.ok, false);
  assert.match(r.errors.join("\n"), /sources\.assetSource: "midjourney" not in enum/);
  for (const s of ["asset-bank", "web", "genai"])
    assert.equal(
      validateArtDirection({ ...minimal(), sources: { assetSource: s } }, schema()).ok,
      true,
    );
});

test("assetMapping accepts BOTH real forms (array and object) and enum-checks a declared source", () => {
  const arr = { ...minimal(), assetMapping: [{ asset: "tiles", method: "shader" }] };
  const obj = { ...minimal(), assetMapping: { tiles: { source: "asset-bank", pack: "p" } } };
  assert.equal(validateArtDirection(arr, schema()).ok, true);
  assert.equal(validateArtDirection(obj, schema()).ok, true);
  assert.equal(validateArtDirection({ ...minimal(), assetMapping: "tiles" }, schema()).ok, false);
  assert.equal(badAssetSources({ tiles: { source: "nope" } }).length, 1);
  // A category with no `source` (the example-game/tactics-game shape) is never flagged.
  assert.deepEqual(badAssetSources({ tiles: { method: "shader" }, other: ["a"] }), []);
});

test("optional sections are shape-checked when present, ignored when absent", () => {
  assert.equal(validateArtDirection({ ...minimal(), mood: ["cheerful"] }, schema()).ok, true);
  assert.equal(validateArtDirection({ ...minimal(), mood: "cheerful" }, schema()).ok, false);
  assert.equal(
    validateArtDirection({ ...minimal(), resolution: { tileSize: [32, 32] } }, schema()).ok,
    true,
  );
  assert.equal(
    validateArtDirection({ ...minimal(), resolution: { pixelsPerUnit: 0 } }, schema()).ok,
    false,
  );
  // A 3D direction carries no resolution block at all and must not be forced to.
  assert.equal(validateArtDirection(minimal(), schema()).ok, true);
});

test("version policy: schemaVersion preferred, version is the legacy alias, absent defaults to 1", () => {
  assert.deepEqual(resolveVersion({ schemaVersion: 1 }), {
    version: 1,
    field: "schemaVersion",
    defaulted: false,
  });
  assert.deepEqual(resolveVersion({ version: 2 }), {
    version: 2,
    field: "version",
    defaulted: false,
  });
  assert.deepEqual(resolveVersion({}), { version: 1, field: null, defaulted: true });
  assert.match(resolveVersion({ schemaVersion: 1, version: 2 }).error, /version conflict/);
  assert.equal(
    validateArtDirection({ ...minimal(), schemaVersion: 1, version: 2 }, schema()).ok,
    false,
  );
});

test("applyVersionDefaults stamps the default and never mutates the input", () => {
  const doc = minimal();
  const r = applyVersionDefaults(doc);
  assert.equal(r.version, 1);
  assert.equal(r.defaulted, true);
  assert.equal(r.doc.schemaVersion, 1);
  assert.equal(doc.schemaVersion, undefined);
  assert.deepEqual(r.applied, []); // no migrations registered at v1
});

test("a version above this build's warns but still validates (unity-game declares 2)", () => {
  const r = validateArtDirection({ ...minimal(), version: SCHEMA_VERSION + 1 }, schema());
  assert.equal(r.ok, true);
  assert.match(r.warnings.join("\n"), /above the 1 this build authors/);
});

test("ABSENT-FILE POLICY: absent is reported, not a validation failure", () => {
  const r = validateArtDirectionFile({
    adPath: "/nope/art-direction.json",
    schemaPath: ART_DIRECTION_SCHEMA,
    fsLike: fakeFs({}),
  });
  assert.equal(r.absent, true);
  assert.equal(r.ok, false);
  assert.match(r.errors[0], /art direction not found/);
});

test("malformed JSON fails closed and says so", () => {
  const r = validateArtDirectionFile({
    adPath: "/p/ad.json",
    schemaPath: ART_DIRECTION_SCHEMA,
    fsLike: fakeFs({ "/p/ad.json": "{nope" }),
  });
  assert.equal(r.absent, false);
  assert.equal(r.ok, false);
  assert.match(r.errors[0], /not valid JSON/);
});

test("an unreadable schema fails closed rather than passing everything", () => {
  const r = validateArtDirectionFile({
    adPath: "/p/ad.json",
    schemaPath: "/p/missing.json",
    fsLike: fakeFs({ "/p/ad.json": "{}" }),
  });
  assert.equal(r.ok, false);
  assert.match(r.errors[0], /cannot read schema/);
});

// ── the Gate-A seam (exported, deliberately unwired) ──
test("the Gate-A seam treats an ABSENT file as blocking — unlike the plain validator", () => {
  const r = gateAArtDirectionPrecheck({ root: "/proj", fsLike: fakeFs({}) });
  assert.equal(r.gate, "A_artDirection");
  assert.equal(r.absent, true);
  assert.equal(r.blocked, true);
});

test("the Gate-A seam passes on a valid file and its throwing form names the offending key", () => {
  const good = fakeFs({
    "/proj/.playdreams/var/jen/art-direction.json": JSON.stringify(minimal()),
  });
  assert.equal(gateAArtDirectionPrecheck({ root: "/proj", fsLike: good }).blocked, false);
  assert.equal(assertGateAArtDirection({ root: "/proj", fsLike: good }).blocked, false);

  const bad = fakeFs({
    "/proj/.playdreams/var/jen/art-direction.json": JSON.stringify({
      palette: { primary: "#59C778" },
      sources: { assetSource: "midjourney" },
    }),
  });
  assert.throws(
    () => assertGateAArtDirection({ root: "/proj", fsLike: bad }),
    /sources\.assetSource/,
  );
});

test("nothing in the harness calls the Gate-A seam yet (it is a seam, not a gate)", async () => {
  const { readdirSync } = await import("node:fs");
  const { dirname, join } = await import("node:path");
  const { fileURLToPath } = await import("node:url");
  const here = dirname(fileURLToPath(import.meta.url));
  const roots = [here, join(here, "..", "hooks")];
  const callers = [];
  for (const dir of roots)
    for (const f of readdirSync(dir)) {
      if (!f.endsWith(".mjs") || f === "art-direction-validate.mjs" || f.endsWith(".test.mjs"))
        continue;
      const src = readFileSync(join(dir, f), "utf8");
      if (/gateAArtDirectionPrecheck|assertGateAArtDirection/.test(src)) callers.push(f);
    }
  assert.deepEqual(
    callers,
    [],
    `the Gate-A auto-invoke is intentionally unwired and awaiting owner sign-off; wired by: ${callers.join(", ")}`,
  );
});

// I293 — the CLI's --theme check: an unapproved display serif fails, approved fonts pass, and an
// art direction with no approved list is unverifiable (2), never a pass. Parser detail lives in
// art-direction-fonts.test.mjs.
test("I293: --theme fails (1) on an unapproved display serif, passes approved, 2 with no list", () => {
  const dir = makeTempDir("ad-fonts-");
  const ad = join(dir, "art-direction.json");
  const theme = (font) =>
    JSON.stringify({
      screen: "t",
      viewport: { width: 1, height: 1 },
      typography: { title: { font, size: 40 } },
      elements: [],
    });
  writeFileSync(
    ad,
    JSON.stringify({ ...minimal(), typography: { approved: ["Baloo2", "Nunito"] } }),
  );
  writeFileSync(join(dir, "bad.json"), theme("res://fonts/PlayfairDisplay-Black.ttf"));
  writeFileSync(join(dir, "good.json"), theme("res://fonts/Nunito-Bold.ttf"));
  const lines = [];
  const log = (s) => lines.push(s);
  assert.equal(main(["--art-direction", ad, "--theme", join(dir, "bad.json")], log), 1);
  assert.match(lines.join("\n"), /PlayfairDisplay-Black/);
  assert.equal(main(["--art-direction", ad, "--theme", join(dir, "good.json")], log), 0);
  writeFileSync(ad, JSON.stringify(minimal()));
  assert.equal(main(["--art-direction", ad, "--theme", join(dir, "good.json")], log), 2);
});

test("I293: a declared but empty typography.approved is a validation error", () => {
  const r = validateArtDirection({ ...minimal(), typography: { approved: [] } }, schema());
  assert.equal(r.ok, false);
  assert.ok(
    r.errors.some((e) => /typography\.approved/.test(e)),
    r.errors.join("\n"),
  );
  const ok = { ...minimal(), typography: { approved: ["Baloo2"] } };
  assert.equal(validateArtDirection(ok, schema()).ok, true);
});
