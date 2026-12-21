// video-read-templates — the three shapes a human COPIES, printed to stdout and never to a file.
//
// ITS OWN FILE FOR ONE REASON, STATED SO IT IS NOT MISTAKEN FOR TIDYING: S6 added `handoff` and
// `check-plan` to `video-read.mjs`, which was already AT the 300-line rule. Something had to move,
// and this is the piece with the cleanest seam — three re-exported constants, one warning and a
// printer, with no dependency on the read record, the filesystem or a verdict.
//
// WHY THE WARNING IS AS LOUD AS THE TEMPLATES. `reference-measurements.mjs`'s TEMPLATE is
// deliberately INVALID in the fields that must be filled (`citation` and `instrument` all-null), so
// a seeded ledger fails its own validator on the turn it was created. `reference-spans.mjs`'s and
// `reference-absence.mjs`'s are worse: they are fully-formed EXAMPLE rows from ANOTHER GAME's
// corpus, so seeding one puts a fabricated window into a registry whose entire purpose is that a
// citation resolves. Hence stdout, never a write.
import { TEMPLATE as GAP_TEMPLATE } from "./reference-absence.mjs";
import { TEMPLATE as MEASUREMENT_TEMPLATE } from "./reference-measurements.mjs";
import { TEMPLATE as SPAN_TEMPLATE } from "./reference-spans.mjs";
import { EXIT } from "./verdict.mjs";
import { parseArgv } from "./video-read-argv.mjs";
import { refuse } from "./video-read-primitives.mjs";

const TOOL = "video-read";

export const TEMPLATES = Object.freeze({
  measurement: MEASUREMENT_TEMPLATE,
  span: SPAN_TEMPLATE,
  gap: GAP_TEMPLATE,
});

export const TEMPLATE_WARNING = `[${TOOL}] These print to STDOUT for a human to COPY and FILL — never seed a ledger with one. The
[${TOOL}] measurement template is deliberately INVALID in the fields that must be filled, and the span
[${TOOL}] and gap templates are fully-formed EXAMPLES FROM ANOTHER GAME's corpus: seeding one puts a
[${TOOL}] fabricated window into a registry whose whole purpose is that a citation resolves.`;

export function templateCmd(argv) {
  const which = parseArgv("template", argv)._;
  const keys = which.length ? which : Object.keys(TEMPLATES);
  for (const k of keys)
    if (!TEMPLATES[k])
      refuse(`template wants one of ${Object.keys(TEMPLATES).join(" | ")}, got "${k}"`);
  console.error(TEMPLATE_WARNING);
  for (const k of keys) console.log(`// ${k}\n${JSON.stringify(TEMPLATES[k], null, 2)}`);
  return { code: EXIT.pass, v: null };
}
