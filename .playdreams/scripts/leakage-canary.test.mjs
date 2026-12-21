// leakage-canary — the control that keeps "the builder never had the reference" decidable.
//
// The last test in this file is the one that matters: it runs the canary over the REAL declared
// tree. Everything above it exists so that a green result there means something — a canary nobody
// has watched fire is decoration, so the planted-artifact tests below FAIL the scanner on purpose
// and assert the exact finding, before the real tree is allowed to pass.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import test from "node:test";
import {
  containsSequence,
  findConfig,
  hashWords,
  matchLine,
  SCHEMA_VERSION,
  scan,
  words,
} from "./leakage-canary.mjs";
import {
  candidates,
  corpusNgrams,
  observedNgrams,
  select,
  toFragment,
} from "./leakage-canary-terms.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";
import { repoRoot as repoRootFrom } from "./paths.mjs";

const REPO = repoRootFrom(import.meta.url);

function tree(spec) {
  const root = makeTempDir("canary-");
  for (const [p, body] of Object.entries(spec)) {
    const f = join(root, p);
    mkdirSync(dirname(f), { recursive: true });
    writeFileSync(f, body);
  }
  return root;
}

const cfg = (over = {}) => ({
  schemaVersion: SCHEMA_VERSION,
  reference: { identity: [], vocabulary: [], ...(over.reference ?? {}) },
  scan: { roots: [{ base: "build", path: "." }], ...(over.scan ?? {}) },
});

// ── the matcher ────────────────────────────────────────────────────────────────────────────

test("words() normalizes every naming convention a leaked identifier arrives in", () => {
  for (const s of ["BoardLayout", "board_layout", "board-layout", "boardLayout", "BOARD_LAYOUT"])
    assert.deepEqual(words(s), ["board", "layout"], s);
  assert.deepEqual(words("tileFace2Atlas"), ["tile", "face", "2", "atlas"]);
});

test("a term matches a longer identifier that CONTAINS it, and not a merely similar word", () => {
  assert.ok(containsSequence(words("m_tileFaceAtlas"), words("tile face")));
  assert.ok(
    !containsSequence(words("tiles"), words("tile")),
    "'tiles' is a different word, not a hit",
  );
  assert.ok(!containsSequence(words("face_tile"), words("tile face")), "order is part of the term");
});

test("a words-term does NOT match across two separate atoms on the same line", () => {
  const hits = matchLine("var tile = 1; var face = 2", [
    { mode: "words", needle: ["tile", "face"], kind: "symbol", label: "tile face" },
  ]);
  assert.equal(hits.length, 0);
});

test("a name-term spans whitespace (a project name in prose) but never spans punctuation", () => {
  const c = [{ mode: "name", needle: ["acme", "tiles"], kind: "project", label: "Acme Tiles" }];
  assert.equal(matchLine("footage from **Acme Tiles** (2026)", c)[0].matched, "Acme Tiles");
  assert.equal(matchLine("var acme = 1; var tiles = 2", c).length, 0);
});

test("a literal term matches a path shape that word-splitting would break apart", () => {
  const c = [
    { mode: "literal", needle: "res://ref/levels", kind: "file-stem", label: "ref levels" },
  ];
  assert.equal(matchLine('preload("res://ref/levels/one.tres")', c).length, 1);
});

test("a hashed term fires without the config ever containing the word", () => {
  const salt = "s3cret";
  const c = [
    {
      mode: "hash",
      hash: hashWords(["board", "layout"], salt),
      wordCount: 2,
      kind: "symbol",
      label: "<hashed #0>",
    },
  ];
  const hits = matchLine("func _make_board_layout():", c, { salt, hashLengths: new Set([2]) });
  assert.equal(hits.length, 1);
  assert.equal(
    hits[0].term,
    "<hashed #0>",
    "a finding must not print the word the hash was protecting",
  );
  assert.equal(hits[0].matched, "_make_board_layout");
});

// ── the demonstration: it fires on a planted artifact ──────────────────────────────────────

