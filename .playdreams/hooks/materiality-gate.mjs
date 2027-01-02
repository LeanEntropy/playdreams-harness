import { isEntrypoint } from "../scripts/entrypoint.mjs";
import { gameDirRel, readConfig } from "../scripts/game-dir.mjs";
import { ASSET_ROOT, materialityVerdict, RIVAL_ASSET_ROOTS } from "../scripts/materiality.mjs";

// THE MATERIALITY GATE. A game may not exist only at runtime, and this is the arm of that rule
// that DENIES rather than reports. Doctrine with no check behind it has been silently violated
// four times in this project; a check nobody is obliged to run is doctrine with extra steps.
//
// WHAT IT GATES, AND WHY NOT SIMPLY "ALL WRITES". There is a genuine chicken-and-egg at the
// start of a project: you cannot bake a scene before writing the code that bakes it, so a gate
// on the FIRST write would make the rule unsatisfiable and get itself turned off. So it gates
// three things, none of which is early scaffolding:
//
//   1. COMPLETION. A write that RECORDS the build as verified or done — the route result, the
//      feature/release verify records. This is the transition the rule actually protects, and
//      it is where the G36 property lives: an unreadable project, an unknown engine or an
//      unparseable design document all make the verdict `unknown`, and unknown BLOCKS here.
//      It cannot brick a fresh scaffold, because scaffolding never writes a completion record.
//   2. A SECOND VISUAL-ASSET ROOT. `assets/`, `sprites/`, `textures/`, `images/` beside `art/`.
//      Decidable from the path alone, needs no verdict, and is cheapest to stop at creation.
//   3. WORSENING. A write that adds MORE runtime-constructed visuals for a screen, popup or
//      piece family the design names and the build has no artifact for. Deliberately narrow:
//      it fires only when the design documents parse, the named thing is provably absent from
//      disk, and the file being written constructs visuals at runtime. A committed BAKE
//      PRODUCER is exempt by name and by content — generate-at-author-time is the sanctioned
//      way out, and a gate that blocked the fix would be a trap.
//
// The escape hatch is always open in the right direction: writing the `.tscn`/`.prefab`/image
// the gate is asking for is never gated.
//
// Deny contract: JSON deny + exit 0 via hook-io's writeDeny. NEVER exit 2 — see hook-io.mjs.

// A record that says the build is verified/done. Distinct from `.playdreams/` in general, which
// the production gate deliberately never touches.
const COMPLETION_RE =
  /(^|\/)(results\/reference-route\.json|\.playdreams\/var\/state\/(feature-verify|release-verify)\.json)$/i;

const CODE_EXT = /\.(gd|cs|ts|tsx|js|mjs)$/i;

