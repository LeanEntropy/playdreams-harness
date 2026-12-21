// video-read-validate — the D4 verdict assembly for one `/read-video` record.
//
// ONE SUB-VERDICT PER PART, merged. `merge` takes the worst status and NEVER collapses a non-pass
// into a pass (`verdict.mjs:50`, `:183-210`), so the rule "while any gap stands open the read is
// unverifiable" has no branch that can forget to check it. The alternative — putting the gaps in
// the DENOMINATOR — makes them numerically visible and changes nothing about the colour: one
// measured value plus one open gap would render `[V] pass 2 of 3` and hand off.
//
// EVERY PART IS A LIBRARY CALL, never a child process. For one and the same missing ledger
// `reference-measurements.mjs` exits 3 and `footage-sweep.mjs --verify-cited` exits 2, and `merge`
// ranks `absent` above `unverifiable` — so any mapping built on those CODES is wrong the moment two
// parts disagree about which empty state they are in. This module consumes their verdict FUNCTIONS.
//
// THE PARTS S2 SHIPPED: the spans registry, the measurements ledger, citation resolution (S1's
// `citationsVerdict`), the D10b provenance intake, and the absence list with D3's gap join. S3 adds
// the four that only become answerable once its steps have run — the span-set decision, span
// resolution, the cited-extraction check and the byte witness (all in `video-read-steps-verdict.mjs`).
// S4 adds the four that need the two layout runs — comparability, the grid join, the two-scale
// count rule and screen identity. S5 derives the gap rows this read's own refusals owe the absence
// list and grades the list against them, both in `video-read-absence*.mjs`.
//
// AND ONE PART MAY DECLINE TO VOTE. A dimension the read has NO SUBJECTS for — no `countBearing`
// record, no `layoutRef` record — returns `NO_SUBJECTS` and is dropped before the merge, because a
// read that owes nothing on a dimension must not be held below `pass` by it. A dimension the read
// COULD NOT CHECK still grades `unverifiable`, and an EMPTY read still does: emptiness is graded by
// the ledger-subject parts below, which are not eligible for the sentinel. The full rule, and the
// tension it resolves, is stated at `video-read-parts.mjs`.
import { existsSync } from "node:fs";

import { loadMeasurements, measurementsVerdict } from "./reference-measurements.mjs";
import { loadSpans, spansVerdict } from "./reference-spans.mjs";
import { merge, unverifiable, verdict } from "./verdict.mjs";
import { owedGaps } from "./video-read-absence.mjs";
import { absencePart } from "./video-read-absence-verdict.mjs";
import { citationsVerdict } from "./video-read-citation.mjs";
import { readLayout } from "./video-read-layout.mjs";
import {
  comparabilityNotes,
  comparabilityPart,
  countBearingPart,
  layoutJoinPart,
} from "./video-read-layout-verdict.mjs";
import { gradedParts } from "./video-read-parts.mjs";
import { basisFor, containedPath, contains } from "./video-read-primitives.mjs";
import { loadRecord, provenanceProblems, saveRecord } from "./video-read-record.mjs";
import { screenIdentityPart } from "./video-read-screen-verdict.mjs";
import {
  citedExtractionsPart,
  spanResolutionPart,
  spanSetPart,
  witnessPart,
} from "./video-read-steps-verdict.mjs";

/**
 * Validate the read at `readRoot`.
 *
 * @returns `{ v, printed }` — one verdict, and the advisory lines the absence list owes verbatim.
 *          A successful (non-`absent`) run appends `{basisHash, status, checked, of, at}` to
 *          `read.json.validations[]`, which is what the hand-off's basis binding (D8 step 2) reads.
 */
