// video-read-check-plan — the CONSUMER-side check (design D8): does a plan or story actually stand
// on this read, or does it only look like it does?
//
// THE HOLE THIS SITS BESIDE, STATED RATHER THAN PAPERED OVER. Nothing forces a downstream
// `/write-plan` to run this. The same shape has been caught before —
// `footage-refusals.mjs` held a whole safety property as predicates only the tests ever called — and
// the answer then was STRUCTURAL: `footage-intake.mjs` became a state machine that issues a token
// and refuses every downstream entry point without one. THAT MOVE IS NOT AVAILABLE HERE, and the
// reason is the tool's own definition: an intake token works because every consumer sits inside one
// lane and that lane owns its entry points. `/read-video` gates nothing and owns none of its
// consumers, so making this mandatory would mean making `/read-video` a gate — the one thing it is
// designed not to be. The structural half is therefore drawn on the PRODUCING side (the hand-off
// cannot render without a validate bound to its basis, and cannot render on fail or absent), and
// this half stays voluntary. If a downstream lane wants it enforced, the place is that lane's own
// agent file — a `check-plan` line in `.playdreams/workers/pd-implementer.md` — not a stronger
// sentence in a skill.
//
// AND WHAT STAYS PROSE, said plainly. This cannot tell whether the cited `M-###` is the RIGHT
// measurement for the constant beside it: `M-014` and `M-015` are equally well-formed citations and
// picking the wrong one produces a perfectly resolvable reference to the wrong number. Nor can it
// tell a value the plan INVENTED from one it measured when the author simply omitted the citation —
// which is why the numeric-literal tally is a COUNT and never a refusal. Both remain plan-review
// criteria, and neither is dressed up as a check.
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

import { ABSENCE_LIST, readAbsenceList } from "./reference-absence.mjs";
import { validIds } from "./reference-measurements.mjs";
import { absent, EXIT, merge, unverifiable, verdict } from "./verdict.mjs";
import { need, parseArgv } from "./video-read-argv.mjs";
import { driftedRecords } from "./video-read-handoff-verdict.mjs";
import { basisFor, containedPath } from "./video-read-primitives.mjs";
import { gapNotApplicable, gapOpen, loadRecord } from "./video-read-record.mjs";

const listOf = (x) => (Array.isArray(x) ? x : []);

const MEASUREMENT_RE = /\bM-\d{3,}\b/g;
/** The same pattern without `g`: a global regex's `.test` carries `lastIndex` between calls,
 *  and a stateful predicate inside a filter silently skips every other match. */
const HAS_MEASUREMENT = /\bM-\d{3,}\b/;
const BASIS_RE = /^\s*BASIS:\s*([0-9a-f]{12})\b/m;
/** Bare integers and decimals. Anything glued to a word or a hyphen (`M-001`, `f_00870`, `clip-01`,
 *  a sha) is not a constant a plan committed to, and counting it would drown the signal. */
const LITERAL_RE = /(?<![\w.-])\d+(?:\.\d+)?(?![\w-])/;

/**
 * The CLOSED vocabulary that turns "here is the number" into "I picked this". A gap id beside a
 * number is refused UNLESS one of these words is on the same line, and the list is printed in the
 * refusal so an author can satisfy it deliberately rather than by guessing at a tone.
 *
 * A TEXT LINT THAT REFUSES IS NOT NEW HERE: `absenceRateProblems` (`reference-absence.mjs:107`)
 * already refuses an absence claim whose own text carries no rate qualifier, for the same reason —
 * the decidable half of a discipline belongs in code, and the prose half is what is left over.
 */
export const PICKED_MARKERS = Object.freeze([
  "picked",
  "pick",
  "chose",
  "chosen",
  "assumed",
  "assumption",
  "design decision",
  "not measured",
  "unmeasured",
  "unresolved",
  "placeholder",
  "guess",
]);
const PICKED_RE = new RegExp(`\\b(${PICKED_MARKERS.join("|")})`, "i");

/**
 * The lines of a PASTED hand-off block, which a plan is supposed to carry verbatim (D8 rule 3).
 * Its own SOURCE / GRID / SPANS lines are dense with numbers and carry no `M-###`, so counting them
 * as uncited constants would make the tally say more about the paste than about the plan.
 */
export function pastedBlockLines(lines) {
  const inside = new Set();
  let open = false;
  for (const [i, l] of lines.entries()) {
    if (/^READ:\s/.test(l)) open = true;
    if (!open) continue;
    inside.add(i);
    // The block's tail is `NEXT:` plus its indented continuations; the first line after it that is
    // neither closes the paste.
    if (/^NEXT:/.test(l)) open = "tail";
    else if (open === "tail" && !/^\s/.test(l)) {
      inside.delete(i);
      open = false;
    }
  }
  return inside;
}

