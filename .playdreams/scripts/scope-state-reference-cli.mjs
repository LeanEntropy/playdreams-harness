// THE REFERENCE-LANE VERBS of the scope-state CLI (/start-from-reference): the intake stamp and
// the footage-corpus ledger. Split out of scope-state-cli.mjs, which had grown past the 300-line
// ceiling — one cohesive family, one file, no behaviour change: the caller still owns the argv
// parser, the loader and the writer, and passes them in, so there is exactly one of each.
import {
  addReferenceClip,
  migrateReferenceClips,
  referenceClips,
  stampReferenceClipSpans,
  stampReferenceIntake,
} from "./scope-state-reference.mjs";

/** Handle one reference-lane subcommand. Returns false when `argv` is not one of them. */
export async function runReferenceCli(argv, { flag, needState, saveState }) {
  if (argv[0] === "stamp-reference-intake") {
    // The THIRD intake route's ledger stamp (/start-from-reference). Deliberately
    // fail-closed: `--status validated` THROWS unless a title exists, the user
    // validated at least one footage span, and the capability matrix carries no
    // load-bearing unknown. The check is code, not a reminder — an agent cannot
    // stamp a complete-looking intake over an unknown it never resolved.
    const { CAPABILITY_MATRIX, readJsonSafe } = await import("./paths.mjs");
    const list = (n) =>
      (flag(n) ?? "")
        .split(",")
        .map((x) => x.trim())
        .filter(Boolean);
    const status = flag("status") ?? "in-progress";
    const matrixPath = flag("matrix") ?? CAPABILITY_MATRIX;
    const matrix = status === "validated" ? readJsonSafe(matrixPath, null) : null;
    if (status === "validated" && !matrix) {
      console.error(
        `[scope] no capability matrix at ${matrixPath} — run capability-matrix.mjs first`,
      );
      process.exit(2);
    }
    try {
      const next = stampReferenceIntake(needState(), {
        status,
        title: flag("title"),
        developer: flag("developer"),
        storeIdentity: flag("store-id")
          ? { trackId: flag("store-id"), storefront: "apple" }
          : undefined,
        referenceLinks: list("links"),
        video: flag("video"),
        spans: list("spans").length ? list("spans") : undefined,
        matrix,
        refusal: flag("refusal"),
      });
      saveState(next);
      const r = next.referenceIntake;
      console.log(
        `[scope] reference intake: ${r.status}${r.title ? ` (${r.title})` : ""} spans=${r.spans.length} matrix=${r.matrix?.completeness ?? "n/a"}`,
      );
    } catch (e) {
      console.error(`[scope] ${e.message}`);
      process.exit(2);
    }
  } else if (argv[0] === "add-reference-clip") {
    // ONE clip of the footage corpus. An integrity witness (--sha256, or --bytes + --mtime) is
    // REQUIRED by normalizeClip: without it the ledger records a path, and a swapped file at that
    // path keeps reading as the footage every measurement was taken from.
    const num = (n) => (flag(n) === undefined ? undefined : Number(flag(n)));
    try {
      const next = addReferenceClip(needState(), {
        id: flag("id"),
        source: flag("source"),
        sha256: flag("sha256"),
        bytes: num("bytes"),
        mtimeMs: num("mtime"),
        extraction: flag("extraction"),
        fps: num("fps"),
        width: num("width"),
        height: num("height"),
        frameCount: num("frames"),
        analysis: flag("analysis"),
      });
      saveState(next);
      console.log(
        `[scope] reference clip ${flag("id")}: recorded (${referenceClips(next).length} clip(s) in the corpus)`,
      );
    } catch (e) {
      console.error(`[scope] ${e.message}`);
      process.exit(2);
    }
  } else if (argv[0] === "list-reference-clips") {
    const clips = referenceClips(needState());
    if (!clips.length)
      console.log("[scope] no reference clips — this project did not start from footage");
    for (const c of clips)
      console.log(
        `[scope] ${c.id}${c.derivedFromLegacyVideo ? " (synthesized from the legacy `video` field)" : ""} | ${c.extraction ?? "no extraction"} | ${c.frameCount ?? "?"} frames | spans: ${c.spans?.join(", ") || "(none)"} | ${c.source}`,
      );
  } else if (argv[0] === "stamp-reference-clip-spans") {
    const ids = (flag("spans") ?? "")
      .split(",")
      .map((x) => x.trim())
      .filter(Boolean);
    try {
      const next = stampReferenceClipSpans(needState(), flag("clip"), ids);
      saveState(next);
      console.log(`[scope] clip ${flag("clip")}: spans ${ids.join(", ")}`);
    } catch (e) {
      console.error(`[scope] ${e.message}`);
      process.exit(2);
    }
  } else if (argv[0] === "migrate-reference-clips") {
    // Promotes the design that already works: extractions.json is the deterministic clip registry
    // this project proved out, and the ledger is made to REFERENCE it rather than grow a parallel
    // scheme. Idempotent; the legacy `video` field is preserved, never rewritten away.
    const { EXTRACTIONS_REGISTRY, readJsonSafe } = await import("./paths.mjs");
    const path = flag("extractions") ?? EXTRACTIONS_REGISTRY;
    const reg = readJsonSafe(path, null);
    if (!reg) {
      console.error(`[scope] no extraction registry at ${path} — run footage-sweep.mjs first`);
      process.exit(2);
    }
    const before = referenceClips(needState()).length;
    let next = migrateReferenceClips(needState(), reg);
    // Point each clip at its analysis when one exists at the per-clip canonical path. Existence is
    // CHECKED, never assumed: three of this project's clips have no analysis, and a ledger that
    // claimed otherwise would be the same defect one file over.
    const { existsSync } = await import("node:fs");
    const { referenceAnalysisPath } = await import("./paths.mjs");
    for (const c of next.referenceIntake.clips) {
      const a = referenceAnalysisPath(c.id);
      if (existsSync(a)) next = addReferenceClip(next, { ...c, analysis: a });
    }
    saveState(next);
    console.log(
      `[scope] reference corpus: ${before} -> ${next.referenceIntake.clips.length} clip(s); video preserved as ${next.referenceIntake.video}`,
    );
  } else return false;
  return true;
}
