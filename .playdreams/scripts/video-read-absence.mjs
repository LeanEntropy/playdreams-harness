// video-read-absence — the absence list's own stage (S5, design D9): where the gap rows COME FROM,
// and the blocks the hand-off renders them into.
//
// A READ THAT REPORTS ONLY WHAT IT FOUND IS HALF A READ. What the footage cannot answer is the shot
// list for the next recording, and classifying each gap on `LIMIT_KINDS` is what tells a user whether
// a SECOND VIDEO would close it (`coverage`), whether looking harder would (`resolution`), whether
// the element exists and this recording simply did not show it (`unfilmed`), or whether nothing ever
// will (`observability`). Deriving a gap is judgement and stays with the skill; four sources are
// MECHANICAL, and those are required rather than asked for:
//
//   S3  the span-set refusal      -> coverage    `rec.spanSet.gap`, built by `spanSetGap`
//   S4  a two-scale disagreement  -> resolution  built by `countScaleGap`
//   S4  a screen-identity refusal -> coverage when the screen was never framed at all,
//                                    unfilmed when it WAS framed but not in the declared state
//   S2  a `remainderOnly` claim   -> unfilmed    the footage held no start-anchored frame for it
//
// THE FIRST TWO ARE LANDED VERBATIM, never re-derived. Both were emitted at their own refusal site in
// `absence-list.json`'s vocabulary precisely so this stage could carry them across unchanged — a row
// rebuilt here from a remembered refusal is a second statement of the same fact, free to drift from
// the one the user was shown.
//
// EVERY GENERATED QUESTION CARRIES ITS RATE. "Absent" always means "absent AT THE SWEEP RATE", and
// `absenceRateProblems` (`reference-absence.mjs:107`) lints for exactly that — so the rate phrase is
// built in rather than left to whoever pastes the row.
import path from "node:path";

import { ABSENCE_LIST, readAbsenceList } from "./reference-absence.mjs";
import { loadMeasurements } from "./reference-measurements.mjs";
import { absent, EXIT, verdict } from "./verdict.mjs";
import { need, parseArgv } from "./video-read-argv.mjs";
import { readLayout } from "./video-read-layout.mjs";
import { countScaleGap } from "./video-read-layout-verdict.mjs";
import { containedPath, contains, ID_MAX, refuse, writeAtomic } from "./video-read-primitives.mjs";
import { gapNotApplicable, gapOpen, loadRecord } from "./video-read-record.mjs";
import { screenIdentityPart } from "./video-read-screen-verdict.mjs";

const ABSENCE_FILE = path.basename(ABSENCE_LIST);
const measurementsOf = (doc) => (Array.isArray(doc?.measurements) ? doc.measurements : []);

/** The same kebab shape `idProblems` enforces, applied to text this module composes rather than to
 *  text a human typed — a screen id comes out of `layout.json` and is not bound by that regex. */
export function slug(s) {
  const out = String(s ?? "")
    .normalize("NFKD")
    .replace(/[^\x20-\x7E]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, ID_MAX)
    .replace(/-+$/, "");
  return out || "unnamed";
}

/** "at 30fps over sweep-01", or the rate-qualifier phrase that survives the lint when no sweep has
 *  run yet. Never omitted: a claim of absence with no rate on it means nothing. */
export function ratePhrase(rec) {
  const s = rec?.grids?.sweep;
  return s?.fpsExtraction ? `at ${s.fpsExtraction}fps over ${s.extraction}` : "at the sweep rate";
}

/**
 * D9's third mechanical source — a screen-identity refusal (D10a), classified into its two kinds
 * because they are closed by different things and that difference IS the deliverable.
 *
 *   never-framed  the declaration names a screen that is not in this read's own `layout.json`, so
 *                 nothing the analyser identified in the sampled frames is it -> `coverage`: new
 *                 footage closes it and nothing else does.
 *   wrong-state   the screen is in the layout and the cited frame's pixels do not carry the declared
 *                 census or readouts -> `unfilmed`: the screen exists, this recording did not hold it
 *                 in that state.
 *
 * NO `subjectKind`. The join's rule 3 keys a FINDING on `subjectKind` + a shared token with the
 * question, and a screen is not a measurement kind — claiming one would make the heuristic fire on
 * every measurement of that kind for no reason.
 */
