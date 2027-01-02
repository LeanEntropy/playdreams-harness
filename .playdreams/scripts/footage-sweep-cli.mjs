// footage-sweep-cli — the CLI driver for footage-sweep.mjs, split out for the 300-line cap.
// footage-sweep.mjs's entry guard delegates here; the sweep/verify library stays there and is
// imported back. `main(argv)` parses the command line and runs the sweep, verify or list operation.

import {
  listExtractions,
  sweepClip,
  unknownFlags,
  verifyCitedVerdict,
  verifyExtraction,
} from "./footage-sweep.mjs";
import { framePeriodProblem } from "./footage-sweep-rate.mjs";
import { EXTRACTIONS_REGISTRY } from "./paths.mjs";
import { report } from "./verdict.mjs";

const USAGE = `usage:
  node footage-sweep.mjs --video <path> --clip-id clip-01 [--fps 30|native]
                         [--width native|360] [--spans 0:12.4,30:41.2]
                         --out-dir <dir> [--registry <path>]
  node footage-sweep.mjs --verify "<extraction-name>" [--registry <path>]
  node footage-sweep.mjs --verify-cited [--measurements <path>] [--registry <path>]
  node footage-sweep.mjs --list [--registry <path>]
  node footage-sweep.mjs --help

Extracts frames named "<clip-id>__<slug>__f_#####.png" — the clip id and
extraction slug are baked into every filename so a bare f_#### can never be
written. Writes extraction-manifest.json into --out-dir AND registers the same
manifest centrally at .playdreams/var/reference/extractions.json, keyed by a
NAME derived deterministically from clip id, width and fps — two identical
sweeps produce the same name, two different sweeps cannot collide. --fps
defaults to "native" (the clip's measured avg_frame_rate, NOT the container's
nominal r_frame_rate — this project's clips are VFR and the two differ by
~1.2%). --registry redirects that central registration to a per-read registry
and applies to every operation here; omitted, it is the reference lane's
.playdreams/var/reference/extractions.json exactly as before. Unrecognised
flags exit nonzero rather than being silently ignored.`;

export async function main(argv) {
  const flag = (n) => {
    const i = argv.indexOf(`--${n}`);
    return i >= 0 ? argv[i + 1] : undefined;
  };
  const die = (msg, code = 2) => {
    console.error(`[X] ${msg}\n\n${USAGE}`);
    process.exit(code);
  };
  if (argv[0] === "--help" || argv[0] === "-h" || argv.length === 0) {
    console.log(USAGE);
    process.exit(0);
  }
  const stray = unknownFlags(argv);
  if (stray.length) die(`unrecognised flag(s): ${stray.join(" ")}`);

  // Resolved ONCE and threaded through every operation below — a registry that applied to the
  // sweep but not to --list/--verify would answer questions about a different file than it wrote.
  const registryPath = flag("registry") ?? EXTRACTIONS_REGISTRY;

  if (argv.includes("--list")) {
    const reg = listExtractions(registryPath);
    const names = Object.keys(reg);
    if (!names.length) {
      console.log("no extractions registered yet");
      process.exit(0);
    }
    for (const name of names) {
      const m = reg[name];
      console.log(
        `${name}\n  clip=${m.clipId} frames=${m.frameCount} fpsExtraction=${m.fpsExtraction} outDir=${m.outDir} createdAtUtc=${m.createdAtUtc}`,
      );
    }
    process.exit(0);
  }

  if (argv.includes("--verify-cited")) {
    const mpath = flag("measurements") ?? ".playdreams/var/reference/measurements.json";
    process.exit(report("footage-sweep", verifyCitedVerdict(mpath, { registryPath })));
  }

  const verifyName = flag("verify");
  if (verifyName !== undefined) {
    const r = verifyExtraction(verifyName, { registryPath });
    if (r.ok) {
      console.log(
        `[V] "${r.extraction}" verified: ${r.frameCount} frames on disk, source sha256 matches`,
      );
      process.exit(0);
    }
    console.error(`[X] "${verifyName}" FAILED verification: ${r.reason}`);
    process.exit(1);
  }

  for (const required of ["video", "clip-id", "out-dir"])
    if (!flag(required)) die(`--${required} is required`);

  try {
    const { manifest, manifestPath } = await sweepClip({
      video: flag("video"),
      clipId: flag("clip-id"),
      fpsArg: flag("fps"),
      widthArg: flag("width"),
      spansArg: flag("spans"),
      outDir: flag("out-dir"),
      log: (line) => console.error(`[V] ${line}`),
      registryPath,
    });
    console.log(
      `[V] "${manifest.extraction}": ${manifest.frameCount} frames, ${manifest.fpsExtraction}fps, ${manifest.width}x${manifest.height}`,
    );
    console.log(`    manifest: ${manifestPath}`);
    console.log(`    registry: ${registryPath}`);
    // The frame period is what a motion/timing claim from this sweep would rest on — printed always,
    // and refused when it is coarser than the declared --min-event-ms floor.
    const minEventMs = flag("min-event-ms");
    console.log(`    frame period: ${(1000 / Number(manifest.fpsExtraction)).toFixed(1)} ms/frame`);
    const rate = framePeriodProblem({
      fps: manifest.fpsExtraction,
      minEventMs: minEventMs == null ? null : Number(minEventMs),
    });
    if (rate) {
      console.error(`[X] ${rate}`);
      process.exit(1);
    }
    process.exit(0);
  } catch (err) {
    die(err.message, 1);
  }
}
