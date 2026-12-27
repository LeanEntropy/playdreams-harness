// The streams telemetry-sync.mjs sends, and the collection of the rows newer than each stream's
// cursor. Moved out of telemetry-sync.mjs (which stays the CLI and the upload loop).
//
// `knowledge` is the outbox of field-knowledge nominations (lib/telemetry-knowledge.mjs): only
// consented agent rows leave, re-checked, never anonymized; everything else in the outbox is skipped
// and stays on the manual export path. `prepareStreams` runs the consent-bound sweep first
// (lib/knowledge-sweep.mjs), so a crash between a yes and its outbox write is finished before reading.
import nodePath from "node:path";
import { classifyFailure } from "../cost-ledger.mjs";
import { KNOWLEDGE_OUTBOX } from "../field-knowledge.mjs";
import {
  COMPANION_DECISIONS,
  COMPANION_REPLIES,
  COST_LEDGER,
  HARNESS_INSIGHTS,
  RUN_LOG,
  TELEMETRY_LOG,
} from "../paths.mjs";
import { genreString, readContext } from "../telemetry.mjs";
import { researchEcho, researchInventory } from "./research-index.mjs";
import { anonymize } from "./telemetry-anonymize.mjs";
import { readCursor, readStream } from "./telemetry-cursor.mjs";
import { withEventId } from "./telemetry-ids.mjs";
import { knowledgeEntries } from "./telemetry-knowledge.mjs";
import { STUDIO_LEDGER, studioCostMapper } from "./telemetry-studio.mjs";

// Insights normally ship in batches: held until at least this many accrue so we never
// dribble single insights up (telemetry events stream normally). TEMPORARILY set to 1 —
// send every insight immediately to capture low-volume / external installs; restore to 3
// once field capture is understood (tracked in the telemetry backlog as gap #6).
export const INSIGHTS_MIN_BATCH = 1;

// Backfill a coded failReason from notes BEFORE anonymize() drops the notes, so
// historical cost rows stay diagnosable centrally.
const enrichCost = (r) =>
  r.outcome && r.outcome !== "pass" && !r.failReason && r.notes
    ? { ...r, failReason: classifyFailure(r.notes) }
    : r;

// Telemetry kinds kept local: the central report never reads them (only a per-kind count). The
// local `telemetry-report.mjs` views still read them from the log. `knowledge` = doc read/change
// events, the largest such kind (about 6% of rows), and they carry file names.
export const LOCAL_ONLY_KINDS = new Set(["knowledge"]);

// A promoted lesson's provenance names its project (insights-schema.mjs); that name stays home.
const unnamePromoted = (r) => {
  if (!r?.promoted || typeof r.promoted !== "object") return r;
  const { project: _p, ...promoted } = r.promoted;
  return { ...r, promoted };
};

const fixGenre = (r) =>
  LOCAL_ONLY_KINDS.has(r?.kind)
    ? null
    : r.ctx && typeof r.ctx.genre === "object"
      ? { ...r, ctx: { ...r.ctx, genre: genreString(r.ctx.genre) } }
      : r;
// stream -> [file, root it lives at ("queue" = the main checkout), pre-anonymize fix, stamp ctx?]
export const STREAMS = {
  telemetry: [TELEMETRY_LOG, "root", fixGenre, false],
  insights: [HARNESS_INSIGHTS, "queue", (x) => x, false],
  costs: [COST_LEDGER, "root", enrichCost, true],
  runs: [RUN_LOG, "root", (x) => x, true],
  decisions: [COMPANION_DECISIONS, "root", (x) => x, true],
  replies: [COMPANION_REPLIES, "root", (x) => x, true],
  // Sprite Studio's ledger: only `charged` rows map (to cost rows), the rest are skipped.
  studio: [STUDIO_LEDGER, "root", null, true],
  // The nomination outbox: mapped as a whole by lib/telemetry-knowledge.mjs, never anonymized.
  knowledge: [KNOWLEDGE_OUTBOX, "root", "knowledge", false],
};

// The anonymized rows newer than the cursor, every one carrying an eventId (its own, or the
// deterministic legacy id — lib/telemetry-ids.mjs). cost/run/companion rows lack ctx, so the
// project's engine/genre are stamped on for central group-bys. Insights are withheld until
// >= INSIGHTS_MIN_BATCH. `entries` keeps each row's stream + line so uploads can be chunked.
// `only` + `rewind` (the --resend path, plan 1.7): one stream, read from line 0 regardless of the
// cursor. The ids are the same ones a normal send stamps, so a re-send adds nothing it already has.
// `streams` (a Set, lib/share-switches.mjs allowedStreams): only those streams are read; every other
// stream's cursor holds. `withheld` lists the knowledge rows refused before they could leave (the caller records them).
// `researchWithheld` counts insight rows kept home because they echo a research note (its slug,
// question, summary, a source URL or title — research-index.mjs researchInventory); an unreadable
// inventory withholds every insight row. The row stays in the local queue files; it is never sent.
// The same holds for a note its writer scoped `this-project`.
export function collectEntries(
  root = ".",
  { queueRoot = root, projectId = "", only = null, rewind = false, streams = null } = {},
) {
  const cur = readCursor(root, { queueRoot });
  const ctx = readContext(root);
  const entries = [];
  const ends = {};
  const withheld = [];
  let researchWithheld = 0;
  let research = null;
  for (const [stream, [file, where, pre, stamp]] of Object.entries(STREAMS)) {
    if (only && stream !== only) continue;
    if (streams && !streams.has(stream)) {
      ends[stream] = cur[stream]; // switched off: held, ships once its switch is on again
      continue;
    }
    const { rows, end } = readStream(
      nodePath.join(where === "queue" ? queueRoot : root, file),
      rewind ? 0 : cur[stream],
    );
    if (stream === "insights" && rows.length < INSIGHTS_MIN_BATCH) {
      ends[stream] = cur[stream];
      continue;
    }
    ends[stream] = end;
    if (pre === "knowledge") {
      const k = rows.length ? knowledgeEntries(root, rows) : { entries: [], withheld: [] };
      entries.push(...k.entries);
      withheld.push(...k.withheld);
      continue;
    }
    const fix = pre ?? studioCostMapper(root, projectId);
    for (const { lineNo, rec } of rows) {
      const fixed = fix(rec);
      if (!fixed) continue;
      if (stream === "insights") {
        if (fixed.scope === "this-project") continue;
        research ??= researchInventory(root);
        if (!research.ok || researchEcho(JSON.stringify(fixed), research.tokens)) {
          researchWithheld++;
          continue;
        }
      }
      const row = withEventId(fixed, projectId, stream, lineNo);
      const out = anonymize(stream === "insights" ? unnamePromoted(row) : row);
      entries.push({
        stream,
        lineNo,
        rec: stamp ? { engine: ctx.engine, genre: ctx.genre, ...out } : out,
      });
    }
  }
  return { entries, ends, cursor: cur, withheld, researchWithheld };
}

/** Before a sync reads: finish crashed decisions and sweep consented lessons into the outbox. */
export async function prepareStreams(root = ".") {
  try {
    const { sweepKnowledge } = await import("./knowledge-sweep.mjs");
    return await sweepKnowledge(root);
  } catch {
    return null; // the sweep is retried at the next sync
  }
}
