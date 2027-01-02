// video-read-absence-verdict — the absence list as a D4 sub-verdict, and the check that the read's
// OWN refusals actually reached it.
//
// MOVED HERE FROM `video-read-validate.mjs`, WHICH WAS AT THE 300-LINE CAP. The seam is the one this
// tree already uses twice (`video-read-layout.mjs`/`-layout-verdict.mjs`,
// `video-read-steps.mjs`/`-steps-verdict.mjs`): the stage's own module derives, the `-verdict` module
// grades. Nothing about the grading changed in the move except the mechanical-row check below.
//
// THE RULE THIS PART EXISTS FOR (D4): while any gap stands open the read is `unverifiable`, never
// `pass`, however many measurements validated. It is enforced STRUCTURALLY — one `unverifiable()` per
// open gap, merged — and not by putting gaps in a denominator, which would make them numerically
// visible and change nothing about the colour.
//
// AND A LIST THAT OMITS A REFUSAL THIS TOOL PRODUCED IS A FAIL, not a warning. Four gap sources are
// mechanical (see `video-read-absence.mjs`), so "did the shot list actually get the shot" is
// decidable, and a decidable rule belongs in code rather than in a sentence asking an author to
// remember. The failure it refuses is a document that reads as a complete statement of what the
// footage cannot answer while the tool's own span-set refusal, scale disagreement, screen refusal or
// remainder claim is missing from it.
import { existsSync } from "node:fs";

import { absenceVerdict, readAbsenceList } from "./reference-absence.mjs";
import { unverifiable, verdict } from "./verdict.mjs";
import { gapJoin, gapNotApplicable } from "./video-read-record.mjs";

/**
 * Every problem that is about THIS read rather than about the document in general: a row the read's
 * own refusals owe and the list does not carry, and a rate the list claims that the read did not run
 * at. `absenceVerdict` requires `sweepFps`/`extraction` to be RECORDED; only the read knows whether
 * they are the right ones, and every absence claim in the document inherits them.
 */
export function mechanicalProblems(owed, doc, rec) {
  const p = [];
  const have = new Set((Array.isArray(doc?.gaps) ? doc.gaps : []).map((g) => g?.id));
  const missing = owed.filter((g) => !have.has(g.id));
  if (missing.length)
    p.push(
      `the list omits ${missing.length} row(s) this read's own refusals produced: ${missing
        .map((g) => `${g.id} [${g.limitKind}, ${g.source}]`)
        .join(
          "; ",
        )} — a shot list missing the shot the tool already refused for reads as a complete statement and is not one. Land them: \`video-read.mjs absence --dir <read-dir> --write\`.`,
    );
  const s = rec?.grids?.sweep;
  if (s?.fpsExtraction && doc?.sweepFps != null && Number(doc.sweepFps) !== Number(s.fpsExtraction))
    p.push(
      `the list records sweepFps ${doc.sweepFps} and this read swept at ${s.fpsExtraction} — every absence claim in the document inherits that rate, so a list carrying another one states its absences at a rate nobody measured`,
    );
  if (s?.extraction && doc?.extraction && doc.extraction !== s.extraction)
    p.push(
      `the list records extraction "${doc.extraction}" and this read's sweep grid names "${s.extraction}" — two frame sets with the same f_#### naming are indistinguishable, which has already put two agents on different images`,
    );
  return p;
}

/**
 * The absence list: `absenceVerdict` for the document's own validity, `mechanicalProblems` for its
 * agreement with this read, `gapJoin` for D3's join, and ONE `unverifiable` per open or
 * NOT-APPLICABLE gap. A `not-applicable` row BLOCKS its subject and does not delete it — it stays in
 * `of`, never reaches `checked`, and a measurement carrying its id is a fail. Dropping it from the
 * tally would make a read that answered nothing and a read that answered everything print the same
 * line.
 *
 * A MISSING list is `unverifiable` and a PRESENT-but-malformed one is a `fail`, and that split is
 * deliberate: "nobody has written it yet" is a state of the read, and "what is written is wrong" is a
 * defect in it. So the owed rows are REPORTED against a missing list and REFUSED against a present
 * one — running the derivation must never turn the honest third state into a failure.
 */
export function absencePart(file, measDoc, { owed = [], rec = null } = {}) {
  const unit = "gap(s)";
  const printed = [];
  if (!existsSync(file))
    return {
      parts: [
        unverifiable(
          `no absence-list.json — what the footage CANNOT answer is a deliverable equal in value to the extractions, and a read that reports only what it found is half a read${owedNote(owed)}`,
          { of: 0, unit },
        ),
      ],
      findings: [],
      printed,
    };

  const doc = readAbsenceList(file);
  const av = absenceVerdict(doc);
  const join = gapJoin(measDoc, doc);
  // ADVISORY here — /read-video gates nothing — and printed verbatim, because "production may not
  // start: N unresolved load-bearing coverage gaps" is exactly the sentence a user needs.
  printed.push(
    `absence list: productionMayStart=${av.productionMayStart} mayClaimComplete=${av.mayClaimComplete} (advisory — /read-video gates nothing)`,
  );
  for (const b of av.blockers) printed.push(`  blocker: ${b}`);
  for (const n of av.notes) printed.push(`  note: ${n}`);

  const bad = [...av.problems, ...join.problems, ...mechanicalProblems(owed, doc, rec)];
  if (bad.length)
    return {
      parts: [
        verdict({ status: "fail", checked: 0, of: join.gaps.length, unit, detail: bad.join("; ") }),
      ],
      findings: join.findings,
      printed,
    };

  const parts = [];
  for (const g of [...join.open, ...join.notApplicable])
    parts.push(
      unverifiable(
        gapNotApplicable(g)
          ? `gap "${g.id}" is NOT APPLICABLE (${g.notApplicableBecause}) — recorded, not removed: it stays in the census and no measurement may carry it`
          : `gap "${g.id}" [${g.limitKind}] is open (${g.disposition}): ${g.question} — remedy: ${g.remedy}`,
        { of: 1, unit },
      ),
    );
  const supplied = join.gaps.length - join.open.length - join.notApplicable.length;
  if (supplied > 0) parts.push(verdict({ status: "pass", checked: supplied, of: supplied, unit }));
  else if (!join.gaps.length)
    parts.push(
      verdict({
        status: "pass",
        checked: av.counts.families,
        of: av.counts.families,
        unit: "element family/families with a recorded coverage answer",
        detail: `${av.counts.coverageArguments} argued, ${av.counts.familiesWithoutArgument} recorded as having NONE`,
      }),
    );
  return { parts, findings: join.findings, printed };
}

const owedNote = (owed) =>
  owed.length
    ? `. This read's own refusals already owe it ${owed.length} row(s): ${owed.map((g) => g.id).join(", ")}`
    : "";
