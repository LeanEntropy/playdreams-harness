#!/usr/bin/env node
// leakage-canary-terms — build the canary's vocabulary FROM the reference tree, on the
// supervisor side, so nobody has to read the reference to configure the canary.
//
//   node .playdreams/scripts/leakage-canary-terms.mjs --root <reference-project-dir> \
//        --exclude-bundled [--exclude-common <unrelated-project> ...] \
//        --exclude-observed <footage-derived-record> [--salt <secret>] [--out <fragment.json>]
//
// WHAT THE FIRST ARMED RUN MEASURED, and what it changed. Against a real, legitimately-isolated
// build: 4,915 terms over 371 files produced **4 false positives and 0 true positives**. All four
// were adjudicated, and three had ONE root cause: THE REFERENCE'S OWN ON-SCREEN CONTENT IS IN THE
// VIDEO. `wordart-perfect-combo` is named after a combo callout the footage renders;
// `paper-square` came from an analyst's description of visible confetti. An analyst who watched
// the video and named an element that way is doing correct footage-derived work, and no scan of
// builder output can tell "read the source" from "read the screen" after the fact. So the
// distinction has to be made HERE, at generation: `--exclude-observed` drops every term nameable
// from the footage-derived observation record. The fourth (`level-data`) was generic engine
// phrasing that a one-project exclusion corpus missed — hence `--exclude-bundled` and the warning
// when fewer than two generic corpora are supplied.
//
// Note which kind was NOT implicated: 3 of the 4 were `file-stem` and 1 `resource-class`; ZERO
// were bare `symbol`s. Internal identifiers never render, so they are the CLEANEST evidence class,
// not the noisiest — narrowing the kind set would have removed at most 1 of the 4 while discarding
// the terms least likely to collide with a screen. Kind is the wrong lever for this failure mode.
//
// MEASURED against the four, on real data rather than in principle:
//   wordart-perfect-combo (2 of the 4 occurrences)  DROPPED by --exclude-observed built from the
//                                                   footage record (clip analysis + screen inventory)
//   level-data                                      DROPPED by --exclude-bundled (the harness's own
//                                                   shipped Godot corpus) and by an unrelated project
//   paper-square                                    SURVIVES both — an analyst's description of a
//                                                   visible confetti shape that lives in a BUILDER
//                                                   artifact, not the observation record. Widening
//                                                   the observed corpus to cover it would mean
//                                                   feeding builder output back in, which is the one
//                                                   misuse that makes the canary unable to fire. It
//                                                   belongs in the adjudication ledger instead.
// So 3 of 4 are fixed at generation and 1 is a judgement call, permanently. That is the shape of
// this control: mostly mechanical, with a small residue a human signs for.
//
// WHY IT EXISTS. The canary needs the reference implementation's identifying vocabulary. Asking
// an agent to gather it means giving that agent the access the whole control exists to deny. So
// the extraction runs where the access already legitimately is — the supervisor's session — and
// emits a config fragment. With `--salt` the fragment carries SALTED DIGESTS instead of words:
// the builder-side config then detects the vocabulary without ever containing it, which closes
// the config's own leak channel (learning #12: committing the reference root tells every agent
// where the protected material is; a plaintext word list is the same mistake in miniature).
//
// WHAT IT EXTRACTS — declared names only, never free text: `class_name` declarations, `func` /
// `signal` / `const` / top-level `var` names, `.tscn`/`.tres` node and resource names, and file
// stems. These are the tokens that survive a copy-paste and cannot be re-derived from footage.
//
// PRUNING HAPPENS HERE OR NOT AT ALL. Once the fragment is salted, the terms are hashed and can
// never be reviewed or pruned by hand — which is right for secrecy and means the selection must
// be by DECLARED CRITERIA at generation time. Emitting every declared name produced 8,316 terms
// from one game; that is a false-positive machine, and a canary that fires on a common lifecycle
// method is switched off within a day. See DEFAULT_POLICY below for the three levers and the
// reasoning; the policy and its per-kind and per-reason counts are recorded IN the fragment, so a
// hashed term set still has auditable provenance.
import "./lib/script-run.mjs";
import { readFileSync } from "node:fs";
import { basename, extname } from "node:path";
import { pathToFileURL } from "node:url";
import { candidates, STOPLIST, walkSource } from "./leakage-canary-decl.mjs";
import { hashWords, words } from "./leakage-canary.mjs";

// The declaration-harvest half lives in leakage-canary-decl.mjs; re-exported so importers of this
// module (and the extractor CLI) keep one entry point for the whole vocabulary pipeline.
export { candidates, STOPLIST, walkSource };