test("PLANTED ARTIFACT — reference vocabulary in builder output is a LEAK, reported by file and line", () => {
  const root = tree({
    "scripts/board.gd": "extends Node\n\nvar board_layout := {}\n",
    "pipeline/slots.json": '{ "slots": [{ "id": "tile-face", "atlas": "refTileAtlas" }] }\n',
  });
  const r = scan(
    cfg({
      reference: {
        vocabulary: [
          { term: "BoardLayout", kind: "resource-class" },
          { term: "ref_tile_atlas", kind: "symbol" },
        ],
      },
    }),
    {
      repoRoot: root,
      buildRoot: root,
    },
  );
  rmSync(root, { recursive: true, force: true });
  assert.equal(r.vacuous, false);
  assert.equal(r.ok, false, "a planted leak must not pass");
  assert.equal(r.leaks.length, 2);
  assert.deepEqual(
    r.leaks.map((l) => [l.file, l.line, l.term, l.matched]),
    [
      ["pipeline/slots.json", 1, "ref_tile_atlas", "refTileAtlas"],
      ["scripts/board.gd", 3, "BoardLayout", "board_layout"],
    ],
  );
});

test("A LEAKED FILE KEEPS ITS NAME — the path is evidence, even for a binary nobody can read", () => {
  const root = tree({
    // Nothing inside either file mentions the term. A content-only canary called both clean.
    "scripts/board_layout.gd": "extends Node\n",
    "art/tile_face_board.png": "\x89PNG\r\n\x1a\n binary",
  });
  const r = scan(
    cfg({
      reference: {
        vocabulary: [
          { term: "BoardLayout", kind: "resource-class" },
          { term: "tile_face_board", kind: "file-stem" },
        ],
      },
    }),
    { repoRoot: root, buildRoot: root },
  );
  rmSync(root, { recursive: true, force: true });
  assert.equal(r.ok, false);
  assert.deepEqual(
    r.leaks.map((l) => [l.file, l.where, l.term]),
    [
      ["art/tile_face_board.png", "path", "tile_face_board"],
      ["scripts/board_layout.gd", "path", "BoardLayout"],
    ],
  );
  assert.equal(r.scanned.files, 2, "both enumerated");
  assert.equal(r.scanned.read, 1, "only the .gd had its CONTENTS read — the PNG was name-only");
});

test("the same tree with the vocabulary absent is CLEAN — the fixture, not the scanner, decides", () => {
  const root = tree({ "scripts/board.gd": "extends Node\n\nvar grid := {}\n" });
  const r = scan(cfg({ reference: { vocabulary: [{ term: "BoardLayout" }] } }), {
    repoRoot: root,
    buildRoot: root,
  });
  rmSync(root, { recursive: true, force: true });
  assert.equal(r.ok, true);
  assert.equal(r.leaks.length, 0);
  assert.ok(r.scanned.files > 0);
});

// ── names the project vs contains its content ──────────────────────────────────────────────

test("naming the reference as the SOURCE OF THE VIDEO is provenance, not a leak", () => {
  const root = tree({
    "docs/footage-provenance.md": "Footage recorded from **Acme Tiles** by Acme Studio.\n",
  });
  const r = scan(
    cfg({ reference: { identity: ["Acme Tiles"], vocabulary: [{ term: "BoardLayout" }] } }),
    { repoRoot: root, buildRoot: root },
  );
  rmSync(root, { recursive: true, force: true });
  assert.equal(r.ok, true, "a rights record must not fail the canary");
  assert.equal(r.leaks.length, 0);
  assert.equal(r.provenance.length, 1);
  assert.equal(r.provenance[0].class, "provenance");
});

