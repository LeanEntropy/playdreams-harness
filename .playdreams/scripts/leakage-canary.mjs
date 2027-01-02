#!/usr/bin/env node
// leakage-canary — "a builder that worked from video + research only cannot be carrying the
// reference implementation's vocabulary."
//
//   node .playdreams/scripts/leakage-canary.mjs [--config <path>] [--build <dir>] [--json]
//
// THE RULE THIS MAKES STRUCTURAL. A footage-to-game builder works from the FOOTAGE and from
// DOMAIN RESEARCH. It never has access to the reference game's project — not its source, not its
// GDD, not its art. Only the supervisor comparing the build against the reference holds that
// access. Until now that rule lived as a sentence pasted into each dispatch, which is exactly the
// class of rule the doctrine says must become code (Non-negotiable #8): prose erodes, a test does
// not. The next project has NO reference at all, so the method must never depend on one.
//
// WHAT THIS IS AND IS NOT. It is a CANARY over the builder's OUTPUT, not a capability boundary.
// It cannot stop a leak; it detects one after the fact, which is the decidable half. The
// PreToolUse companion (hooks/builder-isolation.mjs) is a speed bump and says so in its own
// header. The real boundary is that the reference is ABSENT from the builder's environment.
//
// NAMES THE PROJECT vs CONTAINS ITS CONTENT — the whole design turns on this cut, so the config
// carries two disjoint lists:
//   identity[]    the names by which the reference is KNOWN (project, developer, video file).
//                 A provenance citation naming the source of the video is a RIGHTS RECORD, not
//                 leaked content, so identity is ALLOWED by default and merely enumerated.
//   vocabulary[]  tokens that could only come from the reference IMPLEMENTATION — symbol and
//                 identifier names, layout ids, resource class names, file stems. Any occurrence
//                 anywhere in builder output is a FAILURE.
// Vocabulary is judged first: a term that happens to contain an identity name is still a leak.
//
// CONVENTION-INDEPENDENT MATCHING. A leaked identifier rarely survives verbatim — `BoardLayout`
// arrives as `board_layout`, `boardLayoutCache`, `board-layout`. So the default `words` matcher
// splits both the needle and every atom of the scanned line into lowercase words (camel, snake,
// kebab, digit boundaries) and asks whether the needle's word sequence is a CONTIGUOUS
// SUBSEQUENCE of one atom's. `tile face` therefore matches `tile_face`, `mTileFaceAtlas` and
// `TILE-FACE`, and does NOT match the unrelated word `tiles`. `literal` is available for
// path-shaped terms where word splitting is the wrong instrument.
//
// THE CONFIG MUST NOT ITSELF BE A LEAK CHANNEL. It is supervisor-side and lives OUTSIDE every
// scan root — the scanner refuses (exit 2) if its own config sits inside one, because a canary
// that finds its own word list is decoration. A term may be given as a salted `hash` instead of
// plaintext, so an operator can generate the vocabulary inside the reference tree
// (leakage-canary-terms.mjs) and hand the builder side a config that never contains the words.
//
// ENUMERATION IS ASSERTED BEFORE THE PROPERTY, and every failure of it is exit 2, never 0: no
// config, ZERO VOCABULARY TERMS (identity alone measures naming, not content — and there is no
// waiver for it), zero files enumerated, a root that never resolved, a root that resolved to
// nothing, a partial run not explicitly accepted with --allow-partial. Each root reports a STATE
// (`scanned` / `empty` / `unresolved` / `missing` / `skipped`) because printing all five as
// `0 file(s)` is precisely how an unenumerable run comes to read as a clean one. A green canary
// must mean "it was armed, it enumerated, it looked and found nothing".
import "./lib/script-run.mjs";
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { basename, isAbsolute, join, relative, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { escapesDir } from "./lib/win-cmd.mjs";
import { repoRoot as repoRootFrom } from "./paths.mjs";

export const SCHEMA_VERSION = 1;

// Where a supervisor-side config is looked for: the project ROOT, deliberately one place rather
// than a search path. It sits outside every plausible scan root (those name the game's subtrees),
// it is committed and reviewable, and a game project has no other sensible home for it. Override
// with --config or $PLAYDREAMS_LEAKAGE_CANARY_CONFIG when the supervisor keeps it elsewhere.
export const CONFIG_CANDIDATES = ["leakage-canary.json"];

// Text formats a builder's source, data and manifests actually arrive in. Anything else is
// skipped by extension — no binary sniffing, because an unreadable byte stream cannot be
// word-matched anyway and a silent binary skip would be an invisible exemption.
export const DEFAULT_EXTENSIONS = [
  ".gd",
  ".gdshader",
  ".tscn",
  ".tres",
  ".godot",
  ".cfg",
  ".import",
  ".cs",
  ".ts",
  ".js",
  ".mjs",
  ".json",
  ".md",
  ".txt",
  ".yaml",
  ".yml",
  ".csv",
];

// Directories never worth scanning: engine caches, build output, dependency trees.
export const DEFAULT_EXCLUDE_DIRS = [
  ".godot",
  ".import",
  ".git",
  "node_modules",
  ".export",
  ".local",
];

// SEVERITY IS A PROPERTY OF THE TERM'S KIND, because the two classes fail differently.
//
// A `file-stem` or `resource-class` is a NAME, and names track what is on screen — the first
// armed run's four false positives were three file-stems and one resource-class, every one of
// them vocabulary an analyst could have produced by watching the video. A bare `symbol` never
// renders: nobody learns `_on_tile_face_pressed` from a screen recording, so a hit on one is the
// finding that actually implies source access.
//
// Both still fail the run. The split exists so the adjudicator reads the ones that matter first
// instead of four lines of equal weight.
export const RENDERABLE_KINDS = new Set(["file-stem", "resource-class"]);
export const severityOf = (kind) => (RENDERABLE_KINDS.has(kind) ? "review" : "high");

// THE ADJUDICATION LEDGER, and why a canary needs one to stay switched on.
//
// The first armed run produced 4 findings and a human judged all 4 false positives. Without a
// place to record that judgement, the committed test stays red forever and the next person
// deletes it — which is how every noisy check dies. So a finding a supervisor has EXAMINED and
// DISMISSED is recorded in the config by term label, file and a written reason, and stops
// failing the run. It is still counted and printed, so a build cannot accumulate dismissals
// quietly.
//
// A DISMISSAL THAT NO LONGER MATCHES ANYTHING IS A REFUSAL, not a shrug. Stale entries are how an
// exemption list rots into a blanket: the file was renamed, the term regenerated, and the line
// now silently excuses nothing — or worse, would excuse something new. Deleting the line is a
// one-second fix, so the cost of strictness here is near zero and the cost of laxity is the whole
// control.
//
// KEYED ON `term` = THE TERM'S STABLE ID, never its printed label. A salted fragment labels terms
// by index (`<hashed file-stem #3042>`) and every regeneration reshuffles those, so a
// label-keyed ledger would go wholly stale — and therefore wholly refusing — the first time the
// supervisor re-ran the generator. The id is the digest (or, for a plaintext term, its normalized
// words), which is a function of the vocabulary and the salt and survives regeneration.
const adjKey = (term, file) => `${term} :: ${String(file).replaceAll("\\", "/")}`;

export function compileAdjudications(list) {
  const map = new Map();
  list.forEach((a, i) => {
    if (!a?.term || !a?.file) throw new Error(`adjudicated[${i}]: needs both "term" and "file"`);
    if (a.verdict !== "false-positive")
      throw new Error(
        `adjudicated[${i}]: verdict must be "false-positive" (got ${JSON.stringify(a.verdict)}) — ` +
          "a ledger entry dismisses a finding, so there is nothing else it can say",
      );
    if (!String(a.reason ?? "").trim())
      throw new Error(
        `adjudicated[${i}]: needs a written "reason" — an unexplained dismissal is not one`,
      );
    map.set(adjKey(a.term, a.file), { ...a, hits: 0 });
  });
  return map;
}

// Split an identifier-ish string into lowercase words across every naming convention in play:
// camelCase, PascalCase, ACRONYMBoundary, snake_case, kebab-case, and letter/digit boundaries.
export function words(s) {
  return String(s)
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2")
    .replace(/([A-Za-z])([0-9])/g, "$1 $2")
    .replace(/([0-9])([A-Za-z])/g, "$1 $2")
    .split(/[^A-Za-z0-9]+/)
    .filter(Boolean)
    .map((w) => w.toLowerCase());
}

// A maximal run of identifier/path-id characters. `res://art/tile_face.png` yields
// `res`, `art`, `tile_face`, `png` — so a file-stem term matches the stem and not the path.
const ATOM_RE = /[A-Za-z0-9_$-]+/g;
export const atoms = (line) => line.match(ATOM_RE) ?? [];

// Atoms with their offsets, grouped into RUNS. Two atoms share a run when only whitespace (or
// markdown emphasis) separates them, which is what makes "Acme Tiles" one name and
// "tile = 1; var face" two unrelated tokens.
export function runsOf(line) {
  const ms = [...line.matchAll(ATOM_RE)].map((m) => ({
    text: m[0],
    at: m.index,
    words: words(m[0]),
  }));
  const runs = [];
  for (const m of ms) {
    const prev = runs.at(-1)?.at(-1);
    const gap = prev ? line.slice(prev.at + prev.text.length, m.at) : null;
    if (prev && /^[\s*_~`]*$/.test(gap)) runs.at(-1).push(m);
    else runs.push([m]);
  }
  return runs;
}

// Is `needle` (a word array) a contiguous subsequence of `hay` (a word array)?
export function containsSequence(hay, needle) {
  if (needle.length === 0 || needle.length > hay.length) return false;
  for (let i = 0; i + needle.length <= hay.length; i++) {
    let ok = true;
    for (let j = 0; j < needle.length; j++)
      if (hay[i + j] !== needle[j]) {
        ok = false;
        break;
      }
    if (ok) return true;
  }
  return false;
}

export const hashWords = (ws, salt) =>
  createHash("sha256")
    .update(`${salt}:${ws.join(" ")}`)
    .digest("hex");

// Normalize one declared term into the shape the scanner matches with. A term is either
// plaintext (`term`) or a salted digest (`hash`); `label` is what a finding prints, so a hashed
// term never forces the scanner to print the word it was protecting.
// THREE MATCH MODES, because two different things are being looked for.
//   words   the needle's words are a contiguous subsequence of ONE atom — how a leaked
//           IDENTIFIER survives (`tile face` in `m_tileFaceAtlas`). Default for vocabulary[].
//   name    the same, but allowed to span atoms separated by WHITESPACE ONLY — how a project
//           NAME appears in prose ("footage from Acme Tiles"). Default for identity[]. It does
//           not span `= 1; var`, so unrelated code words on one line still do not collide.
//   literal case-insensitive substring of the raw line — for path shapes word-splitting breaks.
export function compileTerm(raw, i, defaultMatch = "words") {
  const t = typeof raw === "string" ? { term: raw } : { ...raw };
  const kind = t.kind ?? "unclassified";
  if (t.hash) {
    const ws = Number(t.wordCount);
    if (!Number.isInteger(ws) || ws < 1)
      throw new Error(`term[${i}]: a hashed term needs an integer wordCount >= 1`);
    const h = String(t.hash).toLowerCase();
    // id, NOT label: a hashed fragment labels terms by INDEX, and indices shift on every
    // regeneration. An adjudication keyed on the label would go stale the moment the supervisor
    // re-ran the generator; keyed on the digest it survives, because the digest is a function of
    // the words and the salt.
    return {
      mode: "hash",
      hash: h,
      id: h,
      wordCount: ws,
      kind,
      label: t.label ?? `<hashed #${i}>`,
    };
  }
  if (typeof t.term !== "string" || !t.term.trim())
    throw new Error(`term[${i}]: needs a non-empty "term" or a "hash"`);
  const match = t.match ?? defaultMatch;
  if (!["words", "name", "literal"].includes(match))
    throw new Error(
      `term[${i}]: match must be "words", "name" or "literal", got ${JSON.stringify(match)}`,
    );
  if (match === "literal")
    return {
      mode: "literal",
      needle: t.term.toLowerCase(),
      id: t.term.toLowerCase(),
      kind,
      label: t.label ?? t.term,
    };
  const ws = words(t.term);
  if (ws.length === 0) throw new Error(`term[${i}]: "${t.term}" contains no matchable word`);
  return { mode: match, needle: ws, id: ws.join(" "), kind, label: t.label ?? t.term };
}

// Every match of the compiled term set on one line. `salt` is required only when hashed terms
// are present; the hashed path enumerates each atom's contiguous word subsequences at exactly
// the lengths some hashed term declares, so the cost stays proportional to the declared set.
export function matchLine(line, compiled, { salt = "", hashLengths = new Set() } = {}) {
  const hits = [];
  const lower = line.toLowerCase();
  const runs = runsOf(line);
  const hit = (c, m, matched) =>
    hits.push({ term: c.label, termId: c.id, kind: c.kind, column: m.at + 1, matched });

  for (const c of compiled) {
    if (c.mode === "literal") {
      const at = lower.indexOf(c.needle);
      if (at >= 0)
        hits.push({
          term: c.label,
          termId: c.id,
          kind: c.kind,
          column: at + 1,
          matched: line.slice(at, at + c.needle.length),
        });
      continue;
    }
    if (c.mode === "words") {
      for (const run of runs) {
        const m = run.find((a) => containsSequence(a.words, c.needle));
        if (m) {
          hit(c, m, m.text);
          break;
        }
      }
      continue;
    }
    if (c.mode === "name") {
      let done = false;
      for (const run of runs) {
        const flat = run.flatMap((a) => a.words);
        const owner = run.flatMap((a, i) => a.words.map(() => i));
        for (let s = 0; s + c.needle.length <= flat.length && !done; s++) {
          if (!containsSequence(flat.slice(s, s + c.needle.length), c.needle)) continue;
          const a0 = run[owner[s]];
          const a1 = run[owner[s + c.needle.length - 1]];
          hit(c, a0, line.slice(a0.at, a1.at + a1.text.length));
          done = true;
        }
        if (done) break;
      }
    }
    // hash mode is resolved below in one pass over the atoms, not once per term
  }
  if (hashLengths.size === 0) return hits;
  const byHash = new Map();
  for (const c of compiled) if (c.mode === "hash") byHash.set(c.hash, c);
  for (const run of runs)
    for (const a of run)
      for (const n of hashLengths)
        for (let s = 0; s + n <= a.words.length; s++) {
          const c = byHash.get(hashWords(a.words.slice(s, s + n), salt));
          if (c) hit(c, a, a.text);
        }
  return hits;
}

// Scan one file's text. Returns a finding per (line, term) hit — never a count only, so every
// number this tool reports can be traced back to a file and a line.
export function scanText(text, compiled, opts) {
  const out = [];
  const lines = text.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++)
    for (const h of matchLine(lines[i], compiled, opts)) out.push({ line: i + 1, ...h });
  return out;
}

const globToRe = (g) =>
  new RegExp(
    `^${g
      .replaceAll("\\", "/")
      .split("**")
      .map((p) =>
        p
          .replace(/[.+^${}()|[\]\\]/g, "\\$&")
          .replaceAll("*", "[^/]*")
          .replaceAll("?", "[^/]"),
      )
      .join(".*")}$`,
    "i",
  );

export const matchesAny = (p, globs) =>
  globs.some((g) => globToRe(g).test(p.replaceAll("\\", "/")));

// Every file under one declared root, depth-first, each flagged `readable` when its extension is
// a text format whose CONTENTS can be scanned.
//
// EVERY file is enumerated, not only the text ones, because a NAME is evidence: a PNG carried
// across from the reference keeps `tile_face_board.png` even though there is nothing inside it a
// word matcher could read. The art is explicitly in scope — "the GDD, the art, everything" — so
// the name of a binary is checked even when its bytes are not.
export function walk(root, { extensions, excludeDirs }) {
  const found = [];
  const stack = [root];
  while (stack.length) {
    const cur = stack.pop();
    let st;
    try {
      st = statSync(cur);
    } catch {
      continue;
    }
    if (st.isFile()) {
      found.push({ path: cur, readable: extensions.some((e) => cur.toLowerCase().endsWith(e)) });
      continue;
    }
    if (!st.isDirectory()) continue;
    for (const e of readdirSync(cur, { withFileTypes: true })) {
      if (e.isDirectory() && excludeDirs.includes(e.name)) continue;
      stack.push(join(cur, e.name));
    }
  }
  return found.sort((a, b) => a.path.localeCompare(b.path));
}

const asList = (v) => (Array.isArray(v) ? v : []);

// Resolve a declared root against its base: "build" (the generated game, supplied by --build or
// config.scan.buildRoot) or "repo" (the supervisor repo holding the footage-derived reports).
function resolveRoot(entry, { repoRoot, buildRoot }) {
  const e = typeof entry === "string" ? { base: "build", path: entry } : entry;
  const base = e.base === "repo" ? repoRoot : buildRoot;
  if (!base)
    return {
      ...e,
      abs: null,
      error: `root "${e.path}" is build-relative but no --build/buildRoot was given`,
    };
  return { ...e, abs: resolve(base, e.path) };
}

// The whole scan. Pure over its inputs apart from the filesystem read, so the test can drive it
// over a planted tree and over the real one with the same call.
// `skipBases` deliberately makes an incomplete run VISIBLE rather than silent: a root whose base
// is skipped (the generated game lives outside this repo and no --build was supplied) is listed
// as skipped, and the whole result is stamped `partial` so a green partial run can never be read
// as a full pass. A size- or availability-based skip that vanishes from the tally is the exact
// defect this pipeline has already shipped once.
export function scan(
  config,
  { repoRoot, buildRoot, configPath, skipBases = [], allowPartial = false },
) {
  const problems = [];
  if (config?.schemaVersion !== SCHEMA_VERSION)
    problems.push(`schemaVersion must be ${SCHEMA_VERSION}`);
  const ref = config?.reference ?? {};
  const salt = ref.salt ?? "";
  const vocab = asList(ref.vocabulary).map((t, i) => compileTerm(t, i, "words"));
  const ident = asList(ref.identity).map((t, i) => compileTerm(t, i, "name"));
  // NOT ARMED IS NOT A PASS, AND THERE IS NO WAIVER. Identity terms measure whether the reference
  // is NAMED; only vocabulary measures whether its CONTENT leaked. An earlier revision let a
  // written `vocabularyWaiver` turn "0 content terms" into exit 0 — which reproduced, inside the
  // tool built to enforce non-vacuity, exactly the defect it exists to catch: a reader saw PASS
  // where nothing had been armed. The waiver is gone. A canary with no vocabulary refuses.
  const armed = vocab.length > 0;
  if (!armed)
    problems.push(
      "NOT ARMED — 0 vocabulary terms. Identity alone measures whether the reference is NAMED, " +
        "never whether its CONTENT leaked, so this run cannot pass. Generate the vocabulary with " +
        "leakage-canary-terms.mjs (supervisor side) and declare it in reference.vocabulary.",
    );
  if (ref.vocabularyWaiver !== undefined)
    problems.push(
      "reference.vocabularyWaiver is no longer honoured — a waiver that converts an unarmed " +
        "canary into a pass is the vacuity defect this tool exists to refuse. Remove the key and arm it.",
    );
  const policy = ref.identityPolicy ?? "allow";
  if (policy !== "allow" && policy !== "provenance-only")
    problems.push(`identityPolicy must be "allow" or "provenance-only"`);
  const provenancePaths = asList(ref.identityProvenancePaths);
  const adjudications = compileAdjudications(asList(ref.adjudicated));

  const sc = config?.scan ?? {};
  const extensions = asList(sc.extensions).length ? sc.extensions : DEFAULT_EXTENSIONS;
  const excludeDirs = asList(sc.excludeDirs).length ? sc.excludeDirs : DEFAULT_EXCLUDE_DIRS;
  const excludeGlobs = asList(sc.exclude);
  const build = buildRoot ?? (sc.buildRoot ? resolve(repoRoot, sc.buildRoot) : null);

  const roots = asList(sc.roots).map((r) => resolveRoot(r, { repoRoot, buildRoot: build }));
  if (roots.length === 0)
    problems.push("scan.roots is empty — a canary with no scope looked at nothing");

  // ENUMERATE FIRST, THEN ASSERT THE PROPERTY. Every root carries a STATE: "0 files" because the
  // root was never resolved, is genuinely empty, or was skipped are three different facts, and
  // printing all three as `0 file(s)` is how an unenumerable run reads as a clean one.
  const files = [];
  const perRoot = [];
  let partial = false;
  for (const r of roots) {
    if (skipBases.includes(r.base ?? "build")) {
      partial = true;
      perRoot.push({ ...r, files: 0, state: "skipped" });
      continue;
    }
    if (r.error) {
      problems.push(r.error);
      perRoot.push({ ...r, files: 0, state: "unresolved" });
      continue;
    }
    if (!existsSync(r.abs)) {
      problems.push(`declared root does not exist: ${r.abs}`);
      perRoot.push({ ...r, files: 0, state: "missing" });
      continue;
    }
    if (configPath && !escapesDir(relative(r.abs, resolve(configPath))))
      problems.push(
        `the config ${configPath} lives inside scan root ${r.abs} — move it out; a canary must not scan its own word list`,
      );
    const all = walk(r.abs, { extensions, excludeDirs });
    const fs_ = all.filter((f) => !matchesAny(relative(r.abs, f.path), excludeGlobs));
    // An excluded file is COUNTED and printed. A skip that vanishes from the tally is an
    // invisible exemption, and this pipeline has already shipped one of those. `read` is the
    // subset whose CONTENTS were scanned; the rest had only their names checked.
    perRoot.push({
      ...r,
      files: fs_.length,
      read: fs_.filter((f) => f.readable).length,
      excluded: all.length - fs_.length,
      state: fs_.length ? "scanned" : "empty",
    });
    if (fs_.length === 0) problems.push(`declared root resolved to 0 scannable files: ${r.abs}`);
    files.push(...fs_);
  }
  if (files.length === 0) problems.push("0 files scanned — nothing was enumerated");
  // A partial run is not a pass either. It is allowed only when the caller says so out loud,
  // because "some roots were skipped" and "the tree is clean" are different claims.
  if (partial && !allowPartial)
    problems.push(
      `PARTIAL — ${perRoot.filter((r) => r.state === "skipped").length} declared root(s) were skipped. ` +
        "Supply the missing base (--build) or accept the reduced scope explicitly with --allow-partial.",
    );

  const hashLengths = new Set(
    [...vocab, ...ident].filter((c) => c.mode === "hash").map((c) => c.wordCount),
  );
  const leaks = [];
  const provenance = [];
  for (const f of files) {
    let text = "";
    if (f.readable)
      try {
        text = readFileSync(f.path, "utf8");
      } catch {
        text = "";
      }
    const rel = relative(repoRoot, f.path).replaceAll("\\", "/");
    // THE PATH IS SCANNED TOO, not only the bytes. A file carried across from the reference keeps
    // its NAME, and a content-only scan reads `board_layout.gd` as clean because the identifier
    // never appears inside it. Measured: of 51 generated terms, 22 were file stems that fired on
    // no file's contents at all — a content-only canary was blind to the most obvious leak shape
    // there is. Findings carry `where` so a path hit is never confused with a content hit.
    const path$ = basename(f.path);
    for (const h of scanText(text, vocab, { salt, hashLengths }))
      leaks.push({ file: rel, where: "content", ...h, severity: severityOf(h.kind) });
    for (const h of scanText(path$, vocab, { salt, hashLengths }))
      leaks.push({ file: rel, where: "path", ...h, line: 0, severity: severityOf(h.kind) });
    for (const h of [
      ...scanText(text, ident, { salt, hashLengths }).map((x) => ({ ...x, where: "content" })),
      ...scanText(path$, ident, { salt, hashLengths }).map((x) => ({
        ...x,
        where: "path",
        line: 0,
      })),
    ]) {
      const allowed = policy === "allow" || matchesAny(rel, provenancePaths);
      (allowed ? provenance : leaks).push({
        file: rel,
        ...h,
        class: allowed ? "provenance" : "identity-outside-provenance",
      });
    }
  }
  // Partition against the ledger BEFORE the verdict, and refuse on any entry that matched nothing.
  const dismissed = [];
  const open = [];
  for (const l of leaks) {
    const a = adjudications.get(adjKey(l.termId ?? l.term, l.file));
    if (a) {
      a.hits += 1;
      dismissed.push({ ...l, dismissedBecause: a.reason });
    } else open.push(l);
  }
  const stale = [...adjudications.values()].filter((a) => a.hits === 0);
  for (const a of stale)
    problems.push(
      `STALE ADJUDICATION — the ledger dismisses "${a.term}" in ${a.file}, but nothing there matches ` +
        "any more. Delete the entry; an exemption that excuses nothing is how an exemption list rots.",
    );

  return {
    schemaVersion: SCHEMA_VERSION,
    ok: problems.length === 0 && open.length === 0,
    armed,
    vacuous: problems.length > 0,
    partial,
    problems,
    terms: { vocabulary: vocab.length, identity: ident.length, identityPolicy: policy },
    scanned: {
      files: files.length,
      read: files.filter((f) => f.readable).length,
      excluded: perRoot.reduce((n, r) => n + (r.excluded ?? 0), 0),
      roots: perRoot.map((r) => ({
        base: r.base ?? "build",
        path: r.path,
        state: r.state,
        files: r.files,
        read: r.read ?? 0,
        excluded: r.excluded ?? 0,
      })),
    },
    leaksBySeverity: {
      high: open.filter((l) => l.severity === "high").length,
      review: open.filter((l) => l.severity === "review").length,
      identity: open.filter((l) => !l.severity).length,
    },
    leaks: open,
    adjudicated: dismissed,
    staleAdjudications: stale,
    provenance,
  };
}

export function findConfig(repoRoot, explicit) {
  if (explicit) return isAbsolute(explicit) ? explicit : resolve(repoRoot, explicit);
  const env = process.env.PLAYDREAMS_LEAKAGE_CANARY_CONFIG;
  if (env) return isAbsolute(env) ? env : resolve(repoRoot, env);
  for (const c of CONFIG_CANDIDATES) if (existsSync(join(repoRoot, c))) return join(repoRoot, c);
  return null;
}

// A root's state, spelled so that "never resolved" can never be mistaken for "scanned and empty".
const ROOT_STATE = {
  scanned: (rt) =>
    `${rt.files} file(s) enumerated, ${rt.read} read${rt.excluded ? `, ${rt.excluded} excluded` : ""}`,
  empty: () => "NOT ENUMERATED — resolved, but 0 scannable files",
  unresolved: () => "NOT RESOLVED — its base was never supplied (--build)",
  missing: () => "NOT FOUND — the declared path does not exist",
  skipped: () => "SKIPPED — base deliberately excluded from this run",
};

function report(r, configPath) {
  // THE ARMED/ENUMERATED VERDICT COMES FIRST, before any finding. A reader who stops after two
  // lines must not be able to mistake an unarmed run for a clean one.
  const L = [`leakage canary — config ${configPath}`];
  L.push(
    r.armed
      ? `  ARMED: ${r.terms.vocabulary} vocabulary term(s), ${r.terms.identity} identity (policy: ${r.terms.identityPolicy})`
      : `  NOT ARMED: 0 vocabulary term(s) — content leakage is NOT MEASURED by this run` +
          ` (${r.terms.identity} identity term(s) only)`,
  );
  L.push(
    `  enumerated: ${r.scanned.files} file(s) (${r.scanned.read} contents read, the rest name-only) over ${r.scanned.roots.filter((x) => x.state === "scanned").length}/${r.scanned.roots.length} root(s); ${r.scanned.excluded} excluded by glob`,
  );
  for (const rt of r.scanned.roots)
    L.push(`    ${rt.base}:${rt.path} — ${(ROOT_STATE[rt.state] ?? (() => rt.state))(rt)}`);
  for (const p of r.problems) L.push(`  REFUSED: ${p}`);
  if (r.provenance.length)
    L.push(
      `  provenance (identity named, allowed — a rights record): ${r.provenance.length} occurrence(s)`,
    );
  for (const p of r.provenance.slice(0, 20))
    L.push(`    ${p.file}:${p.line}:${p.column}  ${p.term} -> ${p.matched}`);
  if (r.adjudicated.length)
    L.push(
      `  ADJUDICATED (${r.adjudicated.length}): examined and dismissed by a supervisor; counted, never hidden` +
        r.adjudicated
          .map((a) => `\n      ${a.file}:${a.line}  ${a.term} — ${a.dismissedBecause}`)
          .join(""),
    );
  if (r.leaks.length) {
    L.push(
      `  LEAK: ${r.leaks.length} unadjudicated occurrence(s) of reference-implementation vocabulary`,
    );
    const groups = [
      [
        "HIGH",
        "high",
        "internal identifiers — these never render, so nobody learns them from the video",
      ],
      [
        "REVIEW",
        "review",
        "nameable elements — may coincide with on-screen text; adjudicate against the footage",
      ],
    ];
    for (const [label, sev, why] of groups) {
      const g = r.leaks.filter((p) => (p.severity ?? "high") === sev);
      if (g.length === 0) continue;
      L.push(`    ${label} (${g.length}): ${why}`);
      for (const p of g)
        L.push(
          `      ${p.file}:${p.line}:${p.column}  [${p.kind}/${p.where}] ${p.term} -> ${p.matched}`,
        );
    }
  }
  L.push(
    !r.armed
      ? "VERDICT: NOT ARMED (exit 2) — this run measured no content leakage and is not a pass"
      : r.vacuous
        ? "VERDICT: REFUSED (exit 2) — the canary could not enumerate what it was asked to check"
        : r.ok
          ? `VERDICT: CLEAN${r.partial ? " (PARTIAL — reduced scope, accepted with --allow-partial)" : ""} (exit 0)`
          : "VERDICT: LEAK (exit 1)",
  );
  return L.join("\n");
}

const entry = process.argv[1];
if (entry && import.meta.url === pathToFileURL(entry).href) {
  const argv = process.argv.slice(2);
  const arg = (n) => {
    const i = argv.indexOf(n);
    if (i < 0) return null;
    if (i + 1 >= argv.length) {
      console.error(`[leakage-canary] ${n} needs a value`);
      process.exit(2);
    }
    return argv[i + 1];
  };
  const repoRoot = repoRootFrom(import.meta.url);
  const configPath = findConfig(repoRoot, arg("--config"));
  if (!configPath || !existsSync(configPath)) {
    console.error(
      `[leakage-canary] no config. Looked for --config, $PLAYDREAMS_LEAKAGE_CANARY_CONFIG, then ${CONFIG_CANDIDATES.join(", ")} under ${repoRoot}.`,
    );
    process.exit(2);
  }
  const b = arg("--build");
  let r;
  try {
    r = scan(JSON.parse(readFileSync(configPath, "utf8")), {
      repoRoot,
      configPath,
      buildRoot: b ? (isAbsolute(b) ? b : resolve(repoRoot, b)) : null,
      skipBases: argv.flatMap((a, i) => (a === "--skip-base" ? [argv[i + 1]] : [])),
      allowPartial: argv.includes("--allow-partial"),
    });
  } catch (err) {
    console.error(`[leakage-canary] config error: ${err?.message ?? err}`);
    process.exit(2);
  }
  console.log(argv.includes("--json") ? JSON.stringify(r, null, 2) : report(r, configPath));
  process.exit(r.vacuous ? 2 : r.ok ? 0 : 1);
}
