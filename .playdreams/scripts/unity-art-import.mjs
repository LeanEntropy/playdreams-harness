#!/usr/bin/env node
// unity-art-import — ship versioned import rules so art Jen generates lands in a Unity project with
// the right settings and no Inspector work: an Editor-only AssetPostprocessor (PlayDreamsArtImport.cs,
// its own asmdef) plus a resolved rules file, installed under Assets/PlayDreams/ArtImport/ inside the
// game's Unity project. Rules apply on a texture's FIRST import only, so builders and Inspector edits
// survive; a project-edited rules file survives reinstall unless --force.
//   node .playdreams/scripts/unity-art-import.mjs install [--unity-dir <dir>] [--ppu 16] [--pixel-art|--no-pixel-art] [--force] [--dry-run]
//   node .playdreams/scripts/unity-art-import.mjs check [--unity-dir <dir>]
//   node .playdreams/scripts/unity-art-import.mjs explain <Assets/...png> [--unity-dir <dir>]
// Ported from scenario-labs/skills skills/game-engines/unity/scenario-unity-pipeline-automation (MIT, (c) 2026 Scenario).
import "./lib/script-run.mjs";
import { createHash } from "node:crypto";
import nodeFs from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { absent, report, verdict } from "./verdict.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
export const ART_IMPORT_DIR = join(HERE, "..", "engines", "unity", "art-import");
export const RULES_PATH = join(ART_IMPORT_DIR, "import-rules.json");
export const TEMPLATE_DIR = join(ART_IMPORT_DIR, "templates", "Editor");
export const DEST_REL = "Assets/PlayDreams/ArtImport/Editor";
export const MANIFEST_REL = "Assets/PlayDreams/ArtImport/.art-import-install.json";
const ENUMS = {
  textureType: ["Sprite", "Default"],
  spriteMode: ["Single", "Multiple"],
  filter: ["Point", "Bilinear", "Trilinear"],
  compression: ["Uncompressed", "LowQuality", "Normal", "HighQuality"],
};
const SIZES = [32, 64, 128, 256, 512, 1024, 2048, 4096, 8192, 16384];

export function globToRegExp(glob) {
  let re = "";
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i];
    if (c === "*" && glob[i + 1] === "*") {
      re += glob[i + 2] === "/" ? "(?:.*/)?" : ".*";
      i += glob[i + 2] === "/" ? 2 : 1;
    } else if (c === "*") re += "[^/]*";
    else if (c === "?") re += "[^/]";
    else re += c.replace(/[.+^${}()|[\]\\]/g, "\\$&");
  }
  return new RegExp(`^${re}$`, "i");
}

export function matchRule(rules, assetPath) {
  const p = assetPath.replaceAll("\\", "/");
  return rules.find((r) => globToRegExp(r.match).test(p)) ?? null;
}

export function resolveRules(canonical, { pixelsPerUnit = 100, pixelArt = false } = {}) {
  const rules = canonical.rules.map((r) => {
    if (r.textureType !== "Sprite") return { ...r };
    const pixel = pixelArt ? { filter: "Point", compression: "Uncompressed" } : {};
    return { ...r, pixelsPerUnit: r.pixelsPerUnit ?? pixelsPerUnit, ...pixel };
  });
  return { rulesVersion: canonical.rulesVersion, rules };
}

export function validateRules(doc) {
  const errors = [];
  if (!Number.isInteger(doc.rulesVersion) || doc.rulesVersion < 1)
    errors.push("rulesVersion must be an integer >= 1");
  for (const [i, r] of (doc.rules ?? []).entries()) {
    if (typeof r.match !== "string" || !r.match.startsWith("Assets/"))
      errors.push(`rules[${i}].match must start with Assets/`);
    for (const [k, allowed] of Object.entries(ENUMS))
      if (r[k] !== undefined && !allowed.includes(r[k]))
        errors.push(`rules[${i}].${k} must be one of ${allowed.join(", ")}`);
    if (r.maxSize !== undefined && !SIZES.includes(r.maxSize))
      errors.push(`rules[${i}].maxSize must be a power of two, 32..16384`);
    if (r.pixelsPerUnit !== undefined && !(r.pixelsPerUnit > 0))
      errors.push(`rules[${i}].pixelsPerUnit must be > 0`);
  }
  if (!doc.rules?.length) errors.push("rules must not be empty");
  return errors;
}