test("under provenance-only, the same name outside a provenance path IS a finding", () => {
  const root = tree({
    "docs/footage-provenance.md": "Footage from Acme Tiles.\n",
    "scripts/hud.gd": "# copied from acme_tiles\n",
  });
  const c = cfg({
    reference: {
      identity: ["Acme Tiles"],
      identityPolicy: "provenance-only",
      identityProvenancePaths: ["docs/**"],
    },
  });
  const r = scan(c, { repoRoot: root, buildRoot: root });
  rmSync(root, { recursive: true, force: true });
  assert.equal(r.ok, false);
  assert.equal(r.leaks.length, 1);
  assert.equal(r.leaks[0].class, "identity-outside-provenance");
  assert.equal(r.leaks[0].file, "scripts/hud.gd");
  assert.equal(r.provenance.length, 1, "the docs/ citation stays a rights record");
});

// ── vacuity is a failure, not a pass ───────────────────────────────────────────────────────

test("NOT ARMED: identity terms alone never pass — 0 vocabulary is a refusal, not a clean tree", () => {
  const root = tree({ "a.gd": "x\n" });
  const r = scan(cfg({ reference: { identity: ["Acme Tiles"] } }), {
    repoRoot: root,
    buildRoot: root,
  });
  rmSync(root, { recursive: true, force: true });
  assert.equal(r.armed, false);
  assert.equal(r.ok, false);
  assert.equal(r.vacuous, true);
  assert.ok(r.problems.some((p) => p.startsWith("NOT ARMED")));
});

test("a vocabularyWaiver is REFUSED, not honoured — the escape hatch was the defect", () => {
  const root = tree({ "a.gd": "x\n" });
  const c = cfg({ reference: { identity: ["Acme Tiles"], vocabularyWaiver: "not extracted yet" } });
  const r = scan(c, { repoRoot: root, buildRoot: root });
  rmSync(root, { recursive: true, force: true });
  assert.equal(r.ok, false);
  assert.ok(r.problems.some((p) => p.includes("no longer honoured")));
});

test("REFUSED: a declared root that does not exist, and one that resolves to no files", () => {
  const root = tree({ "src/a.gd": "x\n" });
  mkdirSync(join(root, "empty")); // genuinely empty — even a .keep is now an enumerated NAME
  const c = cfg({
    reference: { vocabulary: [{ term: "BoardLayout" }] },
    scan: {
      roots: [
        { base: "build", path: "src" },
        { base: "build", path: "typo" },
        { base: "build", path: "empty" },
      ],
    },
  });
  const r = scan(c, { repoRoot: root, buildRoot: root });
  rmSync(root, { recursive: true, force: true });
  assert.equal(r.vacuous, true);
  assert.ok(
    r.problems.some((p) => p.includes("does not exist")),
    "a typo'd root must fail, never silently pass",
  );
  assert.ok(r.problems.some((p) => p.includes("0 scannable files")));
});

test("VACUOUS: the config lives inside a scan root — a canary must not find its own word list", () => {
  const root = tree({ "src/a.gd": "x\n", "src/leakage-canary.json": "{}" });
  const c = cfg({
    reference: { vocabulary: [{ term: "BoardLayout" }] },
    scan: { roots: [{ base: "build", path: "src" }] },
  });
  const r = scan(c, {
    repoRoot: root,
    buildRoot: root,
    configPath: join(root, "src/leakage-canary.json"),
  });
  rmSync(root, { recursive: true, force: true });
  assert.equal(r.vacuous, true);
  assert.ok(r.problems.some((p) => p.includes("must not scan its own word list")));
});

test("a PARTIAL run refuses unless the reduced scope is accepted out loud", () => {
  const root = tree({ "reports/a.md": "nothing here\n" });
  const c = cfg({
    reference: { vocabulary: [{ term: "BoardLayout" }] },
    scan: {
      roots: [
        { base: "repo", path: "reports" },
        { base: "build", path: "scripts" },
      ],
    },
  });
  const refused = scan(c, { repoRoot: root, buildRoot: null, skipBases: ["build"] });
  assert.equal(refused.partial, true);
  assert.equal(refused.ok, false, "a partial run is not a pass by default");
  assert.ok(refused.problems.some((p) => p.startsWith("PARTIAL")));

  const accepted = scan(c, {
    repoRoot: root,
    buildRoot: null,
    skipBases: ["build"],
    allowPartial: true,
  });
  rmSync(root, { recursive: true, force: true });
  assert.equal(accepted.ok, true);
  assert.equal(accepted.partial, true, "still labelled partial even when accepted");
  assert.equal(accepted.scanned.roots.find((x) => x.path === "scripts").state, "skipped");
});

