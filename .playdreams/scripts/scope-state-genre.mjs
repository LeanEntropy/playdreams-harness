// THE GENRE AT INTAKE: `scope-state.mjs set-genre <taxonomy-id>` records the project's genre as a
// game-design taxonomy id in `designIntent.genre` (always a string) plus `designIntent.genreFamily`
// (the id's parent prefix), so telemetry and genre-keyed knowledge can slice by it. Validation goes
// through economy-kb.mjs's taxonomy resolver; an unknown id exits 1 with the nearest ids. Intake is
// NOT a gate: nothing blocks on a missing genre — the SessionStart banner only offers to record it.
import { loadTaxonomy, resolveTaxonomyId } from "./economy-kb.mjs";
import { genreString } from "./telemetry.mjs";

/** The project's recorded genre as a string ("" when none); an object form yields its primary. */
export const recordedGenre = (s) => genreString(s?.designIntent?.genre ?? s?.project?.genre);

/**
 * Record `input` (a string id, or an object form like `{primary}`) as the genre. Pure: returns
 * { ok, state } or { ok:false, id, suggestions }. A missing ledger (the web track keeps none)
 * yields a genre-only state.
 */
export function setGenre(state, input, taxonomy, now = () => new Date().toISOString()) {
  const r = resolveTaxonomyId(genreString(input), taxonomy);
  if (!r.ok) return r;
  const s = state ?? { schemaVersion: 1 };
  const designIntent = { ...s.designIntent, genre: r.id, genreFamily: r.family };
  return { ok: true, state: { ...s, designIntent, updatedAt: now() } };
}

/** The one-line SessionStart offer, only while a ledger exists and its genre is empty. */
export function genreOfferLine(state) {
  if (!state || recordedGenre(state)) return null;
  return "[genre] no genre recorded — ask the user, then `node .playdreams/scripts/scope-state.mjs set-genre <taxonomy-id>` (non-blocking).";
}

/**
 * `set-genre [<taxonomy-id>]`. With no id, the genre already in the ledger (string or object
 * form) is validated and normalized in place. Exit 1 on an unknown id, 2 on a usage problem.
 */
export function runGenreCli(argv, { loadState, saveState, taxonomy = loadTaxonomy() }) {
  const state = loadState();
  const input =
    argv[1] && !argv[1].startsWith("--")
      ? argv[1]
      : (state?.designIntent?.genre ?? state?.project?.genre);
  if (!genreString(input)) {
    console.error("[scope] usage: set-genre <taxonomy-id>   (e.g. casual/puzzle/match-3)");
    return 2;
  }
  if (!taxonomy) {
    console.error("[scope] taxonomy.json unavailable — cannot validate the genre id");
    return 2;
  }
  const r = setGenre(state, input, taxonomy);
  if (!r.ok) {
    console.error(`[scope] unknown genre "${r.id}" — nearest: ${r.suggestions.join(", ")}`);
    return 1;
  }
  saveState(r.state);
  const { genre, genreFamily } = r.state.designIntent;
  console.log(`[scope] genre: ${genre} (family ${genreFamily})`);
  return 0;
}
