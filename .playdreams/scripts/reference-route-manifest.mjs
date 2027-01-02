// reference-route-manifest — the declarative verifier MANIFEST and its companion constants,
// split out of reference-route.mjs (300-line cap). The runner in reference-route.mjs imports
// and re-exports every symbol here, so its importers and tests are unchanged.
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { citedExtractions } from "./footage-sweep.mjs";
import { repoRoot } from "./paths.mjs";
import { loadWitnesses, WITNESS_FILE } from "./play-witness.mjs";
import { producersFor } from "./reference-engine-adapter.mjs";
// The measurement CLI's exit codes are IMPORTED, never restated. A row below renders one of them as
// UNVERIFIED and every other one as a failure, so a literal `2` here would be a second copy of that
// protocol — and the copy that drifts is the one that renames a state without renaming its meaning.
import { EXIT as MEASUREMENTS_EXIT } from "./reference-measurements.mjs";
import { REACH_MARKER } from "./reference-vocabulary.mjs";
import { EXIT as COMPARE_EXIT } from "./verdict.mjs";

export const SCHEMA_VERSION = 1;

// ── WHAT AN UNVERIFIED ENTRY IS ABOUT ────────────────────────────────────────
// Two states wear the same word and they are not the same question, so each entry says which.
//
//   cannot-judge         this check cannot answer its question about THIS build — it is calibrated
//                        for another dimension, or nothing in this route ever asked it. No work by
//                        this project changes that.
//   unresolved-findings  the check RAN, found live violations, and the rule that found them is not
//                        enforced on this document. The project can clear it by fixing them.
//   agent-mediated       the check RAN and judged real pixels, but the ENGINE's capture path is
//                        agent-driven (Unity's editor MCP), so no runner pinned the pixels'
//                        resolution/timing/revision. Acknowledgeable like cannot-judge — permanent
//                        for the engine, nothing the project can fix — never a pass, never a finding.
//
// The distinction is load-bearing at the Stop hook, which offers a project-controlled boolean to
// acknowledge the inapplicable classes and must never let it silence unresolved-findings (see
// verify-feature-gate.mjs).
export const UNVERIFIED_CLASSES = ["cannot-judge", "unresolved-findings", "agent-mediated"];

// What a declared capture records when the child printed no such line. Present and explicit: a key
// that simply vanished would read as "there was nothing to say".
export const NOT_PRINTED = "(the child's output carried no such line)";
export const RESULT_PATH = "results/reference-route.json";
export const HARNESS_ROOT = repoRoot(import.meta.url);
const script = (name) => join(HARNESS_ROOT, ".playdreams/scripts", name);

const readJson = (p) => {
  try {
    return JSON.parse(readFileSync(p, "utf8"));
  } catch {
    return null;
  }
};

// THE CLIPS THIS ROUTE'S OWN NUMBERS REST ON. Read off the measurement ledger's four-part
// citations rather than off the clip registry, deliberately: the registry answers "what was
// registered", and the question the corpus row needs answered is "what is CITED" — a corpus that
// resolves nothing matters exactly as much as the citations depending on it, and not at all
// otherwise. An unreadable or absent ledger yields an empty set, which the row reports as
// UNVERIFIED rather than passing over.
export function citedClips(measurementsPath) {
  const doc = readJson(measurementsPath ?? "");
  const out = new Set();
  for (const m of Array.isArray(doc?.measurements) ? doc.measurements : []) {
    const clip = m?.citation?.clip;
    if (typeof clip === "string" && clip.trim()) out.add(clip.trim());
  }
  return out;
}

