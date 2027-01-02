#!/usr/bin/env node
// The export CLI, one engine at a time: `sheet` builds the neutral sheet PNG + neutral JSON that every
// engine emitter reads; each engine name runs that engine's adapter over it. The page calls the same
// functions in-process (spec 8). The CLI is one writer: it passes the revision it read as If-Match.
// It works in the checkout of its cwd (art-write-root.mjs): that checkout's selection state and game.
// `aseprite` exports the character's sprite record (plan 2026-11-20 S4) instead of a store sheet, and
// every engine export is noted in that record's exports[] when the character has one.
import "./lib/script-run.mjs";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { cliTarget, resolveWritePath, targetForRoot } from "./art-write-root.mjs";
import { resolveGameRoot } from "./game-dir.mjs";
import { blit } from "./jen-frames-atlas.mjs";
import { repoRoot as repoRootFrom } from "./paths.mjs";
import { decodePng, encodePng } from "./png-codec.mjs";
import { RECORD_EMITTER_VERSION, recordPacking, toAsepriteJson } from "./sprite-record-emit.mjs";
import { bundlePaths, readSprite, saveSprite } from "./sprite-record-io.mjs";
import { EXPORT_ENGINES } from "./sprite-record-schema.mjs";
import { checkoutOf, sheetFiles, stateFor } from "./sprite-studio-checkout-state.mjs";
import { exportGodot } from "./sprite-studio-export-godot.mjs";
import { exportPhaser, prototypeRoot } from "./sprite-studio-export-phaser.mjs";
import { cleanSubpath } from "./sprite-studio-export-shared.mjs";
import { exportUnity } from "./sprite-studio-export-unity.mjs";
import { StoreError } from "./sprite-studio-ids.mjs";
import { storeRoot } from "./sprite-studio-paths.mjs";
import { buildSheet } from "./sprite-studio-sheet.mjs";
import { initStore, readCharacter } from "./sprite-studio-store-core.mjs";
import { recordExport, storeRepoRoot } from "./sprite-studio-take-provenance.mjs";

export const ENGINES = ["sheet", "godot", "unity", "phaser", "aseprite"];

export function parseExportArgs(argv) {
  const out = {};
  const options = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--character") out.characterId = argv[++i];
    else if (a === "--action") out.actionId = argv[++i];
    else if (a === "--engine") out.engine = argv[++i];
    else if (a === "--dest") out.dest = argv[++i];
    else if (a === "--repo") out.repo = argv[++i];
    else if (a === "--padding" || a === "--extrude") options[a.slice(2)] = Number(argv[++i]);
    else if (a === "--max-columns") options.maxColumns = Number(argv[++i]);
    else throw new StoreError("USAGE", `unknown flag: ${a}`);
  }
  if (!out.characterId || (!out.actionId && out.engine !== "aseprite"))
    throw new StoreError("USAGE", "--character and --action are required");
  if (!ENGINES.includes(out.engine))
    throw new StoreError("USAGE", `--engine must be one of ${ENGINES.join(" | ")}`);
  if (Object.keys(options).length) out.options = options;
  return out;
}

// Provenance: every png a runner wrote is registered as derived art, parented to its take's clip.
// recordExport never throws, so an export never fails over a registry write.
function registered(engine, args, baseDir, result) {
  const { root, repoRoot, characterId, target } = args;
  const files = result.files ?? [result.image];
  const repo = target?.root ?? repoRoot ?? storeRepoRoot(root);
  recordExport(root, { repoRoot: repo, characterId, engine, baseDir, files });
  if (!EXPORT_ENGINES.includes(engine) || !repo) return result;
  const abs = files.map((f) => (isAbsolute(f) ? f : join(baseDir, f)));
  const record = noteInRecord(target ?? targetForRoot(repo), characterId, engine, abs, args.now);
  return record ? { ...result, record } : result;
}

const sha256 = (buf) => createHash("sha256").update(buf).digest("hex");

/**
 * Notes an export in the character's sprite record, when the checkout holds one: an entry with the
 * same engine and paths is replaced, identical bytes change nothing. → { path, rev, changed } |
 * { error } | null (no record). Never throws: the export already happened.
 */
function noteInRecord(target, characterId, engine, absFiles, now) {
  let rel;
  try {
    rel = bundlePaths(target.root, characterId).json;
    readFileSync(join(target.root, rel));
  } catch {
    return null;
  }
  try {
    const { doc } = readSprite(target.root, rel);
    const files = absFiles.map((abs) => ({
      path: relative(target.root, abs).replaceAll("\\", "/"),
      sha256: sha256(readFileSync(abs)),
    }));
    const keyOf = (fs) => fs.map((f) => f.path).join("\n");
    const recipeHash = sha256(JSON.stringify({ engine, v: RECORD_EMITTER_VERSION, files }));
    const same = doc.exports.find((x) => x.engine === engine && keyOf(x.files) === keyOf(files));
    if (same?.recipeHash === recipeHash) return { path: rel, rev: doc.rev, changed: false };
    const at = typeof now === "function" ? now() : new Date().toISOString();
    doc.exports = [...doc.exports.filter((x) => x !== same), { engine, files, recipeHash, at }];
    const { path, rev, changed } = saveSprite(target, doc, new Map(), new Map(), {
      ifMatchRev: doc.rev,
    });
    return { path, rev, changed };
  } catch (e) {
    return { path: rel, error: String(e?.message ?? e) };
  }
}