test("a root's STATE distinguishes never-resolved from scanned-and-empty — both were `0 file(s)`", () => {
  const root = tree({ "src/a.gd": "x\n" });
  mkdirSync(join(root, "empty")); // genuinely empty — even a .keep is now an enumerated NAME
  const c = cfg({
    reference: { vocabulary: [{ term: "BoardLayout" }] },
    scan: {
      roots: [
        { base: "repo", path: "src" },
        { base: "repo", path: "empty" },
        { base: "repo", path: "typo" },
        { base: "build", path: "elsewhere" },
      ],
    },
  });
  const r = scan(c, { repoRoot: root, buildRoot: null });
  rmSync(root, { recursive: true, force: true });
  const state = (p) => r.scanned.roots.find((x) => x.path === p).state;
  assert.equal(state("src"), "scanned");
  assert.equal(state("empty"), "empty");
  assert.equal(state("typo"), "missing");
  assert.equal(state("elsewhere"), "unresolved", "no --build is NOT an empty directory");
  assert.equal(r.ok, false);
});

test("a malformed term throws rather than silently matching nothing", () => {
  assert.throws(
    () =>
      scan(cfg({ reference: { vocabulary: [{ term: "x", match: "fuzzy" }] } }), { repoRoot: REPO }),
    /match must be/,
  );
  assert.throws(
    () => scan(cfg({ reference: { vocabulary: [{ hash: "abc" }] } }), { repoRoot: REPO }),
    /wordCount/,
  );
});

// ── the supervisor-side extractor ──────────────────────────────────────────────────────────

test("terms extraction finds declared names and file stems, and drops engine vocabulary", () => {
  const ref = tree({
    "scripts/board_layout.gd":
      "class_name BoardLayout\nextends Node\n\nsignal tile_cleared\nfunc _ready():\n\tpass\n",
    "scenes/main.tscn": '[node name="AcmeTray" type="Node2D"]\n',
  });
  const c = candidates(ref);
  rmSync(ref, { recursive: true, force: true });
  const keys = [...c.keys()];
  assert.ok(keys.includes("board layout"), "class_name and file stem");
  assert.ok(keys.includes("tile cleared"), "signal");
  assert.ok(keys.includes("acme tray"), "tscn node name");
  assert.ok(!keys.includes("ready"), "_ready is engine vocabulary, not a distinctive term");
  assert.ok(!keys.includes("node"), "stoplisted");
});

test("SELECTION: a single-word term is dropped — one word is what two implementations coin alike", () => {
  const ref = tree({ "a/board.gd": "class_name Board\nfunc tick():\n\tpass\n" });
  const { kept, dropped } = select(candidates(ref));
  rmSync(ref, { recursive: true, force: true });
  assert.equal(kept.size, 0);
  assert.ok(dropped.minWords > 0);
});

test("SELECTION: a bare symbol needs MORE words than a class name — it is the noise bucket", () => {
  const ref = tree({
    "a/x.gd":
      "class_name TileBoard\nfunc tile_face():\n\tpass\nfunc on_tile_face_pressed():\n\tpass\n",
  });
  const { kept } = select(candidates(ref));
  rmSync(ref, { recursive: true, force: true });
  const kindOf = Object.fromEntries([...kept].map(([k, v]) => [k, v.kind]));
  assert.equal(kindOf["tile board"], "resource-class", "2 words is enough for a class name");
  assert.equal(kindOf["tile face"], undefined, "2 words is NOT enough for a bare symbol");
  assert.equal(kindOf["on tile face pressed"], "symbol", "4 words is");
});