const FILES = ["PlayDreamsArtImport.cs", "PlayDreams.ArtImport.Editor.asmdef"];
const RULES_FILE = "playdreams-import-rules.json";
const sha = (text) => createHash("sha256").update(text).digest("hex");

export function resolveUnityDir(root = ".", fsLike = nodeFs) {
  try {
    const cfg = JSON.parse(fsLike.readFileSync(join(root, ".playdreams", "config.json"), "utf8"));
    return resolve(root, cfg.unityProjectDir || cfg.gameDir || ".");
  } catch {
    return resolve(root);
  }
}

function artDefaults(root, fsLike) {
  try {
    const ad = JSON.parse(
      fsLike.readFileSync(join(root, ".playdreams", "var", "jen", "art-direction.json"), "utf8"),
    );
    return { pixelsPerUnit: ad?.resolution?.pixelsPerUnit, pixelArt: ad?.artStyle === "pixel" };
  } catch {
    return {};
  }
}

const isUnity = (dir, fsLike) =>
  fsLike.existsSync(join(dir, "Assets")) &&
  fsLike.existsSync(join(dir, "ProjectSettings", "ProjectVersion.txt"));

export function install({
  root = ".",
  unityDir,
  ppu,
  pixelArt,
  force = false,
  dryRun = false,
  fsLike = nodeFs,
} = {}) {
  const dir = unityDir ?? resolveUnityDir(root, fsLike);
  if (!isUnity(dir, fsLike))
    return {
      v: absent(`${dir} is not a Unity project (no Assets/ + ProjectSettings/ProjectVersion.txt)`),
      written: [],
      preserved: [],
    };
  const canonical = JSON.parse(fsLike.readFileSync(RULES_PATH, "utf8"));
  const ad = artDefaults(root, fsLike);
  const opts = {
    pixelsPerUnit: ppu ?? ad.pixelsPerUnit ?? 100,
    pixelArt: pixelArt ?? ad.pixelArt ?? false,
  };
  const resolved = resolveRules(canonical, opts);
  const errors = validateRules(resolved);
  if (errors.length)
    return {
      v: verdict({ status: "fail", unit: "file(s)", reason: errors.join("; ") }),
      written: [],
      preserved: [],
    };
  const dest = join(dir, DEST_REL);
  const manifestPath = join(dir, MANIFEST_REL);
  const prev = fsLike.existsSync(manifestPath)
    ? JSON.parse(fsLike.readFileSync(manifestPath, "utf8"))
    : null;
  const rulesPath = join(dest, RULES_FILE);
  const edited =
    prev &&
    fsLike.existsSync(rulesPath) &&
    sha(fsLike.readFileSync(rulesPath, "utf8")) !== prev.files?.[RULES_FILE];
  const plan = FILES.map((f) => [
    join(dest, f),
    fsLike.readFileSync(join(TEMPLATE_DIR, f), "utf8"),
  ]);
  const preserved = edited && !force ? [rulesPath] : [];
  if (!preserved.length) plan.push([rulesPath, `${JSON.stringify(resolved, null, 2)}\n`]);
  const files = Object.fromEntries(plan.map(([p, text]) => [p.slice(dest.length + 1), sha(text)]));
  if (preserved.length) files[RULES_FILE] = prev.files[RULES_FILE];
  const manifest = { rulesVersion: resolved.rulesVersion, ...opts, files };
  plan.push([manifestPath, `${JSON.stringify(manifest, null, 2)}\n`]);
  if (!dryRun) {
    fsLike.mkdirSync(dest, { recursive: true });
    for (const [p, text] of plan) fsLike.writeFileSync(p, text);
  }
  const written = plan.map(([p]) => p);
  const where = join(dir, "Assets", "PlayDreams", "ArtImport");
  const kept = preserved.length ? "; kept the project-edited rules file" : "";
  const detail = `${dryRun ? "would write" : "wrote"} ${written.length} file(s) to ${where}${kept}`;
  return {
    v: verdict({
      status: "pass",
      checked: written.length,
      of: written.length,
      unit: "file(s)",
      detail,
    }),
    written,
    preserved,
  };
}

