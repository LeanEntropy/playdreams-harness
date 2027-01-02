// art-wired-cli — the CLI half of art-wired.mjs, split out for the 300-line cap. art-wired.mjs's
// entry guard delegates here: `import("./art-wired-cli.mjs").then((m) => m.runCli(process.argv.slice(2)))`.
// The library (evaluateArtWiring, judgeBinding, …) stays in art-wired.mjs and is imported back here.
import "./lib/script-run.mjs";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { binderFor } from "./art-scene-binding-select.mjs";
import { evaluateArtWiring, listReferenceArt, readFacts } from "./art-wired.mjs";
import { readFeatureId, stampFreshness, writeVerifyRecord } from "./feature-verify-record.mjs";
import { projectEngine, readConfig, readScopeState } from "./game-dir.mjs";
import { repoRoot as repoRootFrom } from "./paths.mjs";
import { NON_CLAIMS, readinessLines } from "./readiness-claims.mjs";
import { EngineUnknownError, resolvedReferenceAdapter } from "./reference-engine-adapter.mjs";
import { isReferenceProject } from "./scope-state-reference.mjs";
import { loadSlots } from "./slots.mjs";
// The CLI's exit code IS this gate's verdict — 0 pass / 1 fail — from the one contract.
import { EXIT } from "./verdict.mjs";

// The ENGINE whose scene binder art-wired reads. A REFERENCE project must resolve against the engine
// GATE (terra R4): resolvedReferenceAdapter throws (EngineUnknownError, naming /select-engine) unless
// the gate is resolved AND the config engine supported — never projectEngine's pre-seeded Godot
// fallback (game-dir.mjs), which would bind/audit a Godot layout under an unresolved or non-Godot
// build. A non-reference project keeps the legacy projectEngine resolution.
export function binderEngine({ cfg, state }) {
  if (isReferenceProject(state)) {
    resolvedReferenceAdapter({ cfg, state }); // throws unless the gate is resolved + engine supported
    return cfg?.engine;
  }
  return projectEngine(cfg, state);
}

// The refusal message when a binder reports scenes it could not parse (binary/unsupported
// serialization). Returns null when there is nothing to refuse, so the caller's exit path is trivial.
export function unsupportedRefusal(unsupported) {
  return unsupported?.length
    ? "[art-wired] ENGINE BINDING NOT CHECKED — unsupported (binary) serialization, cannot be " +
        `parsed for bindings: ${unsupported.join(", ")}`
    : null;
}

export async function runCli(argv) {
  const arg = (n, d) => {
    const i = argv.indexOf(`--${n}`);
    if (i === -1) return d;
    const v = argv[i + 1];
    if (v === undefined || v.startsWith("--")) {
      console.error(`--${n} needs a value`);
      process.exit(2);
    }
    return v;
  };
  const root = repoRootFrom(import.meta.url);
  const slotsPath = arg("slots");
  const provPath = arg("provenance");
  if (!slotsPath || !provPath) {
    console.error(
      "usage: art-wired.mjs --slots <slots.json> --provenance <art-provenance.json> " +
        "[--assets-root <dir>] [--reference-dir <dir>] [--record] [--json]",
    );
    process.exit(2);
  }
  let slots;
  let provenance;
  try {
    slots = loadSlots(path.resolve(slotsPath));
  } catch (e) {
    console.error(`[art-wired] cannot read slots: ${e.message}`);
    process.exit(2);
  }
  try {
    provenance = JSON.parse(readFileSync(path.resolve(provPath), "utf8"));
  } catch (e) {
    // FAIL CLOSED: an absent manifest is every slot unrecorded, never an all-clear.
    provenance = { slots: {} };
    console.error(
      `[art-wired] no readable provenance manifest (${e.message}) — every slot reads as unrecorded`,
    );
  }
  const assetsRoot = path.resolve(arg("assets-root", path.dirname(path.resolve(provPath))));
  const declaredFiles = [
    ...new Set(
      Object.values(provenance.slots ?? {})
        .map((r) => r?.file)
        .filter(Boolean),
    ),
  ];
  const facts0 = {};
  const refDir = arg("reference-dir");

  // The ENGINE half: read what the project's own scenes/scripts actually load.
  const projectDir = arg("project");
  let bindings = null;
  let sceneFiles = [];
  if (projectDir) {
    const root = path.resolve(projectDir);
    // The scene binder is chosen by ENGINE. An engine with no registered binder (Unity/Web today)
    // REFUSES here — "no binder" must never read as "binding checked, nothing wrong".
    let bind;
    let toFile;
    try {
      ({ bind, toFile } = binderFor(
        binderEngine({ cfg: readConfig("."), state: readScopeState(".") }),
      ));
    } catch (e) {
      if (e instanceof EngineUnknownError) {
        console.error(`[art-wired] ${e.message} — ENGINE BINDING NOT CHECKED`);
        process.exit(2);
      }
      throw e;
    }
    try {
      const res = bind(root);
      // A binary/unsupported serialized scene (real on Unity — see the fixture README) cannot be
      // parsed for bindings. It is UNVERIFIABLE, never "clean": refuse (exit 2) naming the files, so a
      // scene the binder could not read never reads as "binding checked, nothing wrong".
      const note = unsupportedRefusal(res.unsupported);
      if (note) {
        console.error(note);
        process.exit(2);
      }
      bindings = res.bindings;
      // Every file a scene loads must be judged too — that is what the player sees.
      sceneFiles = [
        ...new Set(Object.values(bindings).flatMap((b) => (b.resourcePaths ?? []).map(toFile))),
      ];
      Object.assign(
        facts0,
        readFacts(sceneFiles, { root }), // resolved against the PROJECT, not the manifest root
      );
    } catch (e) {
      console.error(`[art-wired] could not read the engine project at ${root}: ${e.message}`);
      process.exit(2);
    }
  }

  const v = evaluateArtWiring({
    slots,
    provenance,
    facts: { ...readFacts(declaredFiles, { root: assetsRoot }), ...facts0 },
    referenceAvailable: refDir ? listReferenceArt(path.resolve(refDir), readdirSync) : [],
    bindings,
  });

  if (argv.includes("--record")) {
    const rec = stampFreshness(
      {
        ok: v.ok,
        wired: v.wired,
        imageSlots: v.imageSlots,
        wiredFraction: v.wiredFraction,
        byRung: v.byRung,
        byReason: v.byReason,
        reason: v.reason,
        // THE NON-CLAIM TRAVELS WITH THE RESULT (plan §5.3). This gate answers "is the real asset
        // in the slot", never "does it look like the reference" — the second question belongs to
        // reference-compare.mjs, and readiness-claims.mjs refuses any artifact that conflates them.
        nonClaim: NON_CLAIMS.artWired,
      },
      { featureId: readFeatureId(root), root },
    );
    const w = writeVerifyRecord("artWired", rec, { root });
    if (!w.ok) console.error(`[art-wired] WARNING: could not record: ${w.error}`);
  }

  if (argv.includes("--json")) console.log(JSON.stringify(v, null, 2));
  else {
    console.log(readinessLines({ artWired: v.ok ? "PASS" : "FAIL" })[0]);
    console.log(`[art-wired] ${v.ok ? "[V]" : "[X]"} ${v.reason}`);
    for (const i of v.items.slice(0, 30))
      console.log(
        `  [X] ${i.slot}  ${i.reason}${i.file ? `  <- ${i.file}` : ""}\n      ${i.detail}`,
      );
    if (v.items.length > 30) console.log(`  ... and ${v.items.length - 30} more`);
  }
  process.exit(v.ok ? EXIT.pass : EXIT.fail);
}