test("SELECTION: a term the canary would fire on IN THE CORPUS is dropped — that IS a false positive", () => {
  const ref = tree({
    "a/tile_board.gd": "class_name TileBoard\nfunc shuffle_pool_now():\n\tpass\n",
  });
  // The corpus never DECLARES `shuffle_pool_now`; it only uses it inside a longer identifier. The
  // whole-name subtraction this replaced would have missed that. The ngram test does not, because
  // it asks the same question the canary asks: would the matcher fire here?
  const corpus = tree({ "b/other.gd": "var mShufflePoolNowCache := 1\n" });
  const { kept, dropped } = select(candidates(ref), {
    corpora: [{ root: corpus, ngrams: corpusNgrams(corpus) }],
  });
  rmSync(ref, { recursive: true, force: true });
  rmSync(corpus, { recursive: true, force: true });
  assert.ok([...kept.keys()].includes("tile board"));
  assert.ok(![...kept.keys()].includes("shuffle pool now"));
  assert.equal(dropped.corpus, 1);
});

test("SELECTION: a term nameable from the FOOTAGE is dropped — the video is not source access", () => {
  // The measured root cause of every adjudicated false positive on the first armed run: an
  // analyst who watched the footage named an element after what the screen showed. That is
  // correct footage-derived work, and no scan of builder output can tell it from a leak.
  const ref = tree({
    "a/x.gd":
      "class_name TileBoard\nfunc on_perfect_combo():\n\tpass\nfunc on_secret_debug_pass():\n\tpass\n",
  });
  const seen = tree({
    "screen-inventory.md": '3. The banner reads **"PERFECT COMBO"** when three clear in a row.\n',
  });
  const { kept, dropped } = select(candidates(ref), {
    observed: [{ root: seen, ngrams: observedNgrams(seen) }],
  });
  rmSync(ref, { recursive: true, force: true });
  rmSync(seen, { recursive: true, force: true });
  assert.ok(![...kept.keys()].includes("on perfect combo"), "knowable from the video");
  assert.ok([...kept.keys()].includes("on secret debug pass"), "never rendered — still evidence");
  assert.equal(dropped.observed, 1);
  assert.equal(dropped.corpus, 0, "counted against the right rule, not folded into the corpus");
});

test("SEVERITY: an internal symbol outranks a nameable element, because names track the screen", () => {
  const root = tree({
    "scripts/a.gd": "func on_secret_debug_pass():\n\tpass\n",
    "art/wordart_perfect_combo.png": "binary",
  });
  const r = scan(
    cfg({
      reference: {
        vocabulary: [
          { term: "on_secret_debug_pass", kind: "symbol" },
          { term: "wordart_perfect_combo", kind: "file-stem" },
        ],
      },
    }),
    { repoRoot: root, buildRoot: root },
  );
  rmSync(root, { recursive: true, force: true });
  assert.equal(r.ok, false, "both still fail the run");
  assert.equal(r.leaksBySeverity.high, 1);
  assert.equal(r.leaksBySeverity.review, 1);
  assert.equal(r.leaks.find((l) => l.kind === "symbol").severity, "high");
  assert.equal(r.leaks.find((l) => l.kind === "file-stem").severity, "review");
});

// ── the adjudication ledger ────────────────────────────────────────────────────────────────

const adjTree = () =>
  tree({ "docs/notes.md": "the reference calls this a paper-square confetti burst\n" });
const adjCfg = (adjudicated) =>
  cfg({ reference: { vocabulary: [{ term: "paper_square", kind: "file-stem" }], adjudicated } });

test("LEDGER: an examined-and-dismissed finding stops failing the run, but is still counted", () => {
  const root = adjTree();
  const open = scan(adjCfg([]), { repoRoot: root, buildRoot: root });
  assert.equal(open.ok, false, "unadjudicated, it fails");

  const r = scan(
    adjCfg([
      {
        // the term's stable ID (normalized words), not its printed label
        term: "paper square",
        file: "docs/notes.md",
        verdict: "false-positive",
        reason: "the confetti shape is visible in the footage — knowable without source access",
      },
    ]),
    { repoRoot: root, buildRoot: root },
  );
  rmSync(root, { recursive: true, force: true });
  assert.equal(r.ok, true);
  assert.equal(r.leaks.length, 0);
  assert.equal(r.adjudicated.length, 1, "counted, never hidden");
  assert.match(r.adjudicated[0].dismissedBecause, /visible in the footage/);
});

