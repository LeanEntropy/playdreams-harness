#!/usr/bin/env node
// materiality — THE MATERIALITY RULE, made decidable. A GAME MAY NOT EXIST ONLY AT RUNTIME.
//
//   node .playdreams/scripts/materiality.mjs [--root <dir>] [--docs <dir>] [--json <out>]
//
// THE RULE (director, 2026-08-15, docs/director-decisions.md): screens are scenes, popups are
// scenes, gameplay objects are object files, textures are images, levels are editable
// parameters rather than code, UI elements and icons are images/scenes/prefabs, a HUD is a
// scene or prefab. Procedural generation stays legal AT AUTHOR TIME — generate, then bake to
// disk and commit. What is forbidden is a build whose objects exist only while it runs.
//
// WHY A CHECK AND NOT A PARAGRAPH. It was violated completely here and every gate passed: 2
// stub `.tscn`, zero `.tres`, zero textures, every mesh/material/piece/screen constructed in
// GDScript at launch, editor scene tree empty until play (G38). Four earlier times in this
// project a documented rule with no check behind it was silently violated. Doctrine does not
// hold this one either.
//
// EXPECTATIONS ARE DERIVED, NEVER LISTED HERE. The screen inventory comes from the screens
// flowchart the route already produces; the gameplay-object families come from the GDD's own
// piece tables; the level count comes from the reference level table. A hardcoded list would
// be a second source of truth that drifts from the design the moment the design moves — and
// worse, it would make the check pass for a game it had never read.
//
// FAIL CLOSED, AND THIS IS THE WHOLE POINT. Unknown engine, no engine project under
// config.gameDir, a design document that cannot be found or whose table cannot be parsed, an
// enumeration that came out empty — every one of those is a VIOLATION, never an exemption.
// `tree-convention-gate.mjs` did `if (!isEngineProject) return {block:false}` and was therefore
// inert for this entire project's life (G36); `run-perf.mjs` reads budgets `{}` and asserts
// nothing. The single property this file must have is that "NOTHING WAS CHECKED" CANNOT LOOK
// LIKE "EVERYTHING PASSED".
//
// WHAT A MATCH PROVES, AND WHAT IT DOES NOT. A concept is satisfied when an artifact of the
// right KIND exists whose path carries the thing's NAME. That is a presence check, exactly as
// in reference-work.mjs — it cannot tell a real scene from a one-node stub. It catches the
// failure that actually happened: a screen the design names with no scene file anywhere.
//
// ONE VISUAL-ASSET ROOT, AND IT IS `art/` (director, 2026-08-15). `assets/`, `sprites/`,
// `textures/`, `images/` may not exist as siblings — if wanted at all they are subdirectories
// (`art/textures/`). `art` and not `assets` because Unity's project root is mandatorily
// `Assets/`, so an `assets/` convention yields `Assets/assets/`; `art/` composes cleanly on
// Godot (`<gameDir>/art`), Unity (`Assets/art`) and Web (`<gameDir>/art`) alike, and it is
// already the harness's vocabulary (the art director, `art-direction.json`).
import "./lib/script-run.mjs";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { pathToFileURL } from "node:url";
import { gameDirRel, projectEngine, readConfig, readScopeState } from "./game-dir.mjs";
// The per-engine artifact table and the one-visual-asset-root rule live in materiality-engines.mjs
// so the engine adapter and the reference route can read them without importing this CLI. Re-exported
// here so materiality.mjs's existing importers are unchanged.
import {
  ASSET_ROOT,
  assetRootVerdict,
  canonicalAssetRoot,
  ENGINE_ARTIFACTS,
  RIVAL_ASSET_ROOTS,
} from "./materiality-engines.mjs";
import { matchScenes, norm } from "./name-match.mjs";

export { ASSET_ROOT, assetRootVerdict, canonicalAssetRoot, ENGINE_ARTIFACTS, RIVAL_ASSET_ROOTS };

export const SCHEMA_VERSION = 1;

