// .playdreams/scripts/promotion-pack.mjs
// Deterministic generator of a web-lane prototype's REBUILD PACK — the artifact a
// Godot/Unity rebuild consumes after a human approves the prototype via /promote.
// Operates on the CURRENT project (wherever this script's own copy lives), same
// resolution convention as prototype-registry.mjs / web-dev-server.mjs.
//
//   node promotion-pack.mjs --id <prototypeId> --to godot|unity [--dir <abs>] [--no-build] [--out <abs>] [--force]
//   node promotion-pack.mjs stamp-approved --id <x> [--dir <abs>] [--out <abs>]
//
// Output: prototypes/<id>/promotion-pack/ — pack.json (contents manifest,
// approved:false until stamp-approved runs), brief.md (copy or stub), style-card.json
// (copy, omitted if absent), tuning.ts (verbatim), state-samples.json + captures/
// (deterministic runtime evidence via Playwright, loaded from the PROTOTYPE's own
// node_modules — this script stays zero-dependency), assets/ (shared-library assets
// the prototype references, snapshot-copied with provenance — see the shared-asset
// doctrine: an asset with no manifest entry is refused), tests-reference/smoke.spec.ts
// (copy), mechanics-spec.md + acceptance-criteria.md (stubs — a separate authoring
// pass fills them in), README.md (how the pack is consumed).

import "./lib/script-run.mjs";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { spawnSync } from "./lib/env-child.mjs";
import { judgePngFile } from "./pixel-verdict.mjs";
import { PROMOTE_ENGINES, readIndex } from "./prototype-registry.mjs";
import {
  bootPreview,
  buildDist,
  launchGameTestPage,
  loadPlaywright,
  MOBILE_VIEWPORT,
  parseFlags,
} from "./web-run-util.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
export const PROJECT_ROOT = path.resolve(here, "..", "..");

// ---- path resolution ----

export function resolvePrototypeDir({ root, id, dirOverride }) {
  if (dirOverride) return path.resolve(dirOverride);
  if (!id) throw new Error("need --id or --dir to locate the prototype");
  const idx = readIndex(root);
  const proto = idx.prototypes[id];
  if (!proto)
    throw new Error(
      `no such prototype in the registry: "${id}" (pass --dir to bypass the registry)`,
    );
  return path.resolve(root, proto.dir);
}

export function resolveFramework({ root, id, prototypeDir }) {
  if (id) {
    const proto = readIndex(root).prototypes[id];
    if (proto?.framework) return proto.framework;
  }
  const pkgPath = path.join(prototypeDir, "package.json");
  if (existsSync(pkgPath)) {
    const pkg = JSON.parse(readFileSync(pkgPath, "utf8"));
    const deps = { ...pkg.dependencies, ...pkg.devDependencies };
    if (deps.phaser) return "phaser";
    if (deps.three) return "three";
  }
  throw new Error(
    `cannot determine framework for prototype at ${prototypeDir} (not in the registry, no phaser/three dependency)`,
  );
}

export function defaultOutDir(prototypeDir) {
  return path.join(prototypeDir, "promotion-pack");
}

export function prepareOutDir(outDir, { force = false, warn = console.error } = {}) {
  if (existsSync(outDir)) {
    if (!force)
      throw new Error(`promotion pack already exists at ${outDir} (use --force to regenerate)`);
    // An APPROVED pack is past the human gate — the point of no return. Refuse even
    // --force: regenerating would silently reset approved:false and destroy the
    // reviewed content while the registry may already say status=promoted. Deleting
    // the directory by hand is the only (deliberately manual) way to redo it.
    const packJsonPath = path.join(outDir, "pack.json");
    if (existsSync(packJsonPath)) {
      let existing = null;
      try {
        existing = JSON.parse(readFileSync(packJsonPath, "utf8"));
      } catch {
        /* unreadable -> treat as unapproved */
      }
      if (existing?.approved === true) {
        throw new Error(
          `promotion pack at ${outDir} is APPROVED (stamped ${existing.approvedAt ?? "unknown"}) — refusing to regenerate even with --force. ` +
            `If you truly intend to redo it, delete the directory manually first (and reconcile the registry's promoted status).`,
        );
      }
    }
    // Authored (non-stub) specs are hand-written by a dispatch — warn loudly that
    // --force is destroying them, but force means force.
    for (const doc of ["mechanics-spec.md", "acceptance-criteria.md"]) {
      const p = path.join(outDir, doc);
      if (existsSync(p)) {
        try {
          if (!readFileSync(p, "utf8").includes("AUTHORED BY A DISPATCH")) {
            warn(
              `[promotion-pack] WARNING: overwriting AUTHORED ${doc} with a fresh stub (--force)`,
            );
          }
        } catch {
          /* unreadable -> no warning */
        }
      }
    }
    rmSync(outDir, { recursive: true, force: true });
  }
  mkdirSync(outDir, { recursive: true });
}