// ── selection policy ─────────────────────────────────────────────────────────────────────────
//
// WHY THERE MUST BE ONE. Emitting every declared name produced 8,316 terms from one game, 5,699
// of them bare `symbol`s. That is a false-positive machine, and because the shipped terms are
// HASHED they cannot be reviewed or pruned afterwards — pruning has to happen HERE, by declared
// criteria, or it cannot happen at all. So the policy is data, it is recorded in the fragment,
// and the per-kind counts and per-reason drop counts are reported.
//
// THE THREE LEVERS, weakest assumption first:
//
// 1. WORD COUNT. Two independent implementations coin the same single word constantly (`board`,
//    `tile`, `score`) and the same two-word compound rarely (`board_layout`, `tile_face`). Word
//    count is the cheapest and strongest discriminator available without a corpus.
// 2. KIND. `class_name X` is a deliberate, project-specific type name and the most distinctive
//    thing a project declares; a file stem is close behind. A bare `func`/`var` name is the noise
//    bucket, so it carries a higher word-count floor rather than being dropped outright — a
//    leaked identifier usually IS a symbol (`_on_tile_face_pressed` survives at 4 words).
// 3. CORPUS. Not a hand-written keyword list, which would rot and would encode one person's guess
//    about what is generic. Instead: A TERM IS DROPPED IF THE CANARY ITSELF WOULD FIRE ON THE
//    EXCLUSION CORPUS. That is the definition of a false positive, applied literally — same
//    matcher, same word-subsequence rule — so the filter and the detector can never disagree.
//    Point it at unrelated projects in the same engine (and ideally the same genre), not only at
//    the build: excluding against one build removes only what that build happens to use.
// Engine-generic GDScript the harness already ships to every project: the engineering MCP's
// recipes/blueprints and the shared code-templates. Always present, so no run needs to go out
// with an empty generic corpus.
export const BUNDLED_CORPORA = [
  ".playdreams/mcp-servers/godot-game-engineering/resources",
  ".playdreams/code-templates",
];

// Above this share of otherwise-surviving terms, --exclude-observed is probably pointed at the
// builder's own output rather than the observation record. Warn; never silently accept.
export const OBSERVED_DROP_WARN = 0.5;

export const DEFAULT_POLICY = {
  policyVersion: 1,
  minWordCount: 2,
  kindMinWords: { "resource-class": 2, "file-stem": 2, symbol: 3 },
  kinds: ["resource-class", "file-stem", "symbol"],
};

// Every contiguous word subsequence, up to maxWords, of every atom in a tree — i.e. exactly the
// set of word sequences the canary's `words` matcher would fire on if it scanned this tree.
// Only TEXT files: reading a PNG as utf8 yields megabytes of junk atoms, which both wrecks the
// runtime and pollutes the exclusion set with noise that would silently drop real terms.
export const CORPUS_EXT = new Set([
  ".gd",
  ".gdshader",
  ".cs",
  ".tscn",
  ".tres",
  ".godot",
  ".cfg",
  ".import",
  ".json",
  ".md",
  ".txt",
  ".ts",
  ".js",
  ".mjs",
  ".yaml",
  ".yml",
  ".csv",
]);

export function corpusNgrams(root, maxWords = 6) {
  const set = new Set();
  for (const f of walkSource(root)) {
    const stem = basename(f, extname(f));
    const sw = words(stem);
    for (let n = 1; n <= Math.min(maxWords, sw.length); n++)
      for (let s = 0; s + n <= sw.length; s++) set.add(sw.slice(s, s + n).join(" "));
    if (!CORPUS_EXT.has(extname(f).toLowerCase())) continue;
    let text;
    try {
      text = readFileSync(f, "utf8");
    } catch {
      continue;
    }
    for (const atom of text.match(/[A-Za-z0-9_$-]+/g) ?? []) {
      const ws = words(atom);
      for (let n = 1; n <= Math.min(maxWords, ws.length); n++)
        for (let s = 0; s + n <= ws.length; s++) set.add(ws.slice(s, s + n).join(" "));
    }
  }
  return set;
}

// A term is FOOTAGE-DERIVED when a substantial, contiguous run of its words appears in the
// observation record. Not whole-term equality: the real false positive was `wordart-perfect-combo`
// against a screen reading "PERFECT COMBO" — the analyst's id wraps the visible phrase in an
// element-type prefix, so the whole term is never in the record and equality misses it.
//
// Two floors keep it from eating the vocabulary. The run must be at least OBSERVED_MIN_WORDS long,
// so one observed word ("level", "tile") cannot condemn everything containing it; and it must be
// at least OBSERVED_MIN_SHARE of the term, so a long distinctive identifier that merely brushes a
// visible phrase survives. `wordart perfect combo`: 2 of 3 words, both floors met, dropped.
// `tile face atlas board manager` against an observed "tile face": 2 of 5, kept.
export const OBSERVED_MIN_WORDS = 2;
export const OBSERVED_MIN_SHARE = 0.5;