export function validateRead(readRoot) {
  const rec = loadRecord(readRoot);
  if (!rec)
    return {
      printed: [],
      v: verdict({
        status: "absent",
        unit: "read record(s)",
        reason: `${readRoot} holds no read.json — nothing was declared here, so there is nothing to validate. Run init.`,
      }),
    };

  const spansPath = containedPath(readRoot, "spans.json");
  const measPath = containedPath(readRoot, "measurements.json");
  for (const p of [spansPath, measPath])
    if (!existsSync(p))
      return {
        printed: [],
        v: verdict({
          status: "absent",
          unit: "ledger(s)",
          reason: `${p} is missing — init declared it. Produce it, or stop declaring it.`,
        }),
      };

  const spansDoc = loadSpans(spansPath);
  const loaded = loadMeasurements(measPath);
  const measDoc = loaded.doc;
  const registryPath = containedPath(readRoot, "extractions.json");
  const resolver = { registryPath, readRoot, contains };
  const parts = [spansPartVerdict(spansDoc)];
  parts.push(measurementsPart(loaded, measDoc, spansDoc));
  parts.push(citationsVerdict(measDoc, spansDoc, resolver));
  parts.push(provenancePart(rec, measDoc));
  // S3's four. `witnessPart` may RECORD a first witness onto `rec`, which is why the record is
  // saved below before the basis hash is taken — `frameDigests` is inside the basis, and a
  // validation stamped with a hash the save then changes is stale the instant it is written.
  parts.push(spanSetPart(rec, measDoc));
  parts.push(spanResolutionPart(spansDoc, resolver));
  parts.push(citedExtractionsPart(measPath, registryPath));
  parts.push(witnessPart(rec, registryPath));
  // S4's four. `layoutDoc` is the DEFAULT-scale document and the only one a record may reference:
  // the native re-run exists to give a count a second reading, not to be cited.
  const layoutDoc = readLayout(readRoot, "layout");
  const byWidth = new Map(
    [
      [rec?.grids?.layout?.requestedWidth, layoutDoc],
      [rec?.grids?.layoutNative?.requestedWidth, readLayout(readRoot, "layoutNative")],
    ].filter(([w, d]) => w != null && d),
  );
  parts.push(comparabilityPart(rec));
  parts.push(layoutJoinPart(measDoc, layoutDoc, resolver));
  parts.push(countBearingPart(measDoc, rec, byWidth));
  // The screen refusals are COLLECTED as they are graded, never re-derived: re-running the pixel
  // check to build a gap row would decode every cited frame a second time to reach the same answer.
  const screenRefusals = [];
  parts.push(screenIdentityPart(measDoc, rec, layoutDoc, { ...resolver, collect: screenRefusals }));

  // S5. The four mechanical sources, then the list graded against them.
  const owed = owedGaps({ rec, measDoc, screenRefusals });
  const absence = absencePart(containedPath(readRoot, "absence-list.json"), measDoc, { owed, rec });
  parts.push(...absence.parts);

  // `merge` composes its reason from the `unverifiable`/`absent` parts only (`verdict.mjs:194`), so
  // a `fail` part's own `detail` would vanish from the line and the read would print `[X] FAIL` with
  // no cause. The failing details are collected here and handed back as the merged `detail`.
  // A part with NO SUBJECTS AT ALL casts no vote (`video-read-parts.mjs`), which is what makes
  // `pass` reachable for a read that legitimately uses only some of the dimensions. It is dropped
  // HERE, once, before the failing details are collected and before `merge` — a caller that filtered
  // in one of those places and not the other would either lose a failure's cause or crash on a
  // sentinel with no status.
  const graded = gradedParts(parts);
  const why = [
    ...graded.filter((p) => p.status === "fail" && p.detail).map((p) => p.detail),
    ...(absence.findings.length ? [`findings: ${absence.findings.join("; ")}`] : []),
  ];
  const v = merge(graded, { unit: "read check(s)", detail: why.join(" | ") || undefined });
  saveRecord(readRoot, rec); // any part that RECORDED (the byte witness) is on disk before the hash
  const b = basisFor(readRoot);
  rec.validations = [
    ...(Array.isArray(rec.validations) ? rec.validations : []),
    {
      basisHash: b.hash,
      status: v.status,
      checked: v.checked,
      of: v.of,
      at: new Date().toISOString(),
    },
  ];
  saveRecord(readRoot, rec);
  // D6b step 6 prints its crop warning on the verdict, never inside a part's detail: a box measured
  // under a crop is only comparable to another box measured under the same one, and that is true of
  // every box in the document rather than of any one measurement.
  return { v, printed: [...comparabilityNotes(rec), ...absence.printed] };
}