export const MATERIALITY_CONCEPTS = [
  "engineProject",
  "assetRoot",
  "screen",
  "popup",
  "hud",
  "gameplayObject",
  "texture",
  "level",
];

// Any path segment that marks the visual-asset subtree — where materials and textures live.
const ASSET_SEGMENT = new RegExp(
  `(^|/)(${[ASSET_ROOT, ...RIVAL_ASSET_ROOTS, "materials", "material"].join("|")})/`,
  "i",
);

// Never counted as game content. `screenshots/` is the sharp one: this project holds
// `Game/screenshots/tex-jar.png` — a CAPTURE of a runtime-painted texture, not an asset. Counting
// it would let the check certify the exact defect it exists to catch. `tests/` is excluded for the
// same reason: G38's tree held 7 test probe scenes and 2 real ones.
const SKIP_DIR =
  /^(\.git|\.godot|\.import|\.cache|node_modules|Library|Temp|Logs|obj|bin|dist|build|out|screenshots|tests?|__pycache__|\.playdreams|\.claude)$/i;

const readText = (p) => {
  try {
    return existsSync(p) ? readFileSync(p, "utf8") : null;
  } catch {
    return null;
  }
};

/** Every file under `dir`, repo-relative, forward-slashed, minus the skip set. */
export function walkFiles(dir, { base = dir, out = [] } = {}) {
  let entries = [];
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const e of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    if (e.isDirectory()) {
      if (!SKIP_DIR.test(e.name)) walkFiles(join(dir, e.name), { base, out });
    } else out.push(relative(base, join(dir, e.name)).replaceAll("\\", "/"));
  }
  return out;
}

// Identity for name matching, and the ASSIGNMENT built on it, both live in `name-match.mjs` — the
// path-wide many-to-many substring this file and ui-fidelity.mjs each carried a copy of let one
// `main.tscn` under a `home/` directory satisfy screen "Home", and one file satisfy a whole
// inventory. Re-exported so this module's public surface is unchanged.
export { norm };

const hasExt = (f, exts) => exts.some((e) => f.toLowerCase().endsWith(e));

// ── markdown table parsing ───────────────────────────────────────────────────
// The design documents are markdown tables, and a table is the one structure in them that is
// mechanically parseable. Prose is deliberately NOT mined: a check that guesses at sentences
// invents requirements, which is the failure the absence list exists against.
export function markdownTables(md) {
  const lines = String(md ?? "").split(/\r?\n/);
  const cells = (l) =>
    l
      .trim()
      .replace(/^\|/, "")
      .replace(/\|$/, "")
      .split("|")
      .map((c) => c.trim());
  const tables = [];
  for (let i = 0; i < lines.length - 1; i++) {
    if (!lines[i].trim().startsWith("|")) continue;
    if (!/^\|[\s:|-]+\|?\s*$/.test(lines[i + 1].trim())) continue;
    const header = cells(lines[i]);
    const rows = [];
    let j = i + 2;
    for (; j < lines.length && lines[j].trim().startsWith("|"); j++) rows.push(cells(lines[j]));
    tables.push({ header, rows });
    i = j - 1;
  }
  return tables;
}