export function checkInstall({ unityDir, fsLike = nodeFs } = {}) {
  const manifestPath = join(unityDir, MANIFEST_REL);
  if (!isUnity(unityDir, fsLike) || !fsLike.existsSync(manifestPath))
    return absent(
      `art import rules are not installed in ${unityDir}: run unity-art-import.mjs install`,
    );
  const m = JSON.parse(fsLike.readFileSync(manifestPath, "utf8"));
  const canonical = JSON.parse(fsLike.readFileSync(RULES_PATH, "utf8"));
  const problems = [];
  if (!(m.rulesVersion >= canonical.rulesVersion))
    problems.push(`installed rules v${m.rulesVersion} < shipped v${canonical.rulesVersion}`);
  for (const f of FILES) {
    const p = join(unityDir, DEST_REL, f);
    if (
      !fsLike.existsSync(p) ||
      sha(fsLike.readFileSync(p, "utf8")) !==
        sha(fsLike.readFileSync(join(TEMPLATE_DIR, f), "utf8"))
    )
      problems.push(`${f} is missing or differs from the shipped template`);
  }
  if (!fsLike.existsSync(join(unityDir, DEST_REL, RULES_FILE)))
    problems.push(`${RULES_FILE} is missing`);
  const n = FILES.length + 1;
  return problems.length
    ? verdict({
        status: "fail",
        checked: n,
        of: n,
        unit: "file(s)",
        reason: `${problems.join("; ")}: reinstall`,
      })
    : verdict({ status: "pass", checked: n, of: n, unit: "file(s)" });
}

function main(argv) {
  const TOOL = "unity-art-import";
  const flag = (n) => (argv.includes(n) ? argv[argv.indexOf(n) + 1] : undefined);
  const unityDir = flag("--unity-dir") ? resolve(flag("--unity-dir")) : resolveUnityDir(".");
  const [cmd, arg] = argv;
  if (cmd === "install") {
    const pixelArt = argv.includes("--pixel-art")
      ? true
      : argv.includes("--no-pixel-art")
        ? false
        : undefined;
    const ppu = flag("--ppu") ? Number(flag("--ppu")) : undefined;
    const { v } = install({
      unityDir,
      ppu,
      pixelArt,
      force: argv.includes("--force"),
      dryRun: argv.includes("--dry-run"),
    });
    return report(TOOL, v);
  }
  if (cmd === "check") return report(TOOL, checkInstall({ unityDir }));
  if (cmd === "explain" && arg) {
    const rulesPath = join(unityDir, DEST_REL, RULES_FILE);
    const doc = JSON.parse(
      nodeFs.readFileSync(nodeFs.existsSync(rulesPath) ? rulesPath : RULES_PATH, "utf8"),
    );
    const hit = matchRule(doc.rules, arg) ?? { match: null, note: "no rule: Unity defaults apply" };
    console.log(JSON.stringify(hit, null, 2));
    return 0;
  }
  const usage = "usage: install | check | explain <Assets/...> (see header)";
  return report(TOOL, verdict({ status: "fail", unit: "file(s)", reason: usage }));
}

const entry = process.argv[1];
if (entry && import.meta.url === pathToFileURL(entry).href)
  process.exit(main(process.argv.slice(2)));