// ---- shared file-tree helper (asset scanning + pack-content listing) ----

function listFilesRecursive(dir) {
  const out = [];
  if (!existsSync(dir)) return out;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...listFilesRecursive(p));
    else out.push(p);
  }
  return out;
}

// ---- brief / style-card / tuning / tests-reference ----

export function copyBriefOrStub(prototypeDir, outDir) {
  const src = path.join(prototypeDir, "brief.md");
  const dest = path.join(outDir, "brief.md");
  if (existsSync(src)) {
    copyFileSync(src, dest);
    return { present: true };
  }
  writeFileSync(dest, "No brief was written for this prototype.\n");
  return { present: false };
}

export function copyStyleCardIfPresent(prototypeDir, outDir) {
  const src = path.join(prototypeDir, "style-card.json");
  if (!existsSync(src)) return { present: false };
  copyFileSync(src, path.join(outDir, "style-card.json"));
  return { present: true };
}

export function copyTuningVerbatim(prototypeDir, outDir) {
  const src = path.join(prototypeDir, "src", "config", "tuning.ts");
  if (!existsSync(src)) {
    throw new Error(
      `tuning.ts not found at ${src} — every web template ships src/config/tuning.ts`,
    );
  }
  copyFileSync(src, path.join(outDir, "tuning.ts"));
}

export function copyTestsReference(prototypeDir, outDir) {
  const src = path.join(prototypeDir, "tests", "smoke.spec.ts");
  if (!existsSync(src)) {
    throw new Error(
      `tests/smoke.spec.ts not found at ${src} — every web template ships a Playwright smoke spec`,
    );
  }
  const destDir = path.join(outDir, "tests-reference");
  mkdirSync(destDir, { recursive: true });
  copyFileSync(src, path.join(destDir, "smoke.spec.ts"));
}

// ---- shared-asset references (the _web-assets.md `new URL(...)` mechanism) ----

const ASSET_REF_RE = /shared\/assets\/([A-Za-z0-9_-]+)\/([A-Za-z0-9_.-]+)/g;

// Every shared/assets/<pack>/<file> reference under src/** + index.html, deduped
// and sorted for determinism. Not filtered by extension — a stray match inside a
// binary file is harmless (the string just wouldn't be found).
export function scanSharedAssetReferences(prototypeDir) {
  const files = [...listFilesRecursive(path.join(prototypeDir, "src"))];
  const indexHtml = path.join(prototypeDir, "index.html");
  if (existsSync(indexHtml)) files.push(indexHtml);

  const seen = new Map();
  for (const file of files) {
    const text = readFileSync(file, "utf8");
    for (const m of text.matchAll(ASSET_REF_RE)) {
      const [, pack, assetFile] = m;
      seen.set(`${pack}/${assetFile}`, { pack, file: assetFile });
    }
  }
  return [...seen.values()].sort((a, b) => (a.pack + a.file).localeCompare(b.pack + b.file));
}