/** An empty-but-valid registry cannot be a `pass`: `verdict()` refuses a pass over zero subjects,
 *  and that refusal is the honest one here — nothing was checked.
 *
 *  S2 CONSUMED `loadSpans`'s ambiguity AND FLAGGED IT: it returns `null` for BOTH a missing and a
 *  malformed registry, so a corrupt `spans.json` graded `unverifiable` — "nothing to check" — when
 *  the honest answer is that the registry is broken. The two ARE distinguishable here and now:
 *  `validateRead` has already proved the file exists (and returned `absent` when it does not), so a
 *  `null` at this point can only mean unparseable. `reference-spans.mjs` is not touched. */
function spansPartVerdict(doc) {
  const unit = "span(s)";
  if (!doc)
    return verdict({
      status: "fail",
      checked: 0,
      of: null,
      unit,
      detail:
        "spans.json is present and did not parse — a registry whose whole purpose is that a citation RESOLVES cannot be read at all. Repair it or delete it; graded `unverifiable` this reads as 'nothing to check', which is the one thing it is not.",
    });
  const sv = spansVerdict(doc);
  if (!sv.ok)
    return verdict({
      status: "fail",
      checked: 0,
      of: sv.counts.total,
      unit,
      detail: sv.problems.join("; "),
    });
  if (!sv.counts.total)
    return unverifiable("the span registry is present and holds no span — nothing was checked", {
      of: 0,
      unit,
    });
  return verdict({ status: "pass", checked: sv.counts.total, of: sv.counts.total, unit });
}

// THE CARVE-OUT IS EXACTLY ONE CONDITION. An empty `measurements[]` with no other problem is
// `unverifiable` — extracted, nothing measured yet. Every OTHER problem the validator reports is a
// fail. This is not a general leniency and must not become one.
const EMPTY_LEDGER = "measurements[] is empty";

function measurementsPart(loaded, doc, spansDoc) {
  const unit = "measurement(s)";
  if (loaded.state === "malformed")
    return verdict({
      status: "fail",
      checked: 0,
      of: null,
      unit,
      detail: `${loaded.path} is not valid JSON: ${loaded.error}`,
    });
  const mv = measurementsVerdict(doc, { spans: spansDoc ?? undefined });
  const total = Array.isArray(doc?.measurements) ? doc.measurements.length : 0;
  if (!total && mv.problems.every((p) => p.startsWith(EMPTY_LEDGER)))
    return unverifiable(
      "the ledger is present and holds no measurement — extracted, nothing measured yet. That is a state, not a pass and not a failure.",
      { of: 0, unit },
    );
  if (!mv.ok)
    return verdict({
      status: "fail",
      checked: mv.ids.length,
      of: total,
      unit,
      detail: mv.problems.join("; "),
    });
  return verdict({ status: "pass", checked: mv.ids.length, of: total, unit });
}

/** D10b: every provenance field is required BEFORE a measurement may be emitted — so with nothing
 *  emitted an incomplete intake is `unverifiable`, and with a number on the record it is a fail. */
function provenancePart(rec, measDoc) {
  const unit = "provenance field(s)";
  const problems = provenanceProblems(rec.source);
  const emitted = (measDoc?.measurements ?? []).length;
  const of = 5;
  if (!problems.length) return verdict({ status: "pass", checked: of, of, unit });
  if (!emitted)
    return unverifiable(
      `the per-clip provenance intake is incomplete and no number has been emitted yet: ${problems.join("; ")}`,
      { checked: of - problems.length, of, unit },
    );
  return verdict({
    status: "fail",
    checked: of - problems.length,
    of,
    unit,
    detail: `${emitted} measurement(s) are on the record and: ${problems.join("; ")}`,
  });
}
