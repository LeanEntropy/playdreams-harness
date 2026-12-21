#!/usr/bin/env node
import "./lib/script-run.mjs";
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { emitBuildChunks } from "./figma/prefab/build-emit.mjs";
import { bgRenderList, planFigmaBuild } from "./figma/prefab/prefab-figma-plan.mjs";
import {
  buildFontIndex,
  buildSpriteIndex,
  categoryFor,
  DEFAULT_PAGE,
  findPackRoot,
  HELP,
  makeResolvers,
  UPLOAD_SH,
  usablePrefabs,
} from "./figma/prefab/prefab-io.mjs";
import { emitReorgChunks } from "./figma/prefab/reorg-emit.mjs";
import { prefabToComponent } from "./figma/prefab/unity-prefab-parse.mjs";
/**
 * jen-prefab-to-figma — DETERMINISTIC (no-LLM) Unity UI prefab -> Figma, driven
 * from the command line with only structure-only `use_figma` passthroughs. This
 * is Jen's TOKEN-CHEAP path for bringing an existing Unity prefab UI/art pack
 * (e.g. a Layer Lab GUI Pro set) INTO Figma as fully-layered, editable components
 * — instead of the model reconstructing each prefab through hundreds of Figma-MCP
 * calls, the CLI parses the prefabs, pre-composites each background to a flat PNG,
 * and emits self-contained `use_figma` scripts the agent forwards VERBATIM (one
 * structure-only passthrough per <44KB chunk). Image bytes NEVER touch the model
 * (uploaded via `upload_assets` URLs — see jen-prefab-to-figma-upload.mjs).
 *
 * FULL LAYERS: each component is an image "bg" layer (the composited 9-slice/tint
 * sprite background) plus LIVE, editable Figma TEXT layers — never a flat
 * screenshot of the screen. Nothing about the text is baked. --reorg emits
 * reorg_1..M.js that arrange the existing components into titled sections.
 *
 * The heavy lifting lives in pure, golden-tested modules under ./figma/prefab/;
 * this file is the thin I/O shell (disk scan via ./figma/prefab/prefab-io.mjs,
 * python invocation, emitter wiring).
 *
 * Usage:
 *   node .playdreams/scripts/jen-prefab-to-figma.mjs <prefab-dir...> --emit-figma
 *        [--reorg] [--file <key>] [--page <name>] [--only a,b | --only-file f.txt]
 *        [--pack <packRoot>] [--out <dir>] [--no-composite] [--bundle] [--help]
 *
 * Prereqs: Node >=18, Python 3 + Pillow (only for the compositor pixel stage), and
 * the Figma MCP (`use_figma` + `upload_assets`) for the create/upload steps. No
 * Figma token is used by this tool itself — the MCP owns Figma auth.
 */
import { execFileSync } from "./lib/env-child.mjs";
import { loadEnvOrExit } from "./lib/env-layers.mjs";

const TOOL_DIR = dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1"));

function parseArgs(argv) {
  const out = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith("--")) {
      const k = a.slice(2);
      const next = argv[i + 1];
      if (next === undefined || next.startsWith("--")) out[k] = true;
      else {
        out[k] = next;
        i++;
      }
    } else out._.push(a);
  }
  return out;
}