// A cell reduced to its plain name: bold, code spans, parentheticals and provenance tags removed.
export const cellName = (s) =>
  String(s ?? "")
    .replace(/`[^`]*`/g, " ")
    .replace(/\*\*/g, "")
    .replace(/\([^)]*\)/g, " ")
    .replace(/\[[^\]]*\]/g, " ")
    .replace(/[*_~]/g, "")
    .replace(/\s+/g, " ")
    .trim();

// ── expectation 1: the screens and popups the flowchart names ────────────────
// Rows whose Status carries `[unknown]` are NOT expected. X1-X5 in this project are screens
// nobody has established EXIST — a ticket booth never tapped, a level map never opened, a
// tutorial that is permanently unfilmable. Demanding a scene for one would be inventing a
// requirement. They are reported under `excluded`, never silently dropped.
export function screenInventory(md) {
  if (md == null)
    return { ok: false, why: "the screens flowchart was not found", entries: [], excluded: [] };
  for (const t of markdownTables(md)) {
    const iName = t.header.findIndex((h) => /screen|popup/i.test(h));
    if (iName < 0) continue;
    const iKind = t.header.findIndex((h) => /^kind$/i.test(h));
    const iStatus = t.header.findIndex((h) => /status|provenance/i.test(h));
    if (iKind < 0) continue; // an inventory declares what KIND each entry is; a flow table does not
    const entries = [];
    const excluded = [];
    for (const r of t.rows) {
      const name = cellName(r[iName]);
      const kind = (r[iKind] ?? "").toLowerCase();
      const status = iStatus >= 0 ? (r[iStatus] ?? "") : "";
      const id = /^[a-z]\d+$/i.test(cellName(r[0])) ? cellName(r[0]) : name;
      if (!name || !norm(name)) continue;
      if (/\[unknown\]/i.test(status) || /\[unknown\]/i.test(r[iKind] ?? "")) {
        excluded.push({
          id,
          name,
          why: "the design records this screen's existence as [unknown] — a scene for a screen nobody has established exists would be an invented requirement",
        });
        continue;
      }
      entries.push({
        id,
        name,
        kind:
          /modal|popup|tray|band|overlay card/.test(kind) || /popup|tray/i.test(name)
            ? "popup"
            : "screen",
      });
    }
    if (!entries.length && !excluded.length) continue;
    return { ok: true, entries, excluded };
  }
  return {
    ok: false,
    entries: [],
    excluded: [],
    why: "no screen-inventory table found — the flowchart must carry a table with a screen/popup column and a Kind column",
  };
}

// ── expectation 2: the gameplay-object families the GDD names ────────────────
// Every GDD table whose first column is `Piece` / `Piece family`. Multi-word families reduce to
// their HEAD NOUN, the last word ("stone block" -> block, "tin can" -> can), because the GDD
// names the same family two ways in two tables and one build object serves both.
export function pieceFamilies(md) {
  if (md == null) return { ok: false, why: "the GDD was not found", families: [] };
  const found = new Set();
  let tables = 0;
  for (const t of markdownTables(md)) {
    if (!/^piece(\s+family)?$/i.test(cellName(t.header[0]))) continue;
    tables += 1;
    for (const r of t.rows)
      for (const token of cellName(r[0]).split(/,|\band\b|\//)) {
        const words = token.trim().toLowerCase().split(/\s+/).filter(Boolean);
        const head = words[words.length - 1];
        if (head && /^[a-z]{3,}$/.test(head)) found.add(head);
      }
  }
  if (!tables)
    return {
      ok: false,
      families: [],
      why: "the GDD carries no table whose first column is `Piece` or `Piece family` — the object families cannot be derived, and a derivation that comes out empty is not a clean bill of health",
    };
  return { ok: true, families: [...found].sort() };
}

// ── expectation 3: the levels the reference table names ──────────────────────
export function levelRows(csv) {
  if (csv == null) return { ok: false, why: "no level reference table was found", levels: 0 };
  const lines = String(csv)
    .split(/\r?\n/)
    .filter((l) => l.trim());
  if (lines.length < 2)
    return { ok: false, why: "the level reference table holds no rows", levels: 0 };
  return { ok: true, levels: lines.length - 1 };
}

// ── the verdict ──────────────────────────────────────────────────────────────
// `allowEmpty` is the ONE narrow exemption from the vacuity guard, and it is not a loophole: it
// is passed only when a SOURCE ENUMERATION was successfully read and this concept is a partition
// of it that came out empty. A game whose flowchart parses and names no popups genuinely owes no
// popup scenes. It is never passed when the source itself could not be read — that case is
// `unknown` above, which is where every "nothing was checked" answer must land.
function concept(
  id,
  { expected = [], found = [], missing = [], why = null, unknown = null, allowEmpty = false } = {},
) {
  if (unknown) return { concept: id, status: "unknown", expected, found, missing, why: unknown };
  if (!expected.length && allowEmpty)
    return {
      concept: id,
      status: "satisfied",
      expected,
      found,
      missing,
      why: why ?? `the design names no ${id}`,
    };
  // C3, the same guard reference-work.mjs states: assert the ENUMERATION before the property. A
  // check over an empty expected set reports success in proportion to how little it was handed.
  if (!expected.length)
    return {
      concept: id,
      status: "unknown",
      expected,
      found,
      missing,
      why: `nothing could be derived about what this build owes for "${id}" — an empty enumeration passes vacuously, so it is undetermined and never satisfied`,
    };
  return {
    concept: id,
    status: missing.length ? "violated" : "satisfied",
    expected,
    found,
    missing,
    why:
      why ??
      (missing.length
        ? `${missing.length} of ${expected.length} have no artifact on disk`
        : `${expected.length} of ${expected.length} present`),
  };
}

/** Find the design documents by PATTERN, so a rename does not silently disarm the check. */
export function findDocs(root, docsDir) {
  const dir = join(root, docsDir);
  let names = [];
  try {
    names = readdirSync(dir);
  } catch {
    return { dir, screens: null, ambiguous: null, gdd: null, levels: null };
  }
  // TWO CANDIDATES IS AMBIGUITY, NOT A CHOICE. `names.find` silently reads whichever the directory
  // listed first and the other goes unchecked — so a second copy of the screens flowchart is a way
  // for the source of truth to be quietly swapped. Reported, never resolved by guessing.
  const all = (re) => names.filter((n) => re.test(n)).map((n) => join(dir, n));
  const pick = (re) => all(re)[0] ?? null;
  const screensAll = all(/screens?.*(flow|chart)/i);
  return {
    dir,
    screens: screensAll[0] ?? null,
    ambiguous:
      screensAll.length > 1
        ? { screens: screensAll.map((f) => relative(root, f).replaceAll("\\", "/")) }
        : null,
    gdd: pick(/^gdd\.md$/i) ?? pick(/game.?design.?doc.*\.md$/i),
    levels: pick(/^levels?-reference\.csv$/i) ?? pick(/level.*\.csv$/i),
  };
}

export function materialityVerdict({ root = ".", docsDir = "docs" } = {}) {
  const cfg = readConfig(root);
  const engine = projectEngine(cfg, readScopeState(root));
  const gameDir = gameDirRel(cfg);
  const gameRoot = join(root, gameDir);
  const spec = ENGINE_ARTIFACTS[engine ?? ""];
  const docs = findDocs(root, docsDir);

  // UNKNOWN ENGINE FAILS CLOSED. There is no artifact mapping to check against, so every
  // concept is undetermined — and undetermined is a violation, never a pass.
  if (!spec) {
    const why = `the project engine is ${engine ? `"${engine}"` : "unset/unreadable"} — no artifact mapping exists for it, so nothing could be checked. Nothing-checked is a violation. Resolve it with /select-engine (godot | unity | web).`;
    const concepts = MATERIALITY_CONCEPTS.map((id) => concept(id, { unknown: why }));
    return {
      schemaVersion: SCHEMA_VERSION,
      ok: false,
      engine: engine ?? "unknown",
      gameDir,
      docs,
      concepts,
      violations: concepts,
      excluded: [],
    };
  }

  const engineOk = spec.markers.some((m) => existsSync(join(gameRoot, m)));
  const files = engineOk ? walkFiles(gameRoot) : [];
  const normPaths = files.map((f) => ({ f, n: norm(f.replace(/\.[^.]+$/, "")) }));
  const of = (exts) => normPaths.filter((p) => hasExt(p.f, exts));
  const scenes = of(spec.scene);
  // AN OBJECT FILE IS NOT A MATERIAL. `art/materials/piece_jar.tres` is a StandardMaterial3D —
  // it satisfies the TEXTURE half of the rule and says nothing about whether a jar exists as an
  // object. Measured: without this filter the bake's 39 material resources reported 6 of 9 piece
  // families as having object files, when the project has none at all. Object files live in the
  // project proper; the visual-asset subtree is excluded from this pool alone.
  // Tested BELOW the engine's own asset parent, so Unity's mandatory `Assets/` prefix does not
  // read as a visual-asset subtree and exclude every prefab in the project.
  const parentRel = relative(gameRoot, spec.assetParent(gameRoot)).replaceAll("\\", "/");
  const belowParent = (f) =>
    parentRel && f.toLowerCase().startsWith(`${parentRel.toLowerCase()}/`)
      ? f.slice(parentRel.length + 1)
      : f;
  const objects = of(spec.object).filter((p) => !ASSET_SEGMENT.test(`/${belowParent(p.f)}`));
  // Images anywhere the project can reach them: inside the engine project AND inside a
  // repo-root visual-asset root, because a mis-placed root is reported by its own concept
  // rather than being double-counted as "no textures at all".
  const images = [
    ...of(spec.image),
    ...walkFiles(join(root, ASSET_ROOT))
      .filter((f) => hasExt(f, spec.image))
      .map((f) => ({
        f: `${ASSET_ROOT}/${f}`,
        n: norm(`${ASSET_ROOT}/${f}`.replace(/\.[^.]+$/, "")),
      })),
  ];
  const match = (pool, token) => pool.filter((p) => p.n.includes(token)).map((p) => p.f);

  const inv = screenInventory(readText(docs.screens));
  const fam = pieceFamilies(readText(docs.gdd));
  const lv = levelRows(readText(docs.levels));

  const concepts = [];

  // 0. The structure itself. THE G36 INVERSION: an absent engine project is the violation, not
  //    the off-switch. The gate that no-ops when the structure is wrong is disarmed by the exact
  //    condition it exists to catch.
  concepts.push(
    concept("engineProject", {
      expected: [`${gameDir}/${spec.markers[0]}`],
      found: engineOk ? [`${gameDir}/${spec.markers[0]}`] : [],
      missing: engineOk ? [] : [`${gameDir}/${spec.markers[0]}`],
      why: engineOk
        ? `the ${engine} project is at ${gameDir}/ — ${files.length} content file(s) enumerated`
        : `no ${engine} project under config.gameDir="${gameDir}" (looked for ${spec.markers.join(", ")}). Every artifact check below therefore enumerated NOTHING, and nothing-enumerated is a violation, never a pass.`,
    }),
  );

  // 1. The single visual-asset root.
  concepts.push({
    concept: "assetRoot",
    ...assetRootVerdict({ root, gameRoot, spec, wantsImages: fam.ok || inv.ok }),
  });

  // 2-3. Screens and popups. Same artifact requirement, reported apart because they are
  //      different design objects and a merged count hides which half is missing.
  const sm = matchScenes(
    inv.ok ? inv.entries : [],
    scenes.map((p) => p.f),
  );
  const sceneCollisions = sm.collisions;
  for (const kind of ["screen", "popup"]) {
    if (!inv.ok) {
      concepts.push(
        concept(kind, {
          unknown: `${kind}s could not be derived: ${inv.why} (looked in ${docsDir}/). An unparseable design document is a violation — it is the state in which the check knows nothing.`,
        }),
      );
      continue;
    }
    if (!inv.entries.length) {
      concepts.push(
        concept(kind, {
          unknown: `the screen inventory in ${docs.screens} parsed but yielded 0 entries — an enumeration that came out empty is undetermined, not clean`,
        }),
      );
      continue;
    }
    const want = inv.entries.filter((e) => e.kind === kind);
    // ONE SCENE FILE PER ENTRY, MATCHED ON THE FILE'S OWN NAME. The whole inventory is assigned at
    // once (both kinds together) so a popup cannot claim the screen's file or the reverse, and two
    // entries resolving to one file is a violation naming both instead of a silent double count.
    const missing = want.filter((e) => !sm.byId.has(e.id)).map((e) => `${e.id} ${e.name}`);
    concepts.push(
      concept(kind, {
        allowEmpty: true,
        expected: want.map((e) => `${e.id} ${e.name}`),
        found: want
          .filter((e) => sm.byId.has(e.id))
          .map((e) => `${e.id} ${e.name} -> ${sm.byId.get(e.id)}`),
        missing,
        why: missing.length
          ? `${missing.length} of ${want.length} ${kind}(s) the flowchart names have NO ${spec.scene.join("/")} of their own under ${gameDir}/ — they exist only as runtime construction${
              sceneCollisions.length
                ? `, and ${sceneCollisions.length} entr(y/ies) collide on one file: ${sceneCollisions.map((c) => c.why).join(" · ")}`
                : ""
            }`
          : `every ${kind} the flowchart names has a scene file of its own`,
      }),
    );
  }

  // 4. The HUD, expected only when the design actually names one.
  const hudNamed =
    /\bHUD\b/.test(readText(docs.screens) ?? "") || /\bHUD\b/.test(readText(docs.gdd) ?? "");
  const hudFiles = match(scenes, "hud");
  concepts.push(
    hudNamed
      ? concept("hud", {
          expected: ["HUD"],
          found: hudFiles,
          missing: hudFiles.length ? [] : ["HUD"],
          why: hudFiles.length
            ? `HUD scene: ${hudFiles[0]}`
            : `the design names a HUD and no ${spec.scene.join("/")} under ${gameDir}/ carries "hud" in its path — a HUD must be a scene or prefab`,
        })
      : concept("hud", {
          unknown: `neither design document mentions a HUD, and neither could be read for one (${docs.screens ?? "no screens doc"} / ${docs.gdd ?? "no GDD"})`,
        }),
  );

  // 5-6. Gameplay objects and their textures, both enumerated from the GDD's piece families.
  if (!fam.ok) {
    concepts.push(concept("gameplayObject", { unknown: `${fam.why} (looked in ${docsDir}/)` }));
    concepts.push(
      concept("texture", {
        unknown:
          "the texture expectation is derived from the same piece families, which could not be derived",
      }),
    );
  } else {
    const objMissing = fam.families.filter((f) => !match(objects, f).length);
    concepts.push(
      concept("gameplayObject", {
        expected: fam.families,
        found: fam.families
          .filter((f) => match(objects, f).length)
          .map((f) => `${f} -> ${match(objects, f)[0]}`),
        missing: objMissing,
        why: objMissing.length
          ? `${objMissing.length} of ${fam.families.length} piece families the GDD names have NO object file (${spec.object.join("/")}) under ${gameDir}/ — they are built in code at runtime`
          : `every piece family has an object file`,
      }),
    );
    const texMissing = fam.families.filter((f) => !match(images, f).length);
    concepts.push(
      concept("texture", {
        expected: fam.families,
        found: fam.families
          .filter((f) => match(images, f).length)
          .map((f) => `${f} -> ${match(images, f)[0]}`),
        missing: texMissing,
        why: texMissing.length
          ? `${texMissing.length} of ${fam.families.length} families have no image file named for them (${images.length} image(s) found in total) — a texture painted into an Image at launch is not saved`
          : `every family has an image on disk`,
      }),
    );
  }

  // 7. Levels as EDITABLE PARAMETERS, not code. One data file may legitimately carry every
  //    level, so the requirement is data that exists and is editable — not a file per level.
  const levelData = normPaths
    .filter((p) => hasExt(p.f, spec.level) && p.n.includes("level"))
    .map((p) => p.f);
  concepts.push(
    concept("level", {
      expected: [
        `editable level data (${spec.level.join("/")}) under ${gameDir}/${lv.ok ? ` — the reference table names ${lv.levels} level(s)` : ""}`,
      ],
      found: levelData,
      missing: levelData.length ? [] : [`editable level data under ${gameDir}/`],
      why: levelData.length
        ? `${levelData.length} editable level data file(s): ${levelData.slice(0, 3).join(", ")}`
        : `no editable level data (${spec.level.join("/")}) under ${gameDir}/ — levels defined in code cannot be edited by a designer, and the rule is that they are saved as parameters`,
    }),
  );

  const violations = concepts.filter((c) => c.status !== "satisfied");
  return {
    schemaVersion: SCHEMA_VERSION,
    ok: violations.length === 0,
    engine,
    gameDir,
    docs: { screens: docs.screens, gdd: docs.gdd, levels: docs.levels },
    counts: {
      files: files.length,
      scenes: scenes.length,
      objects: objects.length,
      images: images.length,
    },
    concepts,
    violations,
    excluded: inv.excluded ?? [],
  };
}

// The bridge into reference-work's `workRemaining`. A materiality violation is OUTSTANDING
// WORK — that is what makes `mayFinish` false while the rule is broken, rather than leaving a
// report somebody may choose to run.
export function materialityWork(v) {
  return v.violations.map((c) => ({
    id: `materiality:${c.concept}`,
    mechanic: `THE MATERIALITY RULE — ${c.concept} must exist on disk, not only at runtime`,
    source: "docs/director-decisions.md#the-materiality-rule",
    status: c.status === "unknown" ? "unknown" : "missing",
    why: c.missing.length
      ? `${c.why} · missing: ${c.missing.slice(0, 8).join(", ")}${c.missing.length > 8 ? ` … +${c.missing.length - 8}` : ""}`
      : c.why,
  }));
}

const USAGE = `materiality — a game may not exist only at runtime.

  node .playdreams/scripts/materiality.mjs [--root <dir>] [--docs <dir>] [--json <out>]