// Snapshot-copy every referenced shared asset + an aggregated provenance.json (each
// entry is that file's manifest.json record, plus pack/file for identification). No
// asset without a manifest entry is allowed in — same doctrine web fetches enforce.
export function buildAssetsSection({ root, prototypeDir, outDir }) {
  const refs = scanSharedAssetReferences(prototypeDir);
  const assetsDir = path.join(outDir, "assets");
  mkdirSync(assetsDir, { recursive: true });

  if (refs.length === 0) {
    writeFileSync(
      path.join(assetsDir, "README.md"),
      "No shared-library assets are referenced by this prototype — all assets are procedural (regenerated from code).\n",
    );
    return { referenced: [] };
  }

  const provenance = [];
  for (const { pack, file } of refs) {
    const packDir = path.join(root, "shared", "assets", pack);
    const manifestPath = path.join(packDir, "manifest.json");
    if (!existsSync(manifestPath)) {
      throw new Error(
        `referenced shared asset "${pack}/${file}" has no manifest.json at ${manifestPath} ` +
          "(the shared-asset doctrine forbids an asset without a manifest entry)",
      );
    }
    const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
    const entry = (manifest.assets ?? []).find((a) => a.file === file);
    if (!entry) {
      throw new Error(
        `referenced shared asset "${pack}/${file}" has no entry in ${manifestPath} ` +
          "(the shared-asset doctrine forbids an asset without a manifest entry)",
      );
    }
    const srcFile = path.join(packDir, file);
    if (!existsSync(srcFile))
      throw new Error(`referenced shared asset file missing on disk: ${srcFile}`);
    const destDir = path.join(assetsDir, pack);
    mkdirSync(destDir, { recursive: true });
    copyFileSync(srcFile, path.join(destDir, file));
    provenance.push({ pack, file, ...entry });
  }
  writeFileSync(
    path.join(assetsDir, "provenance.json"),
    `${JSON.stringify({ schemaVersion: 1, assets: provenance }, null, 2)}\n`,
  );
  return { referenced: refs };
}

// ---- stub docs + README ----

const stubHeader = (title) =>
  `# ${title}\n\nGENERATED SKELETON — AUTHORED BY A DISPATCH — do not consume the pack while this stub is present.\n`;

export function writeMechanicsSpecStub(outDir) {
  const body = `${stubHeader("Mechanics Spec")}
Fill in each section from the prototype's actual behavior (src/**, tuning.ts,
state-samples.json) — engine-agnostic, so a Godot or Unity rebuild can implement it
without reading the original TypeScript.

## Input map
## Camera
## Physics constants
## Timing windows
## Spawn tables
## Scoring
## Entity taxonomy
## State machines
## Audio events
## UI flow
`;
  writeFileSync(path.join(outDir, "mechanics-spec.md"), body);
}

export function writeAcceptanceCriteriaStub(outDir) {
  const body = `${stubHeader("Acceptance Criteria")}
Derive engine-agnostic behavioural assertions from tests-reference/smoke.spec.ts and
state-samples.json — each criterion should be checkable in the rebuilt game without
reference to the original prototype's code.

## Boot / setup
## Core loop progression
## Win condition
## Lose condition
## Input responsiveness
## Scoring behavior
## Edge cases observed in state samples
`;
  writeFileSync(path.join(outDir, "acceptance-criteria.md"), body);
}

export function writeReadme(outDir) {
  const body = `# Promotion pack

Reviewed by a human first. \`pack.json\`'s \`approved\` field stays \`false\` until a person
approves the prototype via the /promote flow — only then does
\`promotion-pack.mjs stamp-approved\` set \`approved:true\` + \`approvedAt\`.

Once approved, a fresh /new-game with the target engine (\`pack.json.targetEngine\`) reads:

- \`brief.md\` / GDD material — design intent
- \`style-card.json\` (if present) — art direction
- \`mechanics-spec.md\` — engine-agnostic mechanics, authored from this pack's evidence
- \`acceptance-criteria.md\` — behavioural assertions the rebuild must satisfy
- \`assets/\` — shared-library art this prototype referenced, with provenance
- \`tuning.ts\` — gameplay constants, extracted verbatim
- \`state-samples.json\`, \`captures/\`, \`tests-reference/smoke.spec.ts\` — runtime evidence
  of how the prototype actually behaved

\`mechanics-spec.md\` and \`acceptance-criteria.md\` ship as stubs — a separate authoring
pass fills them in before the pack is ready to consume.
`;
  writeFileSync(path.join(outDir, "README.md"), body);
}

// ---- contents listing ----

