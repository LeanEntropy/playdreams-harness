// video-read-handoff-verdict — whether a hand-off may be delivered at all, and whether one already
// delivered still stands (design D8 steps 1-4).
//
// THE SEAM. `video-read-handoff.mjs` renders the text; this module decides. Same split the tree
// already uses three times (`-layout`/`-layout-verdict`, `-steps`/`-steps-verdict`,
// `-absence`/`-absence-verdict`): the stage derives, the `-verdict` grades.
//
// THE THREE REFUSALS THAT MAKE THE BLOCK MEAN SOMETHING, all on the PRODUCING side — the only side
// this tool owns, because `/read-video` gates nothing and does not own `/write-plan`:
//
//   stale basis   refused unless a `validate` was recorded against THIS basis hash. Refused, with
//                 "re-run validate" — never rendered with a warning. That is what makes D4's
//                 validation a hard step rather than a documented one.
//   fail/absent   a read whose records are invalid, or whose citations do not resolve, delivers
//                 nothing (exit 1 / 3). `unverifiable` DOES deliver, MARKED (exit 2): a read with
//                 real numbers and one open question is the normal honest outcome, and its record is
//                 worth having as long as the marking travels with it.
//   drift         every delivered block is stored with the sha256 of each of the six records it
//                 stood on, so `--verify` names exactly WHICH one moved rather than "something did".
//
// WHY THE BASIS IS NOT CIRCULAR, since this is the part that has bitten twice. `read.json` is itself
// in the basis and BOTH `validate` and `handoff` append to it — so `validations` and `handoffs` are
// stripped before hashing (`BASIS_EXCLUDED_KEYS`), and a validate part that RECORDS (the byte
// witness) publishes its record BEFORE the hash is taken (`video-read-validate.mjs` saves, then
// hashes). Both rules already ship. If a hand-off ever refuses forever, THAT is where to look —
// neither is loosened to make it emit.
import { existsSync, mkdirSync } from "node:fs";
import path from "node:path";

import { ABSENCE_LIST, readAbsenceList } from "./reference-absence.mjs";
import { loadMeasurements } from "./reference-measurements.mjs";
import { loadSpans } from "./reference-spans.mjs";
import { absent, EXIT, verdict } from "./verdict.mjs";
import { need, parseArgv } from "./video-read-argv.mjs";
import { renderHandoff } from "./video-read-handoff.mjs";
import { BASIS_FILES, basisFor, containedPath, writeAtomic } from "./video-read-primitives.mjs";
import { loadRecord, saveRecord } from "./video-read-record.mjs";

const ABSENCE_FILE = path.basename(ABSENCE_LIST);
const listOf = (x) => (Array.isArray(x) ? x : []);
const UNIT = "hand-off(s)";

/** Colons are illegal in a Windows filename, so the ISO stamp is compacted, never pasted raw. */
export const utcStamp = (d = new Date()) =>
  d
    .toISOString()
    .replace(/[-:]/g, "")
    .replace(/\.\d+Z$/, "Z");

/** The read's three authored documents, loaded once for the renderer. */
export function handoffDocs(readRoot) {
  return {
    spans: loadSpans(containedPath(readRoot, "spans.json")),
    measurements: loadMeasurements(containedPath(readRoot, "measurements.json")).doc,
    absence: readAbsenceList(containedPath(readRoot, ABSENCE_FILE)),
  };
}

/**
 * The validation this hand-off may stand on: the LAST one recorded against the current basis hash,
 * or `null`. D8 step 2 in one expression — and the reason it is an exact hash match rather than a
 * "most recent validate" is that the second reading is what a stale hand-off looks like.
 */
export const boundValidation = (rec, basisHash) =>
  listOf(rec?.validations)
    .filter((x) => x?.basisHash === basisHash)
    .pop() ?? null;

/** Which of the six records moved since a stored hand-off. Named individually, because "something
 *  changed" sends a reader through all six and "measurements.json changed" sends them to one. */
export function driftedRecords(stored, current) {
  return BASIS_FILES.filter((n) => (stored?.[n] ?? null) !== current[n]).map(
    (n) => `${n}: ${stored?.[n] ?? "(not recorded)"} -> ${current[n]}`,
  );
}

// ── the subcommand ───────────────────────────────────────────────────────────

