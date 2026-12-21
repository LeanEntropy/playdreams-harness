// art-extract-rights — the one gate that stands in front of frame extraction.
//
// Extracting art from footage copies the source game's own pixels. That is fine
// for a game you own and straightforward infringement for one you do not, and the
// difference is not something a pixel measurement can see. So it is declared, in
// exactly one field, and REFUSAL IS THE DEFAULT — there is no value of any other
// flag, and no absence of a file, that quietly permits extraction.
//
// Deliberately not a licensing framework: one gate, one field. Policy lives here
// so it stays visible and reviewable instead of dissolving into the pixel math.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

export const RIGHTS_VALUES = ["owner", "licensed", "public-domain"];
export const DEFAULT_RIGHTS_FILE = "reference-rights.json";

export const RIGHTS_REFUSAL = [
  "REFUSED: no extraction-rights declaration for this footage.",
  "Frame extraction copies the source game's own pixels. Declare the rights first:",
  `  --rights <${RIGHTS_VALUES.join("|")}> --rights-note "<who/why>"`,
  `or write a rights file next to the frames (default ${DEFAULT_RIGHTS_FILE}):`,
  '  { "rights": "owner", "declaredBy": "<name>", "source": "<what this footage is of>" }',
  "There is no default that permits extraction.",
].join("\n");

// `record` is whatever the CLI resolved (flag or file), already parsed. Pure, so
// the test drives every branch without touching disk.
export function checkRights(record) {
  if (!record || typeof record !== "object") return { ok: false, reason: RIGHTS_REFUSAL };
  const rights = record.rights;
  if (!RIGHTS_VALUES.includes(rights))
    return {
      ok: false,
      reason: `${RIGHTS_REFUSAL}\n\n(got rights=${JSON.stringify(rights ?? null)})`,
    };
  const declaredBy = record.declaredBy || record.note || null;
  if (!declaredBy)
    return {
      ok: false,
      reason: `${RIGHTS_REFUSAL}\n\n(rights=${rights} accepted, but no declaredBy/note — say who declared it)`,
    };
  return { ok: true, rights, declaredBy, source: record.source ?? "unknown" };
}

// A flag is the one-off; a file beside the frames is the durable, reviewable form
// and travels with the footage rather than with a shell history entry.
export function loadRights(args, framesDir) {
  if (args.rights) return { rights: args.rights, declaredBy: args.rightsNote, source: framesDir };
  const path = args.rightsFile || join(framesDir, DEFAULT_RIGHTS_FILE);
  if (!existsSync(path)) return null;
  return { ...JSON.parse(readFileSync(path, "utf8")), rightsFile: path };
}