test("LEDGER: a dismissal that matches nothing REFUSES — an exemption list must not rot", () => {
  const root = adjTree();
  const r = scan(
    adjCfg([
      {
        // the term's stable ID (normalized words), not its printed label
        term: "paper square",
        file: "docs/renamed.md",
        verdict: "false-positive",
        reason: "stale after a rename",
      },
    ]),
    { repoRoot: root, buildRoot: root },
  );
  rmSync(root, { recursive: true, force: true });
  assert.equal(r.ok, false);
  assert.ok(r.problems.some((p) => p.startsWith("STALE ADJUDICATION")));
});

test("LEDGER: a dismissal survives REGENERATION — it is keyed on the digest, not the index label", () => {
  const root = tree({ "docs/notes.md": "the reference calls this a paper-square burst\n" });
  const salt = "pepper";
  const hash = hashWords(["paper", "square"], salt);
  // Same term, same salt, DIFFERENT index label — exactly what a re-run of the generator produces.
  const at = (label) =>
    scan(
      cfg({
        reference: {
          salt,
          vocabulary: [{ hash, wordCount: 2, kind: "file-stem", label }],
          adjudicated: [
            {
              term: hash,
              file: "docs/notes.md",
              verdict: "false-positive",
              reason: "visible in the footage",
            },
          ],
        },
      }),
      { repoRoot: root, buildRoot: root },
    );
  const first = at("<hashed file-stem #3042>");
  const afterRegen = at("<hashed file-stem #17>");
  rmSync(root, { recursive: true, force: true });
  assert.equal(first.ok, true);
  assert.equal(afterRegen.ok, true, "a reshuffled label must not invalidate the judgement");
  assert.equal(afterRegen.adjudicated.length, 1);
});

test("LEDGER: a dismissal with no reason, or a verdict other than false-positive, throws", () => {
  const root = adjTree();
  const bad = (a) => () => scan(adjCfg([a]), { repoRoot: root, buildRoot: root });
  assert.throws(bad({ term: "x", file: "y", verdict: "false-positive" }), /written "reason"/);
  assert.throws(
    bad({ term: "x", file: "y", verdict: "ok", reason: "r" }),
    /must be "false-positive"/,
  );
  assert.throws(
    bad({ term: "x", verdict: "false-positive", reason: "r" }),
    /both "term" and "file"/,
  );
  rmSync(root, { recursive: true, force: true });
});

test("the fragment records its own selection policy — hashed terms cannot be audited any other way", () => {
  const ref = tree({ "a/tile_board.gd": "class_name TileBoard\n" });
  const frag = toFragment(candidates(ref), { salt: "pepper" });
  rmSync(ref, { recursive: true, force: true });
  assert.equal(frag.selection.policyVersion, 1);
  assert.equal(frag.selection.kept, frag.reference.vocabulary.length);
  assert.ok(frag.selection.candidates >= frag.selection.kept);
  assert.deepEqual(Object.keys(frag.selection.dropped).sort(), [
    "corpus",
    "kind",
    "minWords",
    "observed",
  ]);
  assert.ok(frag.selection.byKind["resource-class"] >= 1);
});

test("a salted fragment carries digests, never the words, and still fires end to end", () => {
  const ref = tree({ "a/board_layout.gd": "class_name BoardLayout\n" });
  const frag = toFragment(candidates(ref), { salt: "pepper" });
  rmSync(ref, { recursive: true, force: true });
  const text = JSON.stringify(frag);
  assert.ok(!/board/i.test(text), "the fragment must not contain the protected word");
  const build = tree({ "s/x.gd": "var boardLayout := {}\n" });
  const r = scan(
    {
      schemaVersion: SCHEMA_VERSION,
      reference: frag.reference,
      scan: { roots: [{ base: "build", path: "." }] },
    },
    { repoRoot: build, buildRoot: build },
  );
  rmSync(build, { recursive: true, force: true });
  assert.equal(r.ok, false, "the hashed vocabulary still detects the leak");
  assert.ok(r.leaks.some((l) => l.matched === "boardLayout"));
});

