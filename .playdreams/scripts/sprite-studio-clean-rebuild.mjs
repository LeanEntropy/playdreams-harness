// The re-clean's two building blocks, shared by main's reclean (sprite-studio-reclean.mjs) and a
// linked checkout's (sprite-studio-clean-sets.mjs): the contained raw decode and the staged clean-set
// build. Split out of sprite-studio-reclean.mjs unchanged, plus the `cleanDir` / `defer` option.
import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, rmSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { listFrames } from "./jen-frames-ffmpeg.mjs";
import { decodePng } from "./png-codec.mjs";
import { cleanWindowed } from "./sprite-studio-clean-windowed.mjs";
import { assertContained, StoreError } from "./sprite-studio-ids.mjs";
import { paths } from "./sprite-studio-paths.mjs";
import { placeDirectory } from "./sprite-studio-place.mjs";

// A decode that CONTAINS the raw read path, then keeps three faults DISTINCT: a stored *.png symlink
// pointing outside the store is PATH_ESCAPE (before any read); a file that cannot be READ (missing,
// permissions) is RAW_READ_FAILED; and only an actual PNG-decode failure of readable bytes is
// BAD_RAW. Splitting the read from the decode is what keeps "the file could not be read" and "the
// pixels are corrupt" from collapsing into one code — and BAD_RAW never absorbs an output/encode
// fault either (those become CLEAN_WRITE_FAILED). Exported so the split is unit-testable directly.
export function containedDecode(root, takeId) {
  return (rawPath) => {
    const safe = assertContained(root, rawPath);
    let bytes;
    try {
      bytes = readFileSync(safe);
    } catch {
      throw new StoreError(
        "RAW_READ_FAILED",
        `a kept raw frame for take "${takeId}" could not be read`,
      );
    }
    let png;
    try {
      png = decodePng(bytes);
    } catch {
      throw new StoreError("BAD_RAW", `a kept raw frame for take "${takeId}" could not be decoded`);
    }
    return { data: png.data, width: png.width, height: png.height, path: safe };
  };
}

// Build the new clean set in a contained staging sibling of cleanDir, then atomically swap it in.
// Returns the frame count. Any failure BEFORE the swap leaves cleanDir untouched. Coded faults from
// the decode/containment side (RAW_READ_FAILED, BAD_RAW, PATH_ESCAPE) keep their codes; every other
// failure — a write, encode, copy or rename — is CLEAN_WRITE_FAILED, distinct from raw corruption.
// `cleanDir` (a checkout's clean set) and `defer` (place it after the commit's liveness check, the
// staging removed by the caller's cleanup) serve a linked checkout's reclean; main passes neither.
export function rebuildCleanSet(
  root,
  ids,
  takeId,
  cleaner,
  { clean = cleanWindowed, place = placeDirectory } = {},
  { cleanDir: dirIn, defer } = {},
) {
  const p = paths(root);
  const cleanDir = assertContained(root, dirIn ?? p.frameSetDir(...ids, "clean"));
  const staging = assertContained(
    root,
    join(dirname(cleanDir), `.clean.reclean-${randomUUID().slice(0, 8)}`),
  );
  const rawPaths = listFrames(p.frameSetDir(...ids, "raw"));
  const failed = (e) => {
    if (e instanceof StoreError || e?.code === "PLACE_UNRECOVERED") return e;
    return new StoreError(
      "CLEAN_WRITE_FAILED",
      `the re-clean could not write a new clean set for take "${takeId}"`,
    );
  };
  const cleanup = () =>
    rmSync(staging, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  mkdirSync(staging, { recursive: true });
  try {
    const { cleanCount } = clean(rawPaths, {
      decode: containedDecode(root, takeId),
      outDir: staging,
      options: cleaner,
      // Every GENERATED clean destination is contained too, symmetric with the read side: a write
      // whose path resolves outside the store is refused before a byte lands.
      assertDest: (dest) => assertContained(root, dest),
    });
    const run = () => {
      try {
        place({
          target: cleanDir,
          files: listFrames(staging).map((f) => ({ from: f, name: basename(f) })),
          validate: (dir) => {
            if (listFrames(dir).length !== cleanCount)
              throw new StoreError("CLEAN_WRITE_FAILED", "the staged clean set is incomplete");
          },
        });
      } catch (e) {
        throw failed(e);
      }
    };
    if (defer) defer({ run, cleanup });
    else run();
    return cleanCount;
  } catch (e) {
    throw failed(e);
  } finally {
    if (!defer) cleanup();
  }
}