export function screenGap(r, rec) {
  const never = r?.kind === "never-framed";
  const id = r?.screenId ?? "?";
  const rate = ratePhrase(rec);
  return {
    id: slug(`${never ? "screen-unframed" : "screen-state-unfilmed"}-${id}`),
    question: never
      ? `Does this recording ever frame the screen "${id}"? ${r?.where} emits a number off it, and no screen sampled ${rate} was identified as it in this read's own layout.json.`
      : `Was the screen "${id}" ever filmed in the state ${r?.where} declares? The cited frame resolves and its pixels do not carry the declared census/readouts, sampled ${rate}: ${r?.reason}`,
    limitKind: never ? "coverage" : "unfilmed",
    remedy: never
      ? `Supply footage that frames "${id}", or withdraw every number standing on it — a number read off a screen the camera did not hold is a number about something else.`
      : `Find the frame that holds "${id}" in that state — a finer sweep of the same recording, or footage that reaches it — or re-declare the census and readouts to what the footage actually shows.`,
    disposition: "open",
    loadBearing: true,
    source: "video-read.screenIdentity",
  };
}

/**
 * D9's fourth mechanical source — a structure claim recorded `remainderOnly` (D3b).
 *
 * `reference-measurements.mjs:1696-1706` accepts `remainderOnly: true` as an HONEST record: a count
 * taken from a segment that did not begin at a level start measures what REMAINED. It is valid and it
 * stands. What it is not is the authored size, and the difference between those two is exactly a gap
 * — one that a start frame with the game's own progress readout on it would close.
 *
 * NO `subjectKind` here either, and for a sharper reason: the record this row names is the very
 * measurement that is allowed to stand, and its `what` is quoted in the question, so keying rule 3 on
 * `structure` would report a self-referential finding on every honest remainder claim.
 */
export function remainderGap(m, rec) {
  return {
    id: slug(`remainder-only-${m?.id}`),
    question: `What is the AUTHORED size of "${m?.what}"? ${m?.id} is recorded remainderOnly, so its number measures what REMAINED at the cited frame — the footage sampled ${ratePhrase(rec)} held no level-start frame carrying the game's own progress readout for it.`,
    limitKind: "unfilmed",
    remedy:
      "Footage containing the level's opening frame with the progress readout legible on it, so the claim can be re-taken as startAnchored:true citing that readout. Until then the number is a remainder and must never be published as an initial count.",
    disposition: "open",
    loadBearing: true,
    source: "video-read.remainderOnly",
  };
}

/**
 * Every gap row this read's own refusals OWE the list, in one place, deduplicated by id — two
 * measurements standing on one unframed screen are one gap, not two.
 */
export function owedGaps({ rec, measDoc, screenRefusals = [] }) {
  const out = [];
  if (rec?.spanSet?.gap) out.push(rec.spanSet.gap); // S3, verbatim
  for (const m of measurementsOf(measDoc)) {
    const scales = Array.isArray(m?.scales) ? m.scales : [];
    if (m?.countBearing === true && scales.length >= 2)
      if (new Set(scales.map((s) => s?.count)).size > 1) out.push(countScaleGap(m, scales)); // S4
    if (m?.remainderOnly === true) out.push(remainderGap(m, rec));
  }
  for (const r of screenRefusals) out.push(screenGap(r, rec));
  const byId = new Map();
  for (const g of out) if (!byId.has(g.id)) byId.set(g.id, g);
  return [...byId.values()];
}

/** The same derivation from a read directory alone — what the `absence` subcommand runs, and the one
 *  path that has to re-decode frames to get the screen refusals `validate` collects as it grades. */
export function owedGapsFor(readRoot, rec) {
  const measDoc = loadMeasurements(containedPath(readRoot, "measurements.json")).doc;
  const screenRefusals = [];
  screenIdentityPart(measDoc, rec, readLayout(readRoot, "layout"), {
    registryPath: containedPath(readRoot, "extractions.json"),
    readRoot,
    contains,
    collect: screenRefusals,
  });
  return { owed: owedGaps({ rec, measDoc, screenRefusals }), measDoc };
}

/**
 * The hand-off's three absence blocks, as DATA (D8's UNRESOLVED / NOT APPLICABLE / ABSENT AT). S6
 * renders them; the rows, their order and the rate line are decided here so the renderer cannot
 * quietly drop one — D3's join rule 4 is "every open gap appears in the hand-off by its id".
 */
