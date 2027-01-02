// The seam every engine adapter shares, so no adapter re-implements the Godot handler. Two things
// live here: the ONE stale-refusal gate that gathers a character's current neutral sheets, and the
// ONE relative-subpath validator every destination is checked against before a byte is written.
// Each adapter (Godot / Unity / Phaser) reads ONLY these sheets — never a take, a selection or a
// raw frame — and never repacks. A stale sheet is REFUSED here, identically for every engine.
import { checkoutOf, viewFor } from "./sprite-studio-checkout-state.mjs";
import { StoreError } from "./sprite-studio-ids.mjs";
import { readSheet } from "./sprite-studio-sheet.mjs";
import { findAction } from "./sprite-studio-takes.mjs";

// Gather every CURRENT (non-stale) neutral sheet the character owns, with the requested action as
// the gate: an absent sheet and a stale sheet are two DISTINCT refusals (STALE_DEPENDENCY with a
// different sentence), and a corrupt one throws BAD_SHEET from readSheet — never collapsed. Other
// actions that happen to be stale are silently left OUT of the export (they are not what was asked
// for), exactly as the Godot adapter always did; only the REQUESTED action can refuse the run.
// Every action is read in `target`'s selection state (§9.6): an export into checkout W gathers W's
// sheets only. A doc that already is that checkout's view (an adapter's draft) is read as is.
export function currentSheets(root, characterId, actionId, spriteSet, target) {
  const doc = viewFor(root, spriteSet, checkoutOf(root, target));
  const requested = readSheet(root, { characterId, actionId, spriteSet: doc });
  if (!requested) throw new StoreError("STALE_DEPENDENCY", "build the sprite sheet first");
  if (requested.stale)
    throw new StoreError(
      "STALE_DEPENDENCY",
      "the sheet is older than its selection or approval; rebuild it",
    );
  const sheets = [];
  for (const a of doc.actions) {
    const s =
      a.id === actionId
        ? requested
        : readSheet(root, { characterId, actionId: a.id, spriteSet: doc });
    if (s && !s.stale) sheets.push({ actionId: a.id, ...s });
  }
  return sheets;
}

// A caller-supplied destination is an optional relative SUBPATH under a resolved root, never an
// absolute or escaping path. A non-string, empty/blank, absolute/drive, trailing-empty or
// `.`/`..` segment is the caller's fault (BAD_FIELD) HERE, at the boundary, before any write;
// assertContained is the unconditional backstop for a symlinked escape (PATH_ESCAPE). Returns the
// cleaned forward-slash relative path. There is NO default — a per-engine default is the caller's.
const SAFE_SEG = /^[A-Za-z0-9._-]+$/;
// Windows-only shapes SAFE_SEG lets through but the OS silently rewrites — both are refused here
// so the failure is a clean BAD_FIELD at the boundary, not a raw FS error or a res:// mismatch:
//   - a reserved DEVICE NAME (con/prn/aux/nul/com1-9/lpt1-9), bare or with any extension, is not a
//     real file on Windows and a write to it fails obscurely;
//   - a TRAILING DOT or SPACE is stripped by the OS, so the folder becomes `foo` while the .tres
//     res:// path keeps `foo.` — a Godot import mismatch. (A space cannot reach here through
//     SAFE_SEG, but the check is written for both so the intent is not tied to that coincidence.)
const RESERVED_SEG = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\.|$)/i;
export function cleanSubpath(dest, what = "destination") {
  if (typeof dest !== "string")
    throw new StoreError("BAD_FIELD", `${what} must be a relative subpath string`);
  if (/^[a-zA-Z]:/.test(dest) || dest.startsWith("/") || dest.startsWith("\\"))
    throw new StoreError("BAD_FIELD", `${what} must be relative, not an absolute path`);
  const rel = dest.replace(/\\/g, "/").replace(/\/+$/, "");
  const segs = rel.split("/");
  if (
    rel === "" ||
    segs.some(
      (s) =>
        s === "." || s === ".." || !SAFE_SEG.test(s) || RESERVED_SEG.test(s) || /[. ]$/.test(s),
    )
  )
    throw new StoreError("BAD_FIELD", `${what} must be a clean relative subpath`);
  return rel;
}

export { findAction };