export function listPackContents(outDir) {
  return listFilesRecursive(outDir)
    .filter((f) => path.basename(f) !== "pack.json")
    .map((f) => path.relative(outDir, f).split(path.sep).join("/"))
    .sort();
}

// ---- pack.json ----

export function buildPackJson({
  prototypeId,
  framework,
  targetEngine,
  createdAt,
  contents,
  workspaceRoot,
  gitCommit,
}) {
  return {
    schemaVersion: 1,
    prototypeId,
    framework,
    targetEngine,
    createdAt,
    approved: false,
    approvedAt: null,
    generator: "promotion-pack.mjs",
    contents,
    source: { workspaceRoot, gitCommit },
  };
}

export function writePackJsonAtomic(outDir, packJson) {
  const p = path.join(outDir, "pack.json");
  const tmp = `${p}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(packJson, null, 2)}\n`);
  renameSync(tmp, p);
  return packJson;
}

export function bestEffortGitCommit(root) {
  const r = spawnSync("git", ["rev-parse", "HEAD"], { cwd: root, encoding: "utf8" });
  if (!r.error && r.status === 0) return r.stdout.trim();
  return null;
}

export function stampApproved(outDir, now) {
  const p = path.join(outDir, "pack.json");
  if (!existsSync(p)) throw new Error(`no pack.json at ${p} — generate the pack first`);
  const packJson = JSON.parse(readFileSync(p, "utf8"));
  packJson.approved = true;
  packJson.approvedAt = (now ?? (() => new Date().toISOString()))();
  const tmp = `${p}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(packJson, null, 2)}\n`);
  renameSync(tmp, p);
  return packJson;
}

// ---- runtime evidence (Playwright-dependent — never unit-tested without a browser) ----

async function captureAndVerdict({ playwright, url, viewport, label, outDir }) {
  const gp = await launchGameTestPage({ playwright, url, viewport });
  let pngPath;
  try {
    if (!gp.hasGameTest)
      throw new Error(`window.__GAME_TEST__ never appeared (capturing ${label})`);
    await gp.advanceTime(1000); // let the scene draw real content before the shot
    pngPath = path.join(outDir, "captures", `${label}.png`);
    mkdirSync(path.dirname(pngPath), { recursive: true });
    await gp.page.screenshot({ path: pngPath });
  } finally {
    await gp.close();
  }
  // Fail closed: promotion evidence must be VERIFIED evidence — an undecodable
  // capture aborts the pack (judgePngFile uses the bundled zero-dep decoder).
  const verdict = judgePngFile(pngPath);
  if (!verdict.ok) throw new Error(`${label} capture failed pixel-verdict: ${verdict.reason}`);
  return { pngPath: path.resolve(pngPath), verdict };
}

async function collectStateSamples({ playwright, url }) {
  const seededUrl = url.includes("?") ? `${url}&seed=42` : `${url}?seed=42`;
  const gp = await launchGameTestPage({ playwright, url: seededUrl });
  try {
    if (!gp.hasGameTest) throw new Error("window.__GAME_TEST__ never appeared (state samples)");
    const s0 = await gp.renderGameToText();
    await gp.advanceTime(2000);
    const s1 = await gp.renderGameToText();
    await gp.advanceTime(5000);
    const s2 = await gp.renderGameToText();
    return {
      seed: 42,
      samples: [
        { atMs: 0, ...s0 },
        { atMs: 2000, ...s1 },
        { atMs: 7000, ...s2 },
      ],
    };
  } finally {
    await gp.close();
  }
}

export async function generateRuntimeEvidence({ dir, outDir, build = true }) {
  const playwright = loadPlaywright(dir);
  if (build) {
    const b = buildDist(dir);
    if (!b.ok) throw new Error(`npm run build failed (exit ${b.exitCode}):\n${b.output}`);
  }
  const preview = await bootPreview(dir);
  if (!preview.ok) throw new Error(`npm run preview: ${preview.error}`);
  try {
    const stateSamples = await collectStateSamples({ playwright, url: preview.url });
    writeFileSync(
      path.join(outDir, "state-samples.json"),
      `${JSON.stringify(stateSamples, null, 2)}\n`,
    );
    const desktop = await captureAndVerdict({
      playwright,
      url: preview.url,
      viewport: null,
      label: "desktop",
      outDir,
    });
    const mobile = await captureAndVerdict({
      playwright,
      url: preview.url,
      viewport: MOBILE_VIEWPORT,
      label: "mobile",
      outDir,
    });
    return { stateSamples, desktop, mobile };
  } finally {
    await preview.stop();
  }
}