export function handoffCmd(argv) {
  const a = parseArgv("handoff", argv);
  if (a.verify) return verifyHandoff(a);
  const readRoot = path.resolve(need(a, "dir", "handoff"));
  const rec = loadRecord(readRoot);
  if (!rec)
    return {
      code: EXIT.absent,
      v: absent(`${readRoot} holds no read.json — run "init" before "handoff"`, {
        unit: "read record(s)",
      }),
    };

  const basis = basisFor(readRoot);
  const bound = boundValidation(rec, basis.hash);
  if (!bound)
    return {
      code: EXIT.fail,
      v: verdict({
        status: "fail",
        checked: 0,
        of: 1,
        unit: UNIT,
        detail: `no validate was recorded against basis ${basis.short} (${listOf(rec.validations).length} validation(s) on record, none of them against it) — re-run \`video-read.mjs validate --dir ${readRoot}\`. A stale hand-off is REFUSED, not marked: the block would name numbers nobody checked against the records they cite.`,
      }),
    };
  if (bound.status === "fail" || bound.status === "absent") return refusedBy(bound, basis);

  const text = renderHandoff(readRoot, rec, basis, bound, handoffDocs(readRoot));
  const dir = containedPath(readRoot, "handoffs");
  mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `${utcStamp()}-${basis.short}.txt`);
  writeAtomic(file, text);
  // `handoffs` is stripped from the basis (`BASIS_EXCLUDED_KEYS`), so appending here cannot move the
  // hash the block was just bound to — which is exactly what lets a second hand-off of one basis
  // exist, and what keeps this write from invalidating the validation it just consumed.
  rec.handoffs = [
    ...listOf(rec.handoffs),
    {
      file,
      basisHash: basis.hash,
      files: basis.files,
      verdict: bound.status,
      createdAtUtc: new Date().toISOString(),
    },
  ];
  saveRecord(readRoot, rec);
  console.log(text.trimEnd());
  console.error(`[video-read] stored: ${file}`);
  return {
    code: EXIT[bound.status],
    v: verdict({
      status: bound.status,
      checked: 1,
      of: 1,
      unit: UNIT,
      reason:
        bound.status === "unverifiable"
          ? `delivered and MARKED: the validate bound to basis ${basis.short} could not decide ${(bound.of ?? 0) - bound.checked} of its ${bound.of ?? "unknown"} subject(s). The UNRESOLVED block is the shot list — nothing in it may be built as though it were measured.`
          : undefined,
      detail: `stored at ${file}`,
    }),
  };
}

/** D8 step 3's two refusals, each keeping its OWN status: `absent` and `fail` have opposite
 *  remedies — produce the declared input, versus repair what is there — and collapsing them is how
 *  a missing ledger comes to read as a note. */
function refusedBy(bound, basis) {
  const failed = bound.status === "fail";
  return {
    code: EXIT[bound.status],
    v: verdict({
      status: bound.status,
      checked: 0,
      of: 1,
      unit: UNIT,
      reason: failed
        ? undefined
        : `the validate bound to basis ${basis.short} graded ABSENT — a path this read DECLARED is not there. Produce it, or stop declaring it. No block is rendered.`,
      detail: failed
        ? `the validate bound to basis ${basis.short} graded FAIL (${bound.checked} of ${bound.of ?? "unknown"} checked) — a read whose records are invalid, or whose citations do not resolve, delivers nothing. Repair it and re-validate.`
        : undefined,
    }),
  };
}

/** Re-hash the six records and report whether a delivered block still stands on them. */
function verifyHandoff(a) {
  const file = path.resolve(a.verify);
  const unit = "basis record(s)";
  if (!existsSync(file))
    return {
      code: EXIT.absent,
      v: absent(`${file} does not exist — there is no delivered block to verify`, { unit }),
    };
  // A stored block lives at `<read>/handoffs/<file>`, so the read root is where it already is
  // rather than something the caller re-declares; `--dir` overrides for an unusual layout.
  const readRoot = a.dir ? path.resolve(a.dir) : path.resolve(path.dirname(file), "..");
  const rec = loadRecord(readRoot);
  if (!rec)
    return {
      code: EXIT.absent,
      v: absent(`${readRoot} holds no read.json — the block names no read this box can re-hash`, {
        unit,
      }),
    };
  const entry = listOf(rec.handoffs).find((h) => path.resolve(String(h?.file ?? "")) === file);
  if (!entry)
    return {
      code: EXIT.fail,
      v: verdict({
        status: "fail",
        checked: 0,
        of: 1,
        unit: "hand-off record(s)",
        detail: `read.json records no hand-off delivered at ${file} — an unrecorded block cannot be verified against anything, and a block this read never delivered is not this read's to vouch for.`,
      }),
    };

  const moved = driftedRecords(entry.files, basisFor(readRoot).files);
  if (moved.length)
    return {
      code: EXIT.fail,
      v: verdict({
        status: "fail",
        checked: BASIS_FILES.length - moved.length,
        of: BASIS_FILES.length,
        unit,
        detail: `${moved.length} of the six records changed since that block was delivered: ${moved.join("; ")} — the text is no longer a statement about this read. Re-validate, then re-hand-off.`,
      }),
    };
  console.log(`[video-read] ${file} still stands on basis ${String(entry.basisHash).slice(0, 12)}`);
  return {
    code: EXIT.pass,
    v: verdict({ status: "pass", checked: BASIS_FILES.length, of: BASIS_FILES.length, unit }),
  };
}
