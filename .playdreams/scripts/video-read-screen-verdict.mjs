// video-read-screen-verdict — D10a, as a verdict part: no number is emitted off a frame whose
// identity was not declared and then checked against its pixels.
//
// ITS OWN FILE, and the seam is real rather than a line-count accident: every other part of the read
// grades a DOCUMENT — a registry, a ledger, a grid, a count — and this one is the only part that
// decodes an image and looks at it. It is also the only part with an injectable frame loader, which
// is what keeps the whole suite runnable with no ffmpeg, no video and no PNG.
//
// WHY A MISSING DECLARATION IS A `fail` AND NOT AN `unverifiable`. The hand-off renders on
// `unverifiable` (D8 step 3) and refuses only on `fail`, so grading an undeclared frame softly would
// deliver exactly the number this precondition exists to withhold. "The right property on the wrong
// frame" is the single most repeated failure of the prior exercise — a tile count on a frame with no
// evidence a level had started, two people measuring `f_0040` from two different extractions and
// disagreeing while both citations were correct, two art crops off a frame whose own HUD read
// Level 2 in a game that themes per level. Every one of those citations resolved.
//
// WHY THE FIELD IS `screenDecl` AND NOT `screen`. `screen` was already taken, by a rule this module
// does not own: `uiElementProblems` (`reference-measurements.mjs:317`) requires a `kind:
// "ui-element"` record to name its `screen` as a non-empty STRING — the screens-flowchart inventory
// id — and that rule predates this tool and is read by the reference lane
// (`ui-comparison.mjs:137`, `ui-screen-verdict.mjs:169`). Declaring the D10a object on the same key
// made the two validators refuse each other, so `kind: "ui-element"` could not be authored in a
// read ledger at all, and the containment was a sentence in the skill asking authors not to try —
// exactly the prompt-instead-of-code shape doctrine Non-negotiable #8 forbids. Renaming OUR side
// makes both rules satisfiable at once by one record: `screen` names the screen, `screenDecl`
// declares what the cited frame must show.
import { readFileSync } from "node:fs";

import { decodePng } from "./png-codec.mjs";
import { unverifiable, verdict } from "./verdict.mjs";
import { resolveCitation } from "./video-read-citation.mjs";
import { screenIdentity } from "./video-read-frame.mjs";
import { layoutIndex } from "./video-read-layout.mjs";

const decodeFrame = (p) => {
  try {
    return decodePng(readFileSync(p));
  } catch {
    return null;
  }
};

/**
 * Every emitted number stands on a DECLARED screen — an expected element census and the expected
 * state readouts — and the declaration is checked against the cited frame's pixels.
 *
 * The declaration is calibration-free by construction and that is what makes it general: the census
 * bands are components of the read's OWN layout, and the readouts are strings a human read off the
 * frame (D3b). Nothing here is a constant lifted from another game's corpus, which is precisely the
 * hazard `footage-level-anchor.mjs`'s `CALIBRATIONS` records at its own source.
 *
 * `opts.collect`, when given an array, receives the two refusals that are FOOTAGE LIMITS rather than
 * authoring omissions — a screen this recording never framed, and a screen it framed but not in the
 * declared state. S5 turns them into `coverage` and `unfilmed` gap rows; deriving the row from what
 * was actually graded is what keeps the two from drifting apart. An undeclared screen is deliberately
 * NOT collected: no footage closes a declaration nobody wrote.
 */
export function screenIdentityPart(measurementsDoc, rec, layoutDoc, opts = {}) {
  const unit = "screen declaration(s)";
  const { loadFrame = decodeFrame, collect = null } = opts;
  const list = Array.isArray(measurementsDoc?.measurements) ? measurementsDoc.measurements : [];
  if (!list.length)
    return unverifiable("no measurement has been emitted, so no screen declaration was checked", {
      of: 0,
      unit,
    });
  const grid = rec?.grids?.layout;
  if (!layoutDoc || !grid)
    return unverifiable(
      `${list.length} measurement(s) are on the record and there is no default-scale layout to take a census band from — the census comes from the read's OWN layout, never from a remembered box`,
      { of: list.length, unit },
    );

  const index = layoutIndex(layoutDoc);
  const bad = [];
  const soft = [];
  const seen = new Map();
  let ok = 0;
  for (const [i, m] of list.entries()) {
    const where = `measurements[${m?.id ?? i}]`;
    const d = m?.screenDecl;
    if (!d || typeof d !== "object") {
      bad.push(
        `${where} emits a number and declares no screen — add \`screenDecl: {screenId, census[], readouts[]}\`. An undeclared frame cannot be checked at all, and "the right property on the wrong frame" is the failure this refuses`,
      );
      continue;
    }
    const entry = index.get(d.screenId);
    if (!entry) {
      bad.push(
        `${where}.screenDecl names screenId ${JSON.stringify(d.screenId ?? null)}, which is not a screen of this read's layout.json`,
      );
      collect?.push({ kind: "never-framed", screenId: d.screenId ?? null, where });
      continue;
    }
    if (!Array.isArray(d.census) || !d.census.length || !Array.isArray(d.readouts)) {
      bad.push(
        `${where}.screenDecl owes a non-empty census[] and a readouts[] array (empty is a permitted answer, absent is not) — the expected element census and the expected state readouts are what make the declaration checkable`,
      );
      continue;
    }
    const r = resolveCitation(m.citation, opts);
    if (!r.ok) {
      soft.push(
        `${where}: the cited frame does not resolve (${r.refusal}: ${r.reason}), so its pixels could not be checked`,
      );
      continue;
    }
    // One decode per (frame, declaration): a batch is exactly the records that declare the same
    // screen on the same frame, and re-reading the PNG once per record would be the same answer at
    // N times the cost.
    const key = `${r.absPath}|${JSON.stringify(d)}`;
    const got =
      seen.get(key) ?? screenIdentity(loadFrame(r.absPath), d, { screen: entry.screen, grid });
    seen.set(key, got);
    if (got.unverifiable) soft.push(`${where}: ${got.reason}`);
    else if (got.ok) ok++;
    else {
      bad.push(`${where} on ${r.file}: ${got.reasons.join("; ")}`);
      collect?.push({
        kind: "wrong-state",
        screenId: d.screenId,
        where,
        reason: got.reasons.join("; "),
      });
    }
  }

  const of = list.length;
  if (bad.length)
    return verdict({ status: "fail", checked: ok, of, unit, detail: bad.join(" | ") });
  if (soft.length) return unverifiable(soft.join(" | "), { checked: ok, of, unit });
  return verdict({ status: "pass", checked: ok, of, unit });
}