/**
 * Every pasted hand-off block in a plan, keyed by the READ id it carries (Task 1.6): a plan may paste
 * more than one read's block, and each is scoped to its own read so an `M-###` valid in one is not
 * graded against another's ledger. A block spans the lines `pastedBlockLines` marks (the `READ:` line
 * through the `NEXT:` tail); its `BASIS:` hash belongs to that block alone. The id is the first token
 * after `READ:` — the `clipId` the renderer prints (`READ: <clipId>  —  <readRoot>`), which equals
 * `basename(readRoot)` because a read lives at `videoReadDir(clipId)`.
 */
export function readBlocks(lines) {
  const blocks = new Map();
  let cur = null; // the block being filled
  let phase = null; // "body" | "tail"
  for (const [i, l] of lines.entries()) {
    const rm = /^READ:\s+(\S+)/.exec(l);
    if (rm) {
      cur = { id: rm[1], lines: new Set([i]), basis: null };
      blocks.set(rm[1], cur); // a duplicated id keeps the LAST block, which is the one a re-paste means
      phase = "body";
      continue;
    }
    if (!cur) continue;
    // In the NEXT tail, the first non-indented line closes the block and is NOT part of it.
    if (phase === "tail" && !/^\s/.test(l)) {
      cur = null;
      phase = null;
      continue;
    }
    cur.lines.add(i);
    const bm = /^\s*BASIS:\s*([0-9a-f]{12})\b/.exec(l);
    if (bm) cur.basis = bm[1];
    if (/^NEXT:/.test(l)) phase = "tail";
  }
  return blocks;
}

/** The read ids a plan DECLARES a dependency on — one per pasted hand-off block. */
export const readIdsDeclared = (text) => [...readBlocks(String(text ?? "").split(/\r?\n/)).keys()];

// ── the three checks ─────────────────────────────────────────────────────────

/**
 * Every identifier the plan cites, graded.
 *
 *   an `M-###` that is not a valid id in THIS read's ledger        -> fail
 *   an open or not-applicable gap id cited as though it were measured (a number on the same line
 *   and no marker from the closed vocabulary above)                -> fail
 *
 * ONE PART, not two, and deliberately: the population is what the plan CITES. Split in two, the gap
 * half is vacuous on every read that has no open gap — and a read with no open gap is exactly the
 * read that graded `pass`, so the split would print `[?]` over the healthiest case there is.
 */
export function citationPart(text, { ids, gaps, lines, pasted }) {
  const unit = "cited identifier(s)";
  const known = new Set(ids);
  const bad = [];
  let cited = 0;
  let ok = 0;

  for (const m of text.match(MEASUREMENT_RE) ?? []) {
    cited++;
    if (known.has(m)) ok++;
    else
      bad.push(
        `the plan cites ${m}, which is not a valid measurement id in this read's ledger (${known.size} valid: ${[...known].slice(0, 8).join(", ") || "none"}) — a citation that resolves to nothing reads as a measured number and is not one`,
      );
  }
  for (const g of gaps)
    for (const [i, line] of lines.entries()) {
      // The UNRESOLVED block PRINTS every open gap id, with its question and usually a number in it.
      // Grading the paste would refuse every plan that followed the instruction to paste the block.
      if (pasted.has(i) || !line.includes(g.id)) continue;
      cited++;
      if (!LITERAL_RE.test(line) || PICKED_RE.test(line)) {
        ok++;
        continue;
      }
      bad.push(
        `line ${i + 1} names ${g.notApplicable ? "NOT-APPLICABLE" : "open"} gap "${g.id}" beside a number and says nothing about having picked it: ${JSON.stringify(line.trim().slice(0, 120))} — nothing in UNRESOLVED or NOT APPLICABLE may be built as though it were measured. Pick the value, cite the gap id, and say so on that line (any of: ${PICKED_MARKERS.join(", ")}).`,
      );
    }

  if (!cited)
    return unverifiable(
      "the plan cites no M-### and names no gap from this read — every numeric constant a plan commits to owes a citation, so a plan that cites nothing has not been checked against this read at all",
      { of: 0, unit },
    );
  if (bad.length)
    return verdict({ status: "fail", checked: ok, of: cited, unit, detail: bad.join(" | ") });
  return verdict({ status: "pass", checked: ok, of: cited, unit });
}

/**
 * The `BASIS:` line, against the read's CURRENT basis hash. Drift is `unverifiable` and never a
 * fail: the plan may have been perfectly true when it was written, and what changed is the read.
 * When the hash names a block this read actually delivered, the drift is reported per record.
 */