Derives what must exist on disk from the design documents the route already
produces — the screens flowchart's inventory, the GDD's piece tables, the level
reference table — and checks the engine project for an artifact of the right
kind per concept: screens/popups/HUD are scenes, gameplay objects are object
files, textures are images, levels are editable data, and there is exactly ONE
visual-asset root and it is \`art/\`.

Unknown engine, no engine project, an unfindable or unparseable design document,
or an empty enumeration all return \`unknown\` and count as VIOLATIONS. Exits 0
only when every concept is satisfied. Unrecognised flags exit nonzero.`;

const FLAGS = new Set(["root", "docs", "json", "help", "h"]);
const BOOLEANS = new Set(["help", "h"]);

const entry = process.argv[1];
if (entry && import.meta.url === pathToFileURL(entry).href) {
  const argv = process.argv.slice(2);
  const flag = (n) => {
    const i = argv.indexOf(`--${n}`);
    return i >= 0 ? argv[i + 1] : undefined;
  };
  if (argv.includes("--help") || argv.includes("-h")) {
    console.log(`usage:\n${USAGE}`);
    process.exit(0);
  }
  const { unknownFlags } = await import("./footage-camera.mjs");
  const stray = unknownFlags(argv, FLAGS, BOOLEANS);
  if (stray.length) {
    console.error(`[X] unrecognised flag(s): ${stray.join(" ")}\n\n${USAGE}`);
    process.exit(2);
  }

  const root = flag("root") ?? ".";
  const v = materialityVerdict({ root, docsDir: flag("docs") ?? "docs" });

  const out = flag("json");
  if (out) {
    mkdirSync(dirname(out), { recursive: true });
    writeFileSync(out, `${JSON.stringify(v, null, 2)}\n`);
  }

  for (const c of v.concepts) {
    const mark = c.status === "satisfied" ? "[V]" : c.status === "unknown" ? "[?]" : "[X]";
    console.log(`  ${mark} ${c.concept.padEnd(15)} ${c.why}`);
    for (const m of c.missing.slice(0, 20)) console.log(`        - ${m}`);
    if (c.missing.length > 20) console.log(`        … and ${c.missing.length - 20} more`);
  }
  for (const e of v.excluded) console.log(`  [-] excluded        ${e.id} ${e.name} — ${e.why}`);
  console.log(
    `[materiality] ${v.violations.length} violation(s) of ${v.concepts.length} concept(s) · engine=${v.engine ?? "unknown"} gameDir=${v.gameDir} · ` +
      `${v.counts?.files ?? 0} file(s): ${v.counts?.scenes ?? 0} scene(s), ${v.counts?.objects ?? 0} object(s), ${v.counts?.images ?? 0} image(s)`,
  );
  process.exit(v.ok ? 0 : 1);
}