export function observedCovers(ws, observedSets) {
  const floor = Math.max(OBSERVED_MIN_WORDS, Math.ceil(ws.length * OBSERVED_MIN_SHARE));
  for (let n = ws.length; n >= floor; n--)
    for (let s = 0; s + n <= ws.length; s++) {
      const seq = ws.slice(s, s + n).join(" ");
      if (observedSets.some((set) => set.has(seq))) return true;
    }
  return false;
}

// The observation record is PROSE, not code, so its ngrams are built across whitespace rather
// than inside identifiers. A screen inventory records `The banner reads "PERFECT COMBO"` — two
// separate atoms. corpusNgrams would index `perfect` and `combo` and never the phrase, so the id
// named after the phrase would survive. This walks each line's full word sequence instead.
export function observedNgrams(root, maxWords = 6) {
  const set = new Set();
  for (const f of walkSource(root)) {
    if (!CORPUS_EXT.has(extname(f).toLowerCase())) continue;
    let text;
    try {
      text = readFileSync(f, "utf8");
    } catch {
      continue;
    }
    for (const line of text.split(/\r?\n/)) {
      const ws = words(line);
      for (let n = 1; n <= Math.min(maxWords, ws.length); n++)
        for (let s = 0; s + n <= ws.length; s++) set.add(ws.slice(s, s + n).join(" "));
    }
  }
  return set;
}

// Apply the policy. Returns the kept map plus a tally of what each rule removed, so the fragment
// can carry its own provenance and a reader can see WHY 8,000 became 200.
export function select(cands, { policy = DEFAULT_POLICY, corpora = [], observed = [] } = {}) {
  const dropped = { kind: 0, minWords: 0, corpus: 0, observed: 0 };
  const kept = new Map();
  const ngrams = corpora.map((c) => c.ngrams);
  const seen = observed.map((c) => c.ngrams);
  for (const [key, v] of cands) {
    const kind = [...v.kinds].sort((a, b) => policy.kinds.indexOf(a) - policy.kinds.indexOf(b))[0];
    if (!policy.kinds.includes(kind)) {
      dropped.kind += 1;
      continue;
    }
    const floor = Math.max(policy.minWordCount, policy.kindMinWords[kind] ?? policy.minWordCount);
    if (v.wordCount < floor) {
      dropped.minWords += 1;
      continue;
    }
    // OBSERVED BEFORE CORPUS, because it is the stronger claim: a token knowable from the video
    // is not evidence of anything, whoever else also uses it.
    if (seen.length && observedCovers(key.split(" "), seen)) {
      dropped.observed += 1;
      continue;
    }
    if (ngrams.some((s) => s.has(key))) {
      dropped.corpus += 1;
      continue;
    }
    kept.set(key, { ...v, kind });
  }
  return { kept, dropped };
}

export function toFragment(
  cands,
  { salt = "", policy = DEFAULT_POLICY, corpora = [], observed = [] } = {},
) {
  const { kept, dropped } = select(cands, { policy, corpora, observed });
  const vocabulary = [...kept.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([key, v], i) =>
      salt
        ? {
            hash: hashWords(key.split(" "), salt),
            wordCount: v.wordCount,
            kind: v.kind,
            label: `<hashed ${v.kind} #${i}>`,
          }
        : { term: v.token, kind: v.kind },
    );
  const byKind = {};
  for (const t of vocabulary) byKind[t.kind] = (byKind[t.kind] ?? 0) + 1;
  return {
    schemaVersion: 1,
    // The term set's provenance, carried WITH the terms: hashed words cannot be audited, so the
    // policy that produced them has to be.
    selection: {
      ...policy,
      candidates: cands.size,
      dropped,
      kept: vocabulary.length,
      byKind,
      corpora: corpora.map((c) => ({ root: c.root, ngrams: c.ngrams.size })),
      observed: observed.map((c) => ({ root: c.root, ngrams: c.ngrams.size })),
    },
    reference: { ...(salt ? { salt } : {}), vocabulary },
  };
}

// The CLI half lives in leakage-canary-terms-cli.mjs (300-line cap); the entry guard delegates to it
// so `node leakage-canary-terms.mjs --root …` keeps working. Dynamic import avoids an eval-time cycle:
// the CLI imports this module's library statically, this module reaches the CLI only at run time.
const entry = process.argv[1];
if (entry && import.meta.url === pathToFileURL(entry).href) {
  import("./leakage-canary-terms-cli.mjs").then((m) => m.runCli(process.argv.slice(2)));
}