// ---- top-level orchestration ----

export async function generatePack({
  root,
  id,
  dirOverride,
  to,
  outOverride,
  build = true,
  force = false,
  now,
}) {
  if (!PROMOTE_ENGINES.includes(to))
    throw new Error(`unknown --to "${to}" (allowed: ${PROMOTE_ENGINES.join(", ")})`);
  const prototypeDir = resolvePrototypeDir({ root, id, dirOverride });
  const framework = resolveFramework({ root, id, prototypeDir });
  const outDir = outOverride ? path.resolve(outOverride) : defaultOutDir(prototypeDir);
  prepareOutDir(outDir, { force });

  copyBriefOrStub(prototypeDir, outDir);
  copyStyleCardIfPresent(prototypeDir, outDir);
  copyTuningVerbatim(prototypeDir, outDir);
  copyTestsReference(prototypeDir, outDir);
  buildAssetsSection({ root, prototypeDir, outDir });
  writeMechanicsSpecStub(outDir);
  writeAcceptanceCriteriaStub(outDir);
  writeReadme(outDir);
  await generateRuntimeEvidence({ dir: prototypeDir, outDir, build });

  const contents = listPackContents(outDir);
  const packJson = buildPackJson({
    prototypeId: id ?? path.basename(prototypeDir),
    framework,
    targetEngine: to,
    createdAt: (now ?? (() => new Date().toISOString()))(),
    contents,
    workspaceRoot: path.resolve(root),
    gitCommit: bestEffortGitCommit(root),
  });
  return { outDir, pack: writePackJsonAtomic(outDir, packJson) };
}

// ---- CLI ----

function usage() {
  console.error(
    "usage: node promotion-pack.mjs --id <prototypeId> --to godot|unity [--dir <abs>] [--no-build] [--out <abs>] [--force]\n" +
      "       node promotion-pack.mjs --stamp-approved --id <x> [--dir <abs>] [--out <abs>]\n" +
      "       node promotion-pack.mjs stamp-approved --id <x> [--dir <abs>] [--out <abs>]  (equivalent subcommand form)",
  );
}

const entry = process.argv[1];
if (entry && import.meta.url === pathToFileURL(entry).href) {
  (async () => {
    const argv = process.argv.slice(2);
    const args = parseFlags(argv, ["no-build", "force", "stamp-approved"]);
    const isStamp = argv[0] === "stamp-approved" || !!args["stamp-approved"];
    try {
      if (isStamp) {
        if (!args.id && !args.dir) {
          usage();
          process.exit(1);
          return;
        }
        const prototypeDir = resolvePrototypeDir({
          root: PROJECT_ROOT,
          id: args.id,
          dirOverride: args.dir,
        });
        const outDir = args.out ? path.resolve(args.out) : defaultOutDir(prototypeDir);
        const packJson = stampApproved(outDir);
        console.log(
          `[promotion-pack] approved=true approvedAt=${packJson.approvedAt} (${path.join(outDir, "pack.json")})`,
        );
        return;
      }
      if (!args.id || !args.to) {
        usage();
        process.exit(1);
        return;
      }
      const { outDir, pack } = await generatePack({
        root: PROJECT_ROOT,
        id: args.id,
        dirOverride: args.dir,
        to: args.to,
        outOverride: args.out,
        build: !args["no-build"],
        force: !!args.force,
      });
      console.log(`[promotion-pack] generated ${outDir}`);
      console.log(
        `[promotion-pack] ${pack.contents.length} files, framework=${pack.framework}, target=${pack.targetEngine}`,
      );
    } catch (e) {
      console.error(`[promotion-pack] ERROR: ${e.message}`);
      process.exit(1);
    }
  })();
}