export function run(opts = {}) {
  const prefabDirs = (opts._ || []).map((d) => resolve(d));
  if (prefabDirs.length === 0) throw new Error("no <prefab-dir> given (see --help)");
  const outDir = resolve(opts.out || "./prefab-figma-out");
  const packRoot = opts.pack ? resolve(opts.pack) : findPackRoot(prefabDirs[0]);
  const doComposite = !opts["no-composite"];
  const doBundle = !!opts.bundle;
  const doEmitFigma = !!opts["emit-figma"];
  const doReorg = !!opts.reorg;
  const fileKey = typeof opts.file === "string" ? opts.file : null;
  const page = typeof opts.page === "string" ? opts.page : DEFAULT_PAGE;
  const onlyNames = [];
  if (typeof opts.only === "string")
    onlyNames.push(
      ...opts.only
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean),
    );
  if (typeof opts["only-file"] === "string")
    onlyNames.push(
      ...readFileSync(resolve(opts["only-file"]), "utf8")
        .split(/\r?\n/)
        .map((s) => s.trim())
        .filter(Boolean),
    );
  const only = onlyNames.length ? new Set(onlyNames) : null;

  console.log(`[jen-prefab-to-figma] pack root: ${packRoot}`);
  const spriteIndex = buildSpriteIndex(packRoot);
  const fontIndex = buildFontIndex(packRoot);
  console.log(`[jen-prefab-to-figma] indexed ${spriteIndex.size} sprites, ${fontIndex.size} fonts`);

  mkdirSync(outDir, { recursive: true });
  const spritesDir = join(outDir, "sprites"); // source sprites (compositor inputs)
  mkdirSync(spritesDir, { recursive: true });

  const { resolveSprite, resolveFont } = makeResolvers(spriteIndex, fontIndex, spritesDir);

  const components = [];
  const allWarnings = [];
  const degenerate = [];
  let prefabCount = 0;
  for (const dir of prefabDirs) {
    const category = categoryFor(dir);
    for (const prefab of usablePrefabs(dir)) {
      if (only && !only.has(basename(prefab, ".prefab"))) continue;
      prefabCount++;
      const text = readFileSync(prefab, "utf8");
      const { component, warnings } = prefabToComponent(text, {
        category,
        resolveSprite,
        resolveFont,
      });
      if (!component) {
        allWarnings.push(`${basename(prefab)}: ${warnings.join("; ")}`);
        continue;
      }
      components.push(component);
      for (const w of warnings) allWarnings.push(`${component.name}: ${w}`);
      if (component.degenerate)
        degenerate.push(`${component.name} ${JSON.stringify(component.degenerate)}`);
    }
  }

  const spec = {
    pack: "Layer Lab — GUI Pro Super Casual",
    generatedBy: "jen-prefab-to-figma.mjs",
    fonts: ["Sen", "Cairo"],
    note: "Rects are absolute in each component frame, origin top-left, y-down, px. 'sliced' = 9-slice the bg PNG. Text layers are LIVE in Figma (not baked).",
    components,
  };
  const specPath = join(outDir, "spec.json");
  writeFileSync(specPath, `${JSON.stringify(spec, null, 1)}\n`);
  console.log(
    `[jen-prefab-to-figma] parsed ${components.length}/${prefabCount} prefabs -> ${specPath}`,
  );
  const totalLayers = components.reduce((n, c) => n + c.layers.length, 0);
  console.log(
    `[jen-prefab-to-figma] layers: ${totalLayers}; bg to render: ${bgRenderList(components).length}; degenerate: ${degenerate.length}`,
  );

  const plan = planFigmaBuild(components, { page, maxRowW: Number(opts["max-row-width"]) || 4000 });
  const planPath = join(outDir, "plan.json");
  writeFileSync(planPath, `${JSON.stringify(plan, null, 1)}\n`);
  console.log(
    `[jen-prefab-to-figma] wrote ${planPath} (${plan.frames.length} frames, page "${page}")`,
  );

  // --- Composite the backgrounds (render/<name>.png) -------------------------
  let composited = false;
  if (doComposite) {
    const py = join(TOOL_DIR, "figma", "prefab", "compositor", "composite.py");
    const python = process.env.PYTHON || "python";
    console.log(`[jen-prefab-to-figma] compositing: ${python} ${py} --dir ${outDir}`);
    try {
      const outp = execFileSync(python, [py, "--dir", outDir], { encoding: "utf8" });
      process.stdout.write(outp);
      composited = true;
    } catch (e) {
      console.error(
        `[jen-prefab-to-figma] [warn] compositor failed (${e.message}). spec/plan/scripts are still valid; re-run with Pillow installed.`,
      );
    }
  }

  // --- --emit-figma: figma-build/ (build_*.js + upload-manifest.json + upload.sh) --
  const buildFiles = [];
  const reorgFiles = [];
  let figmaBuildDir = null;
  if (doEmitFigma || doReorg) {
    figmaBuildDir = join(outDir, "figma-build");
    mkdirSync(figmaBuildDir, { recursive: true });
  }
  if (doEmitFigma) {
    const chunks = emitBuildChunks(plan, { page });
    chunks.forEach((c, i) => {
      const p = join(figmaBuildDir, `build_${i + 1}.js`);
      writeFileSync(p, c.js);
      buildFiles.push(p);
      console.log(
        `[jen-prefab-to-figma] wrote ${p} (${c.names.length} frames, ${c.js.length} chars)`,
      );
    });

    // upload-manifest.json: name -> background PNG (in render/), + fileKey + page.
    const entries = bgRenderList(components).map((png) => ({
      name: png.replace(/\.png$/, ""),
      bg: png,
    }));
    // renderDir is relative to figma-build/ (where this manifest lives) -> ../render
    const manifest = {
      schema: "prefab-to-figma.upload-manifest.v1",
      fileKey,
      page,
      renderDir: "../render",
      entries,
    };
    const manifestPath = join(figmaBuildDir, "upload-manifest.json");
    writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 1)}\n`);
    console.log(
      `[jen-prefab-to-figma] wrote ${manifestPath} (${entries.length} entries${fileKey ? `, file ${fileKey}` : " — pass --file to stamp the key"})`,
    );

    // upload.sh: reads a name->uploadURL JSON on stdin, curls each render/<bg> to its URL.
    writeFileSync(join(figmaBuildDir, "upload.sh"), UPLOAD_SH);
    console.log(`[jen-prefab-to-figma] wrote ${join(figmaBuildDir, "upload.sh")}`);
  }

  // --- --reorg: reorg_*.js (arrange existing components into titled sections) ---
  if (doReorg) {
    const comps = components.map((c) => ({
      name: c.name,
      category: c.category,
      w: c.size[0],
      h: c.size[1],
    }));
    const rchunks = emitReorgChunks(comps, { page });
    rchunks.forEach((c, i) => {
      const p = join(figmaBuildDir, `reorg_${i + 1}.js`);
      writeFileSync(p, c.js);
      reorgFiles.push(p);
      console.log(
        `[jen-prefab-to-figma] wrote ${p} (${c.names.length} moves, ${c.js.length} chars)`,
      );
    });
  }

  // --- Optional base64 bundle.json for the OPTIONAL file-picker plugin fallback ---
  let bundlePath = null;
  if (doBundle && composited) {
    const renderDir = join(outDir, "render");
    const images = {};
    let bytes = 0;
    for (const f of readdirSync(renderDir)
      .filter((f) => f.endsWith(".png"))
      .sort()) {
      const buf = readFileSync(join(renderDir, f));
      images[f] = buf.toString("base64");
      bytes += buf.length;
    }
    const bundle = { schema: "prefab-to-figma.bundle.v1", plan, images };
    bundlePath = join(outDir, "bundle.json");
    writeFileSync(bundlePath, JSON.stringify(bundle));
    console.log(
      `[jen-prefab-to-figma] wrote ${bundlePath} (${Object.keys(images).length} images, ${(bytes / 1048576).toFixed(2)} MB raw)`,
    );
  } else if (doBundle) {
    console.log(`[jen-prefab-to-figma] --bundle skipped (no composite).`);
  }

  if (!doEmitFigma && !doReorg)
    console.log(
      `[jen-prefab-to-figma] (spec/plan/render only — pass --emit-figma to write the use_figma scripts)`,
    );

  if (allWarnings.length) {
    console.log(`[jen-prefab-to-figma] ${allWarnings.length} warning(s):`);
    for (const w of allWarnings.slice(0, 40)) console.log(`  - ${w}`);
    if (allWarnings.length > 40) console.log(`  ... +${allWarnings.length - 40} more`);
  }
  if (degenerate.length) {
    console.log(`[jen-prefab-to-figma] fixed-size overrides applied:`);
    for (const d of degenerate) console.log(`  - ${d}`);
  }
  return {
    outDir,
    specPath,
    planPath,
    figmaBuildDir,
    buildFiles,
    reorgFiles,
    bundlePath,
    components,
    warnings: allWarnings,
  };
}

const entry = process.argv[1];
if (entry && import.meta.url === pathToFileURL(entry).href) {
  loadEnvOrExit(process.cwd());
  const args = parseArgs(process.argv.slice(2));
  if (args.help || args._.length === 0) {
    console.log(HELP);
    process.exit(args.help ? 0 : 1);
  }
  try {
    run(args);
  } catch (err) {
    console.error(`[jen-prefab-to-figma] ${err.message}`);
    process.exit(1);
  }
}
