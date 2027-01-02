// art-wired — "no build is READY while its art slots still hold greybox."
//
// THE DEFECT THIS EXISTS FOR. A footage-derived build was reported ready with 78 flat-colour
// placeholder PNGs in every slot, while 27 extracted reference images sat committed in the
// repo and were never wired in. Every existing instrument agreed the build was fine, because
// none of them was looking: art-grade.mjs grades STRUCTURAL replaceability (does each real
// asset have exactly one slot to drop into) and says so in its own header — it deliberately
// never asks whether anything was actually dropped in. placeholder-verify.mjs asks whether
// packed art is legally cleared to SHIP, which a greybox trivially is.
//
// So this is the missing third question, and it is deliberately NOT a similarity score:
//   art-grade:         is there a slot for the real asset?          (replaceability)
//   art-wired (here):  is the real asset IN the slot?               (wiring)
//   placeholder-verify: may these packed bytes leave the building?  (provenance to ship)
//
// PROVENANCE MANIFEST, NOT A PIXEL HEURISTIC — with a pixel check that keeps the manifest
// honest. "Small file / one unique colour" is a tempting detector and a bad one: it fires on
// a legitimately flat asset (a solid dimmer, a colour swatch, a 1px gradient strip) and it
// says nothing about WHICH rung of the cost ladder filled the slot, which is the number the
// completion plan's per-slot fidelity report is defined over. So the primary record is a
// declaration: every image slot names the rung that filled it and the file it produced.
//
// A declaration alone would be an assertion, and an assertion is exactly the failure mode
// this pipeline keeps repeating — an instrument that echoes the build's own config back as
// its answer. So every non-placeholder record is CORROBORATED against its file: the file must
// exist, and a slot claiming a real rung whose file is a single flat colour is
// `provenance-contradicted`. The manifest can lie; the manifest plus the pixels cannot lie
// in the one direction that matters here (claiming wired while shipping greybox).
import "./lib/script-run.mjs";
import { readFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { resPathToFile } from "./art-scene-binding.mjs";
import { decodePng } from "./png-codec.mjs";

// The art cost ladder, cheapest first — the order the art doctrine says to stop at the first rung
// that works — plus the one entry that is NOT on the ladder: `placeholder` is greybox, a slot that
// has not been filled at all.
export const RUNGS = [
  "extract", // 2D rung 1 — the reference's own pixels
  "research", // 2D rung 2 — DOMAIN KNOWLEDGE: the standard glyph set of a real-world game, a
  // genre convention, what a shuffle/undo/hint conventionally does. NOT a fallback and NOT a
  // guess: for a footage-derived build it is one of the TWO legitimate sources (footage +
  // research), and the next project has research and no reference at all. Distinct from
  // `procedural` (generated from MEASURED values) and from `extract` (seen in the footage), so
  // a `research` record must cite what it is based on — see RESEARCH_BASIS_FIELD.
  "procedural", // 2D rung 3 — code / primitives / the surface bake, from measured values
  "asset-bank", // 2D rung 4, 3D rung 2
  "flux", // 2D rung 5
  "premium", // 2D rung 6 — gpt-image / nano-banana, last resort
  "mesh-primitives", // 3D rung 1
  "mesh-tripo3d", // 3D rung 3
  "placeholder", // NOT a rung: greybox. An unfilled slot.
];
export const PLACEHOLDER_RUNG = "placeholder";
export const RESEARCH_RUNG = "research";
// A research record's citation. "The standard set has these 42 faces" is a CLAIM, and a claim
// with no source is indistinguishable from an invention — which is the failure mode the whole
// footage pipeline keeps re-learning. So the field is required and the gate refuses without it.
export const RESEARCH_BASIS_FIELD = "basis";

// A slot whose art is drawn by code or set as text has no file to wire; it is complete when
// the slot contract says that is what it is. Only `accepts: "image"` slots are gated here.
const isImageSlot = (s) => s?.accepts === "image";

// How many distinct RGB values a file must carry before it stops looking like a greybox.
// Deliberately tiny: the check exists to catch a flat fill claimed as extraction, not to
// judge art. slot-greybox.mjs emits exactly three colours (fill, border, pivot crosshair)
// plus transparency, so the ceiling sits just above it.
export const FLAT_COLOUR_CEILING = 6;

// What the pixel half of this gate is entitled to claim, in the words the verdict prints. It
// travels with the PASS because a pass is where an over-reading does damage: the ceiling was
// calibrated against slot-greybox output and a 7-colour placeholder glyph clears it.
export const PIXEL_SCOPE =
  `Pixel evidence here goes exactly as far as "not a flat fill" (more than ${FLAT_COLOUR_CEILING} ` +
  "unique colours) — it does NOT say the art is finished or that it resembles anything. The declared " +
  "RUNG is what distinguishes placeholder from final art.";

// Decode a PNG far enough to answer "is this a flat fill?". Counts distinct RGB values among
// pixels with any opacity, stopping as soon as the ceiling is cleared — an 8-colour early exit
// on a 1.5 MB plate is the difference between a gate people run and one they skip.
export function flatColourFact(buf, { ceiling = FLAT_COLOUR_CEILING } = {}) {
  const img = decodePng(buf);
  const seen = new Set();
  const n = img.width * img.height;
  let opaque = 0;
  for (let i = 0; i < n; i++) {
    const o = i * 4;
    if (img.data[o + 3] === 0) continue;
    opaque++;
    seen.add((img.data[o] << 16) | (img.data[o + 1] << 8) | img.data[o + 2]);
    if (seen.size > ceiling)
      return {
        uniqueColours: seen.size,
        flat: false,
        opaque,
        width: img.width,
        height: img.height,
      };
  }
  return { uniqueColours: seen.size, flat: true, opaque, width: img.width, height: img.height };
}

// The ENGINE-SIDE half. `binding` comes from art-scene-binding.mjs and answers "does anything
// actually load this?". Returns null when the slot is genuinely reachable on screen.
//
// ORPHAN-SLOT IS ITS OWN VERDICT, deliberately not folded into `placeholder`. They are different
// defects with different fixes: a placeholder slot needs ART, an orphan slot needs a CONNECTION
// (or deletion — a dead slot inflates the denominator and makes coverage look worse than it is).
// Reporting them as one number is how "74 slots wired" can be true while 18 of them cannot change
// a pixel.
export function judgeBinding(slot, record, binding, facts) {
  const it = { slot: slot.id, entity: slot.entity ?? null };
  if (!binding) return null; // binding not checked at this call site — the caller reports that
  if (!binding.property)
    return {
      ...it,
      reason: "orphan-slot",
      detail:
        "the slot contract declares this slot but no `@export var …: Texture2D` in the project owns it — " +
        "there is nothing for a scene to assign. Connect it or delete the dead slot.",
    };
  if (!binding.boundBy)
    return {
      ...it,
      reason: "orphan-slot",
      property: binding.property,
      declaredAt: binding.declaredAt,
      detail:
        `no scene assigns \`${binding.property}\` and it has no preload default — this slot holds art ` +
        "that CANNOT change a single pixel on screen. Fix by wiring it into the scene that should " +
        "show it, or by deleting the slot if nothing should.",
    };
  // What the ENGINE loads is what the player sees. Judge those files, not the manifest's.
  const loaded = binding.resourcePaths ?? [];
  if (loaded.length === 0)
    return {
      ...it,
      reason: "binding-unresolvable",
      property: binding.property,
      from: binding.from,
      boundBy: binding.boundBy,
      detail:
        binding.boundBy === "script"
          ? `\`${binding.property}\` IS assigned in ${binding.from}, but the right-hand side resolves to no ` +
            "file literal (a computed path, or a texture built at runtime). The slot is not an orphan — " +
            "this gate simply cannot see which file reaches it, and it does not guess."
          : `\`${binding.property}\` is assigned in ${binding.from} but not to a nameable resource ` +
            "(a SubResource or inline value) — this gate cannot tell what the player sees, and it does not guess.",
    };
  for (const res of loaded) {
    const f = facts?.[resPathToFile(res)];
    if (!f)
      return {
        ...it,
        reason: "scene-loads-missing-file",
        property: binding.property,
        from: binding.from,
        file: res,
        detail: `${binding.from} loads ${res} into this slot, but that file could not be read or decoded`,
      };
    if (f.flat && record?.flatByDesign !== true)
      return {
        ...it,
        reason: "scene-loads-greybox",
        property: binding.property,
        from: binding.from,
        file: res,
        detail:
          `the manifest is satisfied, but ${binding.from} actually loads ${res} into this slot and that ` +
          `file is a flat fill (${f.uniqueColours} unique colour(s)). The player sees a grey rectangle. ` +
          "The manifest describes a file the scene does not use.",
      };
  }
  return null;
}

// One slot against its provenance record. Returns null when the slot is genuinely wired,
// otherwise the blocking item. Absent provenance BLOCKS: an unrecorded slot is a slot nobody
// looked at, and this pipeline has already shipped one build's worth of those.
export function judgeSlot(slot, record, facts) {
  const it = { slot: slot.id, entity: slot.entity ?? null };
  if (!record)
    return {
      ...it,
      reason: "unrecorded",
      detail: "no provenance record — a slot with no record is not a slot with real art",
    };
  if (!RUNGS.includes(record.rung))
    return {
      ...it,
      reason: "invalid-rung",
      detail: `rung "${record.rung}" is not on the cost ladder (${RUNGS.join(" | ")})`,
    };
  if (record.rung === PLACEHOLDER_RUNG)
    return {
      ...it,
      reason: "placeholder",
      rung: record.rung,
      detail: `still greybox${record.note ? ` (${record.note})` : ""} — wire the art`,
    };
  if (!record.file)
    return {
      ...it,
      reason: "unverifiable-record",
      rung: record.rung,
      detail: `claims rung "${record.rung}" but names no file — a record that points at nothing corroborates nothing`,
    };
  // A `research` asset was drawn from DOMAIN KNOWLEDGE rather than from the footage or from a
  // measurement. That is a legitimate source — it is one of the two the next project will have —
  // but it is a claim about the world, so it must say what the claim rests on. No basis, no pass.
  if (record.rung === RESEARCH_RUNG && !String(record[RESEARCH_BASIS_FIELD] ?? "").trim())
    return {
      ...it,
      reason: "research-uncited",
      rung: record.rung,
      file: record.file,
      detail:
        `claims rung "research" with no \`${RESEARCH_BASIS_FIELD}\` — a research-derived asset must ` +
        "cite what it is based on (the standard set, the genre convention, the documented rule). " +
        "An uncited research claim is indistinguishable from an invention.",
    };
  const fact = facts?.[record.file];
  if (!fact)
    return {
      ...it,
      reason: "file-missing",
      rung: record.rung,
      file: record.file,
      detail: "the declared file does not exist or could not be decoded",
    };
  if (fact.flat) {
    // SOME REAL ART IS FLAT. A solid transition fill, a modal dimmer, a binary coverage mask.
    // Measured on this project's own reference set: of 27 extracted PNGs, 3 read as flat and 4 are
    // plate-derivation byproducts (coverage/holes/raw-median/recovered) — overlapping in 2, so of
    // the 23 USABLE assets exactly ONE (a solid transition fill) is legitimately flat. The escape
    // is therefore needed, and needs to be narrow: it is a DECLARATION, per slot, attributable (a
    // note saying why), and counted in the verdict, so a build declaring seventeen of them is
    // obvious at a glance rather than quietly clean. Same posture as placeholder-ledger's
    // no-external-art declaration.
    if (record.flatByDesign !== true)
      return {
        ...it,
        reason: "provenance-contradicted",
        rung: record.rung,
        file: record.file,
        detail:
          `claims rung "${record.rung}" but the file is a flat fill (${fact.uniqueColours} unique colour(s)) — ` +
          `that is a greybox wearing a provenance stamp. If this asset really is flat (a dimmer, a ` +
          `solid transition fill, a mask), declare \`"flatByDesign": true\` with a \`note\` saying why.`,
      };
    if (!record.note)
      return {
        ...it,
        reason: "flat-by-design-unexplained",
        rung: record.rung,
        file: record.file,
        detail:
          "flatByDesign is declared with no note — an unexplained exemption is not an exemption",
      };
    return null;
  }
  return null;
}

// Pure. `facts` maps a declared file path to its flatColourFact (the caller does the I/O).
// `referenceAvailable` is an optional list of reference art the build could have wired —
// reported, never gated on, because "a reference exists" does not say which slot it fills.
export function evaluateArtWiring({
  slots,
  provenance,
  facts = {},
  referenceAvailable = [],
  bindings = null,
}) {
  const imageSlots = (slots?.slots ?? []).filter(isImageSlot);
  const records = provenance?.slots ?? {};
  const items = [];
  for (const s of imageSlots) {
    // MANIFEST first (is a real file declared?), then ENGINE (does anything load it, and what?).
    // One item per slot: a slot that is both unrecorded and orphaned reports the manifest defect,
    // because that is the one to fix first.
    const bad =
      judgeSlot(s, records[s.id], facts) ??
      (bindings ? judgeBinding(s, records[s.id], bindings[s.id], facts) : null);
    if (bad) items.push(bad);
  }
  const byReason = {};
  for (const i of items) byReason[i.reason] = (byReason[i.reason] ?? 0) + 1;
  const wired = imageSlots.length - items.length;
  const byRung = {};
  for (const s of imageSlots) {
    const r = records[s.id]?.rung;
    if (r) byRung[r] = (byRung[r] ?? 0) + 1;
  }
  // Counted and surfaced: the exemption must be visible, or it is a back door.
  const flatByDesign = imageSlots
    .filter((s) => records[s.id]?.flatByDesign === true)
    .map((s) => s.id);
  const ok = items.length === 0;
  const frac = imageSlots.length === 0 ? 1 : wired / imageSlots.length;
  const unwiredNote =
    referenceAvailable.length && !ok
      ? ` ${referenceAvailable.length} reference image(s) are available in the tree and unwired: ${referenceAvailable.slice(0, 8).join(", ")}${referenceAvailable.length > 8 ? ", …" : ""}.`
      : "";
  // A gate that did not check the engine must SAY so — "the manifest is clean" is not "the player
  // sees the art", and absent evidence never reads as all-clear.
  const engineChecked = bindings != null;
  const unchecked =
    " ENGINE BINDING NOT CHECKED — this says the manifest is clean, NOT that the player sees the art; pass --project <godot-dir>.";
  return {
    ok: ok && engineChecked,
    engineBindingChecked: engineChecked,
    imageSlots: imageSlots.length,
    wired,
    wiredFraction: Number(frac.toFixed(4)),
    byRung,
    byReason,
    flatByDesign,
    items,
    referenceAvailable,
    reason: ok
      ? `art wired: ${wired}/${imageSlots.length} image slot(s), every one declaring a cost-ladder rung (${
          Object.entries(byRung)
            .map(([k, v]) => `${k}:${v}`)
            .join(", ") || "none"
        })` +
        (engineChecked ? ", each loaded by a scene or preload default" : "") +
        (flatByDesign.length
          ? ` — ${flatByDesign.length} declared flat-by-design and exempt from the pixel check: ${flatByDesign.join(", ")}`
          : "") +
        // THE SCOPE OF THE PIXEL EVIDENCE, said in the PASS and not only in the header. The
        // flat-fill test is the only pixel evidence in this gate and it was calibrated on
        // slot-greybox.mjs output (3 colours); a 7-colour placeholder glyph clears it. "Not a
        // flat fill" is a far weaker claim than "real art", and a pass that says "corroborated"
        // invites the reader to hear the stronger one. What actually separates placeholder from
        // finished is the RUNG, which is a declaration — see the per-slot fidelity report.
        ` ${PIXEL_SCOPE}` +
        (engineChecked ? "" : ` [X]${unchecked}`)
      : `art NOT wired: ${wired}/${imageSlots.length} image slot(s) hold real art — ` +
        `${Object.entries(byReason)
          .map(([k, v]) => `${v} ${k}`)
          .join(", ")}.${unwiredNote} ` +
        `A build is not ready while a declared art slot still holds greybox.`,
  };
}

// ── I/O wrapper ──────────────────────────────────────────────────────────────

export function readFacts(files, { root, readFn = readFileSync }) {
  const facts = {};
  for (const f of files) {
    try {
      facts[f] = flatColourFact(readFn(path.resolve(root, f)));
    } catch {
      /* absent/undecodable stays out of the map -> judged `file-missing` (fail-closed) */
    }
  }
  return facts;
}

const PNG_RE = /\.png$/i;

export function listReferenceArt(dir, readDirFn) {
  try {
    return readDirFn(dir).filter((f) => PNG_RE.test(f));
  } catch {
    return [];
  }
}

// ── CLI ──────────────────────────────────────────────────────────────────────
// The CLI body lives in art-wired-cli.mjs (300-line cap). Dynamic import so the library stays
// side-effect-free when imported, and so the static cycle (cli imports this module) resolves —
// this module is fully evaluated before the guard runs.
const entry = process.argv[1];
if (entry && import.meta.url === pathToFileURL(entry).href) {
  // `.then`, NOT `await`: art-wired-cli.mjs statically imports this module, so a top-level await
  // here would deadlock the cycle (this module's evaluation would never finish). Letting evaluation
  // complete lets the cli's import of this module resolve, then the callback runs.
  import("./art-wired-cli.mjs").then((m) => m.runCli(process.argv.slice(2)));
}