// ── the real tree ──────────────────────────────────────────────────────────────────────────

// THE COMMITTED CONTROL, NOT SOMEBODY'S LOCAL RUN. A supervisor arming the canary on their own
// machine drops a `leakage-canary.json` at the same path this resolves — and if the test gated on
// that, one person's experiment would turn the shared pre-push hook red for every agent in the
// worktree, which is exactly what happened. A config git does not track is a working file; the
// project's declared control is the tracked one. Measured with execFileSync, no shell.
function isTracked(p) {
  try {
    execFileSync("git", ["ls-files", "--error-unmatch", "--", p], {
      windowsHide: true,
      cwd: REPO,
      stdio: ["ignore", "ignore", "ignore"],
    });
    return true;
  } catch {
    return false;
  }
}

test("REAL TREE — the declared builder artifacts carry no reference-implementation vocabulary", (t) => {
  const configPath = findConfig(REPO, null);
  if (!configPath || !existsSync(configPath)) {
    // Not a footage-derived project. The absence is asserted, not assumed: a missing config is a
    // decidable state ("this project declares no reference"), never a silently skipped check.
    assert.equal(
      configPath,
      null,
      "a config was found but is unreadable — that is a broken control, not an absent one",
    );
    return;
  }
  if (!isTracked(configPath)) {
    // Said out loud rather than skipped silently: the canary IS armed here, it just is not this
    // project's committed control. Run it directly (`leakage-canary.mjs --build <dir>`).
    t.diagnostic(`${configPath} is untracked — a local/supervisor run, not the committed control`);
    return;
  }
  const config = JSON.parse(readFileSync(configPath, "utf8"));
  // The generated game lives outside this repo, so its roots are scanned by the CLI with --build.
  // Here the repo-side roots are the standing assertion, and the reduced scope is accepted OUT
  // LOUD (allowPartial) rather than silently — a skipped root is still a skipped root.
  const r = scan(config, { repoRoot: REPO, configPath, skipBases: ["build"], allowPartial: true });
  // ENUMERATION BEFORE PROPERTY. If any of these fail, the leak assertion below would have been
  // meaningless, so they are asserted first and separately.
  assert.equal(
    r.armed,
    true,
    "a project that declares a reference must ARM the canary — identity alone is not a control",
  );
  assert.ok(r.terms.vocabulary > 0, "non-vacuity: content terms were actually declared");
  assert.deepEqual(r.problems, [], "the canary must not be refusing");
  assert.ok(r.scanned.files > 0, "non-vacuity: files were actually read");
  assert.ok(
    r.scanned.roots.every((x) => x.state === "scanned" || x.state === "skipped"),
    `every non-skipped root must have enumerated: ${JSON.stringify(r.scanned.roots.filter((x) => x.state !== "scanned" && x.state !== "skipped"))}`,
  );
  assert.deepEqual(
    r.leaks.map((l) => `${l.file}:${l.line} ${l.term} -> ${l.matched}`),
    [],
    "reference-implementation vocabulary in builder output",
  );
});

test("VACUOUS: a config under a `..name` dir of a scan root is still inside it", () => {
  const root = tree({ "src/a.gd": "x\n", "src/..cfg/leakage-canary.json": "{}" });
  const c = cfg({
    reference: { vocabulary: [{ term: "BoardLayout" }] },
    scan: { roots: [{ base: "build", path: "src" }] },
  });
  const r = scan(c, {
    repoRoot: root,
    buildRoot: root,
    configPath: join(root, "src/..cfg/leakage-canary.json"),
  });
  rmSync(root, { recursive: true, force: true });
  assert.ok(r.problems.some((p) => p.includes("must not scan its own word list")));
});