/** The record's frame pool packed into one PNG plus its Aseprite JSON, in the record's checkout. */
function exportAseprite(target, characterId, dest) {
  const p = bundlePaths(target.root, characterId);
  const { doc, missing } = readSprite(target.root, p.json);
  if (missing.length)
    throw new StoreError("MISSING_FRAMES", `the sprite is missing frames: ${missing.join(", ")}`);
  const rel = dest == null ? `${p.dir}/aseprite` : cleanSubpath(dest);
  const packing = recordPacking(doc, `${characterId}.png`);
  const { w, h } = packing.size;
  const data = Buffer.alloc(w * h * 4);
  for (const [id, f] of Object.entries(doc.frames)) {
    const img = decodePng(readFileSync(join(p.abs, f.file)));
    const r = packing.rects[id];
    if (img.width !== r.w || img.height !== r.h)
      throw new StoreError(
        "BAD_SPRITE",
        `frame ${id} is ${img.width}x${img.height}, not ${r.w}x${r.h}`,
      );
    blit(data, w, img.data, img.width, img.height, r.x, r.y);
  }
  const files = [`${rel}/${characterId}.png`, `${rel}/${characterId}.json`];
  const bytes = [
    encodePng({ width: w, height: h, data }),
    `${JSON.stringify(toAsepriteJson(doc, packing), null, 2)}\n`,
  ];
  for (const [i, f] of files.entries()) {
    const abs = resolveWritePath(target, f);
    mkdirSync(dirname(abs), { recursive: true });
    writeFileSync(abs, bytes[i]);
  }
  return { files, states: doc.states.map((s) => s.name), frames: Object.keys(doc.frames).length };
}

// `target` (exportTarget: the cwd's checkout) chooses whose selection state is read and written and
// where engine files land (plan 2026-11-18 §9.6); without one, today's main state and repoRoot.
const ifMatchOf = ({ root, characterId, actionId, target }) =>
  stateFor(readCharacter(root, characterId), actionId, checkoutOf(root, target), root).ifMatch;
const homeOf = (args) => args.target?.root ?? args.repoRoot;

/** The export CLI's write target: the checkout of `cwd` (default: --repo, else the process cwd). */
export const exportTarget = ({ repoRoot, repo, cwd = process.cwd(), ...opts }) =>
  cliTarget({ cwd: repo ? repoRoot : cwd, home: repoRoot, ...opts });

export const RUNNERS = {
  sheet(args) {
    const { root, characterId, actionId, options, target } = args;
    const r = buildSheet(root, {
      characterId,
      actionId,
      options,
      ifMatchRev: ifMatchOf(args),
      target,
    });
    const files = sheetFiles(root, characterId, actionId, checkoutOf(root, target));
    return registered("sheet", args, null, { ...r, image: files.image, json: files.meta });
  },
  godot(args) {
    const { root, characterId, actionId, dest, target } = args;
    const gameRoot = resolveGameRoot(homeOf(args));
    const r = exportGodot(root, {
      characterId,
      actionId,
      gameRoot,
      dest,
      ifMatchRev: ifMatchOf(args),
      ...(target ? { writeTarget: target } : {}),
    });
    return registered("godot", args, gameRoot, r);
  },
  unity(args) {
    const { root, characterId, actionId, dest, target } = args;
    const gameRoot = resolveGameRoot(homeOf(args));
    const r = exportUnity(root, {
      characterId,
      actionId,
      gameRoot,
      dest,
      ifMatchRev: ifMatchOf(args),
      ...(target ? { writeTarget: target } : {}),
    });
    return registered("unity", args, gameRoot, r);
  },
  phaser(args) {
    const { root, characterId, actionId, dest, target } = args;
    const repoRoot = homeOf(args);
    const r = exportPhaser(root, {
      characterId,
      actionId,
      repoRoot,
      dest,
      ifMatchRev: ifMatchOf(args),
      ...(target ? { writeTarget: target } : {}),
    });
    return registered("phaser", args, prototypeRoot(resolve(repoRoot ?? "."), dest), r);
  },
  aseprite(args) {
    const target = args.target ?? targetForRoot(homeOf(args));
    const r = exportAseprite(target, args.characterId, args.dest);
    return registered("aseprite", args, target.root, r);
  },
};

const entry = process.argv[1];
if (entry && import.meta.url === pathToFileURL(entry).href) {
  try {
    const { repo, engine, ...args } = parseExportArgs(process.argv.slice(2));
    const repoRoot = repo ? resolve(repo) : repoRootFrom(import.meta.url);
    const root = storeRoot(repoRoot);
    initStore(root, { cwd: repoRoot }); // the git-ignore check runs in the repo we are exporting from
    const target = exportTarget({ repoRoot, repo });
    console.log(
      JSON.stringify(
        { ok: true, ...RUNNERS[engine]({ root, repoRoot, target, ...args }) },
        null,
        2,
      ),
    );
  } catch (e) {
    console.error(`[X] sprite-studio-export: ${e.message}`);
    console.error(
      `usage: node .playdreams/scripts/sprite-studio-export.mjs --character <id> --action <id (not for aseprite)> --engine <${ENGINES.join("|")}> [--dest <subpath>] [--padding N] [--extrude N] [--max-columns N] [--repo <root>]`,
    );
    process.exit(1);
  }
}