// ── the manifest ─────────────────────────────────────────────────────────────
// `needs` names route fields that must be declared AND present. A missing one is a blocking
// failure naming the field — the route decides what is required, never the presence of a
// verifier's own manifest file.
export const MANIFEST = [
  // THE ONE ROW THAT RENDERS AN EXIT CODE AS SOMETHING OTHER THAN PASS-OR-FAIL — every other row's
  // nonzero exit is a FAIL (a `reference-corpus` exit 2's "not asked" case is decided by
  // `unverifiedWhen` in THIS process, not by the child). `reference-measurements` exits
  // `unverifiable` for a ledger whose non-enforcing rules reported findings: not enforcing refuses
  // no RECORD and never meant the DOCUMENT passes, so UNVERIFIED is the honest rendering — the run
  // continues (every downstream id is still there) and `mayClaimVerified` goes false. The map is
  // KEYED ON THE EXIT CODE so `absent` (a declared-but-missing ledger) stays a failure that halts the
  // route, rather than a non-blocking UNVERIFIED under a reason describing findings in a missing file.
  {
    id: "measurements",
    needs: ["measurements"],
    argv: (_r, c) => [script("reference-measurements.mjs"), "--file", c.measurements],
    first: true,
    capture: { reach: REACH_MARKER },
    unverifiable: {
      [MEASUREMENTS_EXIT.unverifiable]: {
        class: "unresolved-findings",
        reason:
          "the measurement ledger reported findings from rule(s) NOT ENFORCED on it — a non-enforcing rule refuses no RECORD, and that never meant the DOCUMENT passes",
        needs:
          "fix the findings the ledger printed, then engage enforcement the way the ledger's own banner names — the schemaVersion bump, or unsetting the PLAYDREAMS_*_ENFORCEMENT override it reports. A ledger with no findings passes in any of those states.",
      },
    },
    why: "every footage-derived constant is traceable to a four-part citation; nothing downstream may reference an id this does not contain",
  },
  {
    id: "absenceList",
    needs: ["absenceList"],
    argv: (_r, c) => [script("reference-absence.mjs"), "--file", c.absenceList],
    why: "the coverage gaps that stayed open are the honest reason nobody may call this finished",
  },
  // THE EXTRACTION RULE — a VERIFIER row, not a producer. `footage-sweep.mjs` produces the
  // `extraction` third of every four-part citation and stays HAND-RUN (its parameters are per-clip
  // human judgement). What the route owes is the ABSENCE: `--verify-cited` reads which extractions
  // THIS ledger cites and verifies each against its source video and frames on disk. Zero cited is
  // UNVERIFIED — "nothing was extracted" and "everything verified" must never share a colour.
  {
    id: "extraction",
    needs: ["measurements"],
    argv: (_r, c) => [
      script("footage-sweep.mjs"),
      "--verify-cited",
      "--measurements",
      c.measurements,
    ],
    unverifiedWhen: (_r, c) => {
      const cited = citedExtractions(c.measurements);
      return cited.size === 0
        ? {
            reason:
              "no measurement in this route's ledger cites an extraction, so this route proceeded with NO frame extraction — 0 of 0 extractions verifying is an unasked question, not a clean bill of health",
            needs:
              "run the producer by hand for the clips this build rests on (`footage-sweep.mjs --video <clip> --clip-id <id> --out-dir <dir>`) and cite its extraction name in the four-part citation. The row runs for real from the first cited extraction onward.",
          }
        : null;
    },
    why: "the third part of every four-part citation must resolve to a frame set that still exists and still comes from the same video — a citation whose extraction is gone is a fiction with a name",
  },
  // THE SCENE-BINDING AUDIT LIVES HERE. The deleted `sceneBinding` row spawned a pure library with
  // no entry guard — a permanent exit-0 PASS reading as coverage. art-wired.mjs builds its bindings
  // ONLY when `--project` is passed; a row passing only `--slots`/`--provenance` skips the whole
  // `judgeBinding` half (orphan slots, scenes loading greybox or a file the manifest never names, all
  // invisible). So `--project` is passed, RESOLVED from `config.gameDir` (see `c.project`) not
  // declared in the route, so the audit cannot be pointed at a tree that is not the game.
  {
    id: "artWired",
    needs: ["slots", "provenance"],
    argv: (_r, c) => [
      script("art-wired.mjs"),
      "--slots",
      c.slots,
      "--provenance",
      c.provenance,
      "--project",
      c.project,
    ],
    why: "wiring only; it makes no resemblance claim and must never be relayed as one — and it is where scene binding is actually checked, so a defect is attributed to the right slot rather than producing a correct fix applied to the wrong file",
  },
  {
    id: "contentRatio",
    needs: ["capture", "contentRoles"],
    argv: (_r, c) => [
      script("reference-content-ratio.mjs"),
      "--capture",
      c.capture,
      "--roles",
      c.contentRoles,
    ],
    calibratedFor: ["2d"],
    needsToJudge:
      "a content/container band measured on THIS game's own reference frames. The shipped band (0.46-0.69) is five roles on one 2D corpus; a 3D element's rendered extent varies with depth and view, so that band is not a property of the art.",
    why: "centroid constrains position, not size — this is the check the oversized-icon defect motivated, and it is not optional",
  },
  {
    id: "isolation",
    needs: [],
    argv: () => [script("reference-isolation.mjs"), "--verify"],
    why: "which isolation the builder actually had, recorded at its real strength",
  },
  {
    id: "leakageCanary",
    needs: ["buildRoot"],
    argv: (_r, c) => [script("leakage-canary.mjs"), "--build", c.buildRoot],
    why: "the decidable control over what actually leaked; it refuses when unarmed",
  },
  {
    id: "gddProvenance",
    needs: ["docs", "measurements"],
    argv: (_r, c) => [
      script("gdd-provenance.mjs"),
      "--docs",
      c.docs,
      "--measurements",
      c.measurements,
    ],
    why: "every mechanics claim declares its channel AND cites the measurement it rests on",
  },
  {
    id: "playerDriven",
    needs: ["playerDrivenArgs"],
    provenanceSensitive: true,
    argv: (_r, c) => [script("player-driven.mjs"), ...c.playerDrivenArgs],
    why: "the static audit alone cannot clear a build; a self-playing build passes every other gate",
  },
  {
    id: "runtimeCapture",
    needs: ["capture"],
    provenanceSensitive: true,
    argv: (_r, c) => [
      script("art-crop-audit.mjs"),
      "--family",
      "__capture__",
      "--dir",
      dirname(c.capture),
    ],
    synthetic: "capture",
    why: "the comparison and the art verdict both need a capture taken AFTER global tints were removed",
  },
  {
    id: "referenceComparison",
    provenanceSensitive: true,
    needs: ["capture", "pinnedFrames", "screen"],
    argv: (_r, c) => [
      script("reference-compare.mjs"),
      "--capture",
      c.capture,
      "--screen",
      c.screen,
      "--frames",
      c.pinnedFrames,
      "--out",
      c.evidenceDir ?? "results/reference-evidence",
    ],
    calibratedFor: ["2d"],
    // The comparison used to grade `PASS || SKIP` over every entry, so a run where every invariant
    // SKIPPED for want of a measurable input reported PASS — and `readinessOk()` cleared a
    // resemblance claim on it. That case now exits `unverifiable`, and it is rendered here rather
    // than as a FAIL for the same reason the measurements row is: the run continues, every id
    // downstream cites is still there, and `mayClaimVerified` goes false. Zero graded is exactly
    // the state `readiness-claims.mjs` wants recorded as a CURRENT-RUN UNVERIFIED.
    unverifiable: {
      [COMPARE_EXIT.unverifiable]: {
        class: "nothing-gradable",
        reason:
          "every gradable entry SKIPPED — the comparison had no measurable input and asserted nothing about resemblance, which is not the same as the build resembling the footage",
        needs:
          "a capture and a pinned frame the invariants can actually measure: check the screen id resolves in the pin file, and that the capture is the screen it names. A comparison that grades ZERO invariants is an unasked question, not a clean bill of health.",
      },
    },
    needsToJudge:
      "motion-based invariants and a seeded scenario harness. The implemented invariants are LAYOUT-based — board silhouette, tile pitch, band geometry — and a physics simulation is not frame-reproducible, so one capture against one pinned frame has no counterpart here.",
    why: "the one check that asks whether the build looks like the footage. NOT RUN is never a pass",
  },
  // THE MATERIALITY RULE — a game may not exist only at runtime. No `needs`: there is no argument
  // to omit and therefore no way for it to degrade into a silent N/A. Its CLI is fail-closed on
  // its own terms (an unknown engine, an absent project or an unparseable design document are all
  // violations, not exemptions), so a bare invocation is a real check here in the way the deleted
  // `sceneBinding` row's bare invocation was not.
  {
    id: "materiality",
    needs: [],
    argv: () => [script("materiality.mjs")],
    why: "screens are scenes, gameplay objects are object files, textures are images — a build that paints its world at launch has nothing anyone can reskin, review or diff",
  },
  // THE UI-FIDELITY RULE. Priority 1 is DECOMPOSITION, priority 2 is the skin: a flat screenshot
  // pasted as a background scores 100% on a pixel comparison and zero on the capability, so this
  // may never be omissible and declares no `needs` for the same reason materiality does not.
  {
    id: "uiFidelity",
    needs: [],
    argv: () => [script("ui-fidelity.mjs")],
    why: "a screen that exists but does not match is not done, and a screen that matches but is one flat image is worse",
  },
  // THE CORPUS RESOLUTION RULE, and the one row in this manifest that could not ship as a bare
  // `--verify` call. `reference-corpus.mjs`'s own verdict filters clips whose state is not
  // "present"; on a project with zero registered clips that filter runs over an empty array and
  // the script prints "0 of 0" and exits 0. Wired plainly, this row would report a clean PASS on a
  // project that has never resolved a frame in its life — indistinguishable from one whose corpus
  // is genuinely durable, and a brand-new vacuous pass in the port built to remove them.
  //
  // So the row is gated on the question actually having been ASKED. `unverifiedWhen` (below, in
  // the planning loop, alongside `calibratedFor`) counts the clips this route's own measurement
  // ledger cites: zero cited clips means nothing has asked the corpus to resolve anything, and
  // that is UNVERIFIED — never a pass. One or more cited clips means the corpus is load-bearing
  // and `--verify` runs for real, failing on any clip that does not resolve from a durable root.
  // `needs: ["measurements"]` keeps the undeclared-ledger case a FAIL, like every other row.
  {
    id: "corpus",
    needs: ["measurements"],
    argv: () => [script("reference-corpus.mjs"), "--verify"],
    unverifiedWhen: (_r, c) => {
      const cited = citedClips(c.measurements);
      return cited.size === 0
        ? {
            reason:
              "no measurement in this route's ledger cites a clip, so the corpus has not been asked to resolve anything — 0 of 0 clips verifying is an unasked question, not a clean bill of health",
            needs:
              "a measurement whose four-part citation names a clip. Register the corpus with `scope-state-cli.mjs add-reference-clip` and cite frames from it; the row runs for real from the first cited clip onward.",
          }
        : null;
    },
    why: "a route may not call itself done while the frames its own numbers cite resolve only from a session scratchpad that dies with the session",
  },
  // THE CONTROLS WITNESS (D10, Task 1.10). It asks the one question pressing Play cannot: did a REAL
  // input reaching the game move a gameplay consequence. The PRODUCER that injects input and reads the
  // snapshot is engine-specific — `producersFor(engine).controlsWitness` is `null` on every engine
  // until Task 1.12 (Godot) / 3.6 (web) register one, so the row reports UNVERIFIED [cannot-judge] and
  // no route reaches `done`. `needs: []` (never a blocking missing-field): a route with no witness
  // declaration is a route this project can still fix, not a malformed one. When a producer exists but
  // no `play-witness.json` is declared, the same cannot-judge names that gap; a present record is
  // judged as a normal PASS/FAIL row via `controlsWitness` in feature-verify.json.
  {
    id: "controlsWitness",
    needs: [],
    argv: (_r, c) => [
      script("play-witness.mjs"),
      "--verify",
      "--record",
      c.controlsWitness ?? ".playdreams/var/state/feature-verify.json",
    ],
    unverifiedWhen: (_r, c) => {
      if (producersFor(c.engine).controlsWitness === null)
        return {
          class: "cannot-judge",
          reason: `no runner-bound controls witness exists for ${c.engine} — pressing Play is not proof the controls work`,
          needs:
            "the engine's controls-witness producer (Godot: Task 1.12; web: Task 3.6), then a play-witness.json in the game dir declaring an input and the gameplay consequence it must move",
        };
      // A producer EXISTS, but a producer is not a measurement. Until the game declares a
      // play-witness.json the question was never asked, and a malformed one cannot be read — both are
      // cannot-judge, not a pass. Only a valid declaration lets the row run and judge the record.
      const w = loadWitnesses(c.project);
      if (w.status !== "ok")
        return {
          class: "cannot-judge",
          reason:
            w.status === "invalid"
              ? `the game's ${WITNESS_FILE} is malformed (${w.errors.join("; ")}) — a suite that cannot be read proves nothing`
              : `a controls-witness producer exists for ${c.engine} but the game declares no ${WITNESS_FILE} — pressing Play is not proof the controls work`,
          needs: `write a ${WITNESS_FILE} in the game dir (an input + the gameplay consequence it must move), then record it with controls-witness-godot.mjs --run --record`,
        };
      return null;
    },
    why: "a build is not done until a real input reaching the game moved a gameplay consequence — the frame counter advances whether or not the input arrived",
  },
  // IN-PROCESS, not a subprocess: it is the only check that must see THIS run's own outcome.
  // Spawned, it could only read `results/reference-comparison.json`, which cannot say which
  // run produced it — so a leftover PASS satisfied it and a legitimate UNVERIFIED did not.
  {
    id: "readinessClaims",
    needs: [],
    synthetic: "readiness",
    why: "no committed artifact may claim resemblance the comparison did not earn, and on an unvalidated route the requirement is a CURRENT-RUN UNVERIFIED record",
  },
];
