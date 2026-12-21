#!/usr/bin/env node
// art-plate-alpha-run — disk and argv for art-plate-alpha.mjs.
//
//   node .playdreams/scripts/art-plate-alpha-run.mjs \
//        --plate <plate.png> --mask <plate.coverage.png> \
//        --sidecar <plate.json> --exposure <plate-exposure.json>
//
// Rewrites the plate IN PLACE under the corroborated-only alpha policy, after
// preserving the baked version beside it under a name nobody can mistake for an
// asset. Same split as art-plate.mjs / art-plate-run.mjs: the judgement is pure and
// unit-tested next door, this file is argv, decode and write.
import "./lib/script-run.mjs";
import { copyFileSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import {
  applyCorroboratedAlpha,
  classesFromMask,
  classifyHoles,
  expandExposure,
  HOLE_MAP_COLOURS,
  holeMap,
  KEPT_CLASS,
  promoteCorroborated,
} from "./art-plate-alpha.mjs";
import { decodePng, encodePng } from "./png-codec.mjs";

export function parseArgs(argv) {
  const out = { minFrames: 1 };
  const known = ["plate", "mask", "sidecar", "exposure", "minFrames"];
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (!a.startsWith("--")) throw new Error(`unexpected argument ${a}`);
    const k = a.slice(2);
    if (!known.includes(k)) throw new Error(`unknown flag --${k}`);
    const v = argv[i + 1];
    if (v === undefined || v.startsWith("--")) throw new Error(`--${k} needs a value`);
    i += 1;
    out[k] = k === "minFrames" ? Number(v) : v;
  }
  for (const k of ["plate", "mask", "sidecar", "exposure"]) {
    if (out[k] === undefined) throw new Error(`need --${k}`);
  }
  return out;
}

export function run(argv) {
  const args = parseArgs(argv);
  const platePath = resolve(args.plate);
  const dir = dirname(platePath);
  const plate = decodePng(readFileSync(platePath));
  const mask = decodePng(readFileSync(resolve(args.mask)));
  const { width, height } = plate;
  const pixels = width * height;
  const classes = classesFromMask(mask.data, pixels);
  const exp = JSON.parse(readFileSync(resolve(args.exposure), "utf8"));
  const exposure = expandExposure(exp.indices, exp.counts, pixels);
  const sidecar = JSON.parse(readFileSync(resolve(args.sidecar), "utf8"));
  const label = sidecar.label;

  // Keep the baked version, under a name nobody can mistake for an asset.
  const rawName = `${label}.raw-median.png`;
  copyFileSync(platePath, join(dir, rawName));
  writeFileSync(
    join(dir, `${label}.raw-median.json`),
    `${JSON.stringify(
      {
        schemaVersion: 1,
        label: `${label}.raw-median`,
        status: "DIAGNOSTIC ONLY — NOT AN ASSET",
        supersededBy: `${label}.png`,
        why:
          "every decided pixel is baked opaque here, including the ones reached only by the "
          + "darker-candidate tie-break. A temporal median cannot reject a STATIC occluder, so "
          + "HUD, tray, mascot, wordmark and button furniture is present in this image as if it "
          + "were backdrop. Useful for inspecting what the reconstruction saw; never ship it.",
        rights: sidecar.rights,
      },
      null,
      2,
    )}\n`,
  );

  const { data, opaque } = applyCorroboratedAlpha(plate.data, classes);
  writeFileSync(platePath, encodePng({ width, height, data }));
  const holes = classifyHoles(classes, exposure, width, height, { minFrames: args.minFrames });
  const mapName = `${label}.holes.png`;
  writeFileSync(
    join(dir, mapName),
    encodePng({ width, height, data: holeMap(classes, exposure, args.minFrames) }),
  );
  writeFileSync(
    resolve(args.sidecar),
    `${JSON.stringify(
      promoteCorroborated(sidecar, {
        holes: {
          ...holes,
          map: mapName,
          mapColours: HOLE_MAP_COLOURS,
          measuredBy: {
            method: exp.method,
            sampledFps: exp.sampledFps,
            framesSampled: exp.framesSampled,
            matchTol: exp.matchTol,
          },
        },
        diagnosticSiblings: [rawName, `${label}.raw-median.json`],
        note:
          `${opaque} of ${pixels} pixels are opaque; every other pixel is transparent because `
          + "two independent screen states did not corroborate it. Transparent means unknown — "
          + "nothing here is inpainted, mirrored or blurred.",
      }),
      null,
      2,
    )}\n`,
  );
  process.stdout.write(
    `${label}: real ${(sidecar.coverage.corroboratedFraction * 100).toFixed(2)}% `
      + `(${opaque}/${pixels} opaque), holes static-occluded ${holes.counts["static-occluded"]} / `
      + `undersampled ${holes.counts.undersampled}\n${platePath}\n`,
  );
  return 0;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  try {
    process.exitCode = run(process.argv.slice(2));
  } catch (err) {
    process.stderr.write(`art-plate-alpha: ${err.message}\n`);
    process.exitCode = 1;
  }
}