// Runtime construction of a VISIBLE thing, per engine. Presence, not semantics — the same
// epistemics reference-work.mjs states about its pointers.
const RUNTIME_VISUAL = {
  godot:
    /\b(?:Image\.create|ImageTexture\.create|(?:StandardMaterial3D|ShaderMaterial|BoxMesh|CylinderMesh|SphereMesh|PlaneMesh|MeshInstance2D|MeshInstance3D|Sprite2D|Sprite3D|TextureRect|NinePatchRect|ColorRect|PanelContainer|Panel|VBoxContainer|HBoxContainer|CanvasLayer|Control|Label|Button|NoiseTexture2D|GradientTexture2D)\.new)\s*\(/,
  unity:
    /\b(?:new\s+Texture2D|new\s+GameObject|AddComponent\s*<|GameObject\.CreatePrimitive)\s*[(<]/,
  web: /\b(?:document\.createElement|new\s+Image|createTexture|getContext\s*\(\s*["']2d)\s*[("']/,
};

// The sanctioned way out of the rule: generate at AUTHOR TIME and bake to disk. A file that
// saves what it builds is a producer, not a runtime-only build, and must never be blocked.
const PRODUCER_CONTENT =
  /\b(?:ResourceSaver\.save|PackedScene|save_png|save_webp|save_jpg|AssetDatabase\.CreateAsset|PrefabUtility\.|writeFileSync)\b/;
const PRODUCER_PATH = /(^|\/)(tools|editor|producers|addons|bake[^/]*)(\/|$)|bake/i;

/** Which gated class is this write, if any? Path-only, so it is cheap on the common path. */
export function writeClass(fp, gameDir = ".") {
  if (!fp) return null;
  if (COMPLETION_RE.test(fp)) return "completion";
  // Never gated below this line: the harness itself and tests. The two completion records that
  // DO live under `.playdreams/` are matched above, deliberately and by name.
  if (fp.startsWith(".playdreams/") || fp.includes("/.playdreams/")) return null;
  if (/(^|\/)tests?\//.test(fp)) return null;
  const g = gameDir === "." ? "" : `${gameDir.toLowerCase()}/`;
  const rel = fp.toLowerCase().startsWith(g) ? fp.slice(g.length) : fp;
  const first = rel.split("/")[0].toLowerCase();
  // A rival root only counts as one when it is a ROOT — `art/textures/x.png` is the prescribed
  // SUBDIRECTORY layout and must stay legal.
  if (RIVAL_ASSET_ROOTS.includes(first) && rel.includes("/")) return "asset-root";
  if (CODE_EXT.test(fp) && (gameDir === "." || fp.toLowerCase().startsWith(g)))
    return "runtime-visual";
  // Never gated: the harness, tests and the design documents the gate reads from.
  return null;
}

const head = (klass, what) => `BLOCKED (materiality): refusing to write ${klass} — ${what}.`;

const RULE = [
  "THE MATERIALITY RULE (docs/director-decisions.md, 2026-08-15): screens are scenes, popups are",
  "scenes, gameplay objects are object files, textures are images, levels are editable parameters,",
  "a HUD is a scene or prefab. Procedural generation stays legal AT AUTHOR TIME — generate, then",
  "BAKE TO DISK and commit the result. A build whose objects exist only while it runs is not done.",
];

function violationLines(v) {
  return v.violations.flatMap((c) => [
    `  [X] ${c.concept}: ${c.why}`,
    ...c.missing.slice(0, 8).map((m) => `        - ${m}`),
    c.missing.length > 8 ? `        … and ${c.missing.length - 8} more` : null,
  ]);
}

function completionReason(v) {
  return [
    head("a completion record", `${v.violations.length} materiality violation(s) are outstanding`),
    "",
    ...violationLines(v).filter(Boolean),
    "",
    ...RULE,
    "",
    "  Check it:  node .playdreams/scripts/materiality.mjs",
    "",
    "A project may not reach a FINISHED state while the rule is broken. This is not a warning that",
    "can be re-run into silence: an unknown engine, a missing engine project under config.gameDir,",
    "or a design document that cannot be parsed all count as violations here, because a check that",
    "measured nothing must never be indistinguishable from one that passed.",
  ].join("\n");
}

function assetRootReason(fp, first, canonical) {
  return [
    head("a visual asset", `\`${first}/\` is a SECOND visual-asset root`),
    "",
    `  ${fp}`,
    "",
    `ONE directory for visual assets, and it is \`${ASSET_ROOT}/\` (director, 2026-08-15). \`${ASSET_ROOT}\` and not`,
    "`assets` because Unity's project root is mandatorily `Assets/`, so an assets convention yields",
    "`Assets/assets/`. It composes cleanly everywhere: Godot `<gameDir>/art`, Unity `Assets/art`, Web `art`.",
    "",
    `  Write it here instead:  ${canonical}/${first}/${fp.split("/").pop()}`,
    "",
    `\`${RIVAL_ASSET_ROOTS.join("/")}\` are SUBDIRECTORIES of \`${ASSET_ROOT}/\`, never siblings of it.`,
  ].join("\n");
}

function worseningReason(fp, named) {
  return [
    head(
      "game code",
      `it constructs visuals at runtime for ${named.length} thing(s) the design names and the build has NO artifact for`,
    ),
    "",
    `  ${fp}`,
    ...named.slice(0, 8).map((n) => `        - ${n.what}: ${n.name}`),
    "",
    ...RULE,
    "",
    "  Fix, in order:",
    `    1. Author the artifact — a scene/prefab for a screen or popup, an object file for a piece family.`,
    "    2. Or make THIS file a committed bake producer that writes the artifact to disk",
    "       (ResourceSaver.save / PackedScene / AssetDatabase.CreateAsset) — producers are never gated.",
    "    3. Then re-run: node .playdreams/scripts/materiality.mjs",
    "",
    "Only this write is refused. Creating the missing scene/prefab/image is never gated — the way",
    "out of this gate is always open in the direction that fixes it.",
  ].join("\n");
}

// Names the build owes an artifact for, taken from the verdict's own violations.
export function owedNames(v) {
  const out = [];
  for (const c of v.violations) {
    if (!["screen", "popup", "gameplayObject"].includes(c.concept)) continue;
    for (const m of c.missing) out.push({ what: c.concept, name: m.replace(/^[A-Z]\d+\s+/, "") });
  }
  return out;
}

// Dependencies are injected for testing. Returns { block, reason }.
export function decide(payload, { root = ".", verdict = null } = {}) {
  const ti = payload?.tool_input ?? {};
  const fp = String(ti.file_path ?? "").replaceAll("\\", "/");
  const cfg = readConfig(root);
  const gameDir = gameDirRel(cfg);
  const klass = writeClass(fp, gameDir);
  if (!klass) return { block: false };

  if (klass === "asset-root") {
    const first = fp
      .replace(new RegExp(`^${gameDir === "." ? "" : `${gameDir}/`}`, "i"), "")
      .split("/")[0];
    const canonical = `${gameDir === "." ? "" : `${gameDir}/`}${ASSET_ROOT}`;
    return { block: true, reason: assetRootReason(fp, first, canonical) };
  }

  const v = verdict ?? materialityVerdict({ root });

  if (klass === "completion") {
    // FAIL CLOSED. `v.ok` is false for a violation AND for every "could not check" — unknown
    // engine, absent engine project, unparseable design doc. The inverse of tree-convention-gate.
    return v.ok ? { block: false } : { block: true, reason: completionReason(v) };
  }

  // WORSENING. Every condition below must hold, so the gate cannot fire on scaffolding, on a
  // producer, or on a project whose design documents do not yet name anything.
  const content = String(ti.content ?? ti.new_string ?? "");
  if (!content) return { block: false };
  const marker = RUNTIME_VISUAL[v.engine ?? ""];
  if (!marker?.test(content)) return { block: false };
  if (PRODUCER_CONTENT.test(content) || PRODUCER_PATH.test(fp)) return { block: false };
  const owed = owedNames(v);
  if (!owed.length) return { block: false };
  const hay = `${fp} ${content}`.toLowerCase().replace(/[^a-z0-9]/g, "");
  const named = owed.filter((o) => {
    const t = o.name.toLowerCase().replace(/[^a-z0-9]/g, "");
    return t.length >= 4 && hay.includes(t);
  });
  return named.length ? { block: true, reason: worseningReason(fp, named) } : { block: false };
}

if (isEntrypoint(import.meta.url)) {
  const { readStdinJson, logHookGateBlock, writeDeny } = await import("./hook-io.mjs");
  const payload = await readStdinJson();
  const d = decide(payload);
  if (!d.block) process.exit(0);
  await logHookGateBlock(
    "materiality",
    (payload?.tool_input?.file_path ?? "").replaceAll("\\", "/"),
  );
  writeDeny(d.reason); // JSON deny + exit 0 — never exit 2 (see hook-io.mjs)
  process.exit(0);
}