export function basisPart(text, readRoot, rec) {
  const unit = "basis binding(s)";
  const now = basisFor(readRoot);
  const m = text.match(BASIS_RE);
  if (!m)
    return unverifiable(
      `the plan carries no "BASIS: <hash>" line, so it names no version of this read — paste the hand-off block rather than referencing it (the read is at basis ${now.short})`,
      { of: 1, unit },
    );
  if (m[1] === now.short)
    return verdict({ status: "pass", checked: 1, of: 1, unit, detail: `basis ${now.short}` });
  const stored = listOf(rec?.handoffs).find((h) => String(h?.basisHash ?? "").startsWith(m[1]));
  const moved = stored ? driftedRecords(stored.files, now.files) : [];
  return unverifiable(
    `the plan stands on basis ${m[1]} and this read is now at ${now.short}${
      stored
        ? ` — ${moved.length} record(s) moved since that block was delivered: ${moved.join("; ")}`
        : " — no hand-off of that basis was ever delivered from this read, so what the plan stands on cannot be reconstructed here"
    }. Re-validate, re-hand-off, and re-check the plan against the new block.`,
    { of: 1, unit },
  );
}

/** Reported as a COUNT, never a refusal (D8). It is a prompt to look, not a verdict: it cannot tell
 *  a value the plan invented from one it measured and forgot to cite. */
export function literalReport(lines, pasted) {
  const rows = lines
    .map((l, i) => ({ l, i }))
    .filter(({ l }) => LITERAL_RE.test(l) && !HAS_MEASUREMENT.test(l));
  const own = rows.filter(({ i }) => !pasted.has(i));
  return {
    total: rows.length,
    own: own.length,
    lines: own.map(({ i }) => i + 1),
    line: `${own.length} line(s) outside the pasted hand-off carry a numeric literal and no M-### (${rows.length - own.length} more inside the block, which is expected)${own.length ? `: line(s) ${own.map(({ i }) => i + 1).join(", ")}` : ""} — a constant with no citation is a DESIGN DECISION and the plan must label it as one. This is a count, not a refusal.`,
  };
}

// ── the verdict, scoped to ONE read ───────────────────────────────────────────

/**
 * Grade a plan against ONE read (Task 1.6): only the hand-off block whose `READ:` id equals
 * `basename(readRoot)`, plus the plan lines outside EVERY block. Every other block's lines are dropped
 * before grading; a plan with no block for this read is `unverifiable` ("declares no dependency"),
 * never a fail. Does its own I/O so a caller (the CLI or plan-lint) passes only `{ readRoot, text }`.
 */
export function checkPlanVerdict({ readRoot, text }) {
  const rec = loadRecord(readRoot);
  if (!rec)
    return {
      v: absent(`${readRoot} holds no read.json — there is no read to check a plan against`, {
        unit: "read record(s)",
      }),
    };
  const id = path.basename(readRoot);
  const lines = String(text ?? "").split(/\r?\n/);
  const blocks = readBlocks(lines);
  if (!blocks.has(id))
    return {
      v: unverifiable(
        `the plan declares no dependency on read "${id}" — it carries no "READ: ${id}" hand-off block, so nothing bound to this read is here to check`,
        { of: 0, unit: "plan check(s)" },
      ),
    };
  // Scope: drop every OTHER read's block; keep this read's block plus the lines outside all blocks.
  const others = new Set();
  for (const [k, b] of blocks) if (k !== id) for (const n of b.lines) others.add(n);
  const scoped = lines.filter((_, i) => !others.has(i));
  const scopedText = scoped.join("\n");
  const pasted = pastedBlockLines(scoped);
  const absenceDoc = readAbsenceList(containedPath(readRoot, path.basename(ABSENCE_LIST)));
  const gaps = listOf(absenceDoc?.gaps)
    .filter((g) => g?.id && (gapOpen(g) || gapNotApplicable(g)))
    .map((g) => ({ id: g.id, notApplicable: gapNotApplicable(g) }));
  const report = literalReport(scoped, pasted);
  const parts = [
    citationPart(scopedText, {
      ids: validIds(containedPath(readRoot, "measurements.json")),
      gaps,
      lines: scoped,
      pasted,
    }),
    basisPart(scopedText, readRoot, rec),
  ];
  // `merge` composes its reason from the `unverifiable`/`absent` parts ONLY (`verdict.mjs:194`), so a
  // failing part's own detail would vanish from the printed line and check-plan would refuse without
  // saying what it refused.
  const why = parts.filter((p) => p.status === "fail" && p.detail).map((p) => p.detail);
  const v = merge(parts, { unit: "plan check(s)", detail: why.join(" | ") || undefined });
  return { v, report };
}

// ── the subcommand ───────────────────────────────────────────────────────────

export function checkPlanCmd(argv) {
  const a = parseArgv("check-plan", argv);
  const readRoot = path.resolve(need(a, "dir", "check-plan"));
  const planPath = path.resolve(need(a, "plan", "check-plan"));
  if (!existsSync(planPath))
    return {
      code: EXIT.absent,
      v: absent(`${planPath} does not exist — the plan the invocation DECLARED is not there`, {
        unit: "plan file(s)",
      }),
    };
  const { v, report } = checkPlanVerdict({ readRoot, text: readFileSync(planPath, "utf8") });
  if (report) console.error(`[video-read] ${report.line}`);
  return { code: EXIT[v.status], v, report };
}