export function absenceBlocks(doc, rec) {
  const gaps = Array.isArray(doc?.gaps) ? doc.gaps : [];
  const fps = doc?.sweepFps ?? rec?.grids?.sweep?.fpsExtraction ?? null;
  const extraction = doc?.extraction ?? rec?.grids?.sweep?.extraction ?? null;
  return {
    unresolved: gaps
      .filter((g) => gapOpen(g) && !gapNotApplicable(g))
      .map(({ id, limitKind, question, remedy, disposition }) => ({
        id,
        limitKind,
        question,
        remedy,
        disposition,
      })),
    notApplicable: gaps
      .filter(gapNotApplicable)
      .map((g) => ({ id: g.id, question: g.question, because: g.notApplicableBecause ?? null })),
    absentAt: {
      sweepFps: fps,
      extraction,
      line:
        fps && extraction
          ? `ABSENT AT: ${fps}fps over ${extraction}. Every "not there" above means "not there at this rate".`
          : 'ABSENT AT: (unrecorded) — the list records no sweep rate, so every "not there" in it means nothing.',
    },
  };
}

// ── the subcommand ───────────────────────────────────────────────────────────
// `absence --dir <read>` reports which of the read's own refusals the list is still missing;
// `--write` lands them. It MERGES BY ID and never touches a row that is already there: a disposition
// the author moved to `supplied`, a `notApplicable` they recorded, a question they rewrote — all
// survive a re-run. It also never CREATES the list: the absence list is authored, not seeded
// (`video-read.mjs template gap` prints the shape), and seeding a skeleton whose citations are null
// would turn the honest "no list yet" (`unverifiable`) into a malformed one (`fail`).
export function absenceCmd(argv) {
  const a = parseArgv("absence", argv);
  const readRoot = path.resolve(need(a, "dir", "absence"));
  const rec = loadRecord(readRoot);
  if (!rec)
    return {
      code: EXIT.absent,
      v: absent(`${readRoot} holds no read.json — run "init" before "absence"`, {
        unit: "read record(s)",
      }),
    };
  const file = containedPath(readRoot, ABSENCE_FILE);
  const doc = readAbsenceList(file);
  const { owed } = owedGapsFor(readRoot, rec);
  const say = (l) => console.log(`[video-read] ${l}`);
  say(`${owed.length} mechanical gap row(s) derived from this read's own refusals:`);
  for (const g of owed) say(`  ${g.id}  [${g.limitKind}]  <- ${g.source}`);

  if (!doc) {
    if (a.write)
      refuse(
        `${file} does not exist. The absence list is AUTHORED, not seeded — "video-read.mjs template gap" prints the shape to fill. The mechanical rows merge into a list somebody wrote; a seeded skeleton with null citations would grade this read \`fail\` instead of the honest \`unverifiable\`.`,
      );
    say(`no ${ABSENCE_FILE} yet — author one, then re-run with --write to land the rows above.`);
    return { code: EXIT.pass, v: null };
  }

  const have = new Set((Array.isArray(doc.gaps) ? doc.gaps : []).map((g) => g?.id));
  const missing = owed.filter((g) => !have.has(g.id));
  if (!a.write) {
    say(
      missing.length
        ? `${missing.length} row(s) are NOT in ${ABSENCE_FILE}: ${missing.map((g) => g.id).join(", ")} — re-run with --write.`
        : `${ABSENCE_FILE} already carries every one of them.`,
    );
    return missing.length
      ? {
          code: EXIT.fail,
          v: verdict({
            status: "fail",
            checked: owed.length - missing.length,
            of: owed.length,
            unit: "mechanical gap row(s)",
            detail: `${ABSENCE_FILE} omits ${missing.map((g) => g.id).join(", ")}`,
          }),
        }
      : { code: EXIT.pass, v: null };
  }

  const next = { ...doc, gaps: [...(Array.isArray(doc.gaps) ? doc.gaps : []), ...missing] };
  const filled = [];
  const sweep = rec?.grids?.sweep;
  if (sweep?.fpsExtraction && next.sweepFps == null) {
    next.sweepFps = sweep.fpsExtraction;
    filled.push(`sweepFps=${next.sweepFps}`);
  }
  if (sweep?.extraction && !next.extraction) {
    next.extraction = sweep.extraction;
    filled.push(`extraction=${next.extraction}`);
  }
  writeAtomic(file, `${JSON.stringify(next, null, 2)}\n`);
  say(
    `[V] landed ${missing.length} row(s) in ${ABSENCE_FILE}${filled.length ? ` and filled ${filled.join(", ")}` : ""} — existing rows untouched.`,
  );
  return { code: EXIT.pass, v: null };
}
