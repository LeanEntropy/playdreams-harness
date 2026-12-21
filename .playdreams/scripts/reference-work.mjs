#!/usr/bin/env node
// reference-work — the THIRD derivation: WHAT THE DESIGN SAYS THAT THE BUILD DOES NOT HAVE.
//
//   node .playdreams/scripts/reference-work.mjs [--root <dir>] [--json <out>]
//   node .playdreams/scripts/reference-work.mjs --template
//
// WHY IT EXISTS. `/start-from-reference` is fourteen numbered steps, steps read as
// checkpoints, and several of them genuinely stop — so stopping became the house style.
// That alone would only be slow. What made it a defect is where the discoveries went:
// this project refuted its own core mechanic (a "fixed cannon, no aiming" claim, disproved
// by a later clip) and the correction reached three documents and four commits before it
// reached one line of code. A written material spec did the same. Nothing in the route
// could ask whether the build still matched the understanding, so nothing noticed.
//
// A ROUTE THAT CANNOT SAY WHAT IS LEFT CANNOT SAY IT IS DONE. `reference-stages.mjs`
// derives `productionMayStart` and `mayFinish`. Both answer "may we?"; neither answers
// "is anything outstanding?", so `mayFinish` went true over an agreed, written,
// unimplemented spec. `workRemaining` is the missing question, and `mayFinish` is now
// false while it has an answer.
//
// DERIVED, NOT STAMPED — the same rule the rest of the stage state obeys. The manifest
// declares WHICH mechanics the design names and WHERE the code that satisfies each would
// live. It never declares that one is done: `implemented` is computed against the engine
// project on disk every time it is asked, so it cannot go stale and cannot be typed in.
//
// WHAT A POINTER PROVES, AND WHAT IT DOES NOT. A pointer resolves when its file exists and
// its string appears in that file's CODE. That is a PRESENCE check on a symbol, not a
// semantic diff: it cannot tell a working implementation from a stub. A real design-to-code
// diff is not achievable and claiming one would be the vacuous pass this harness keeps
// producing. What it DOES catch is the failure that actually happened — a named mechanic
// with no code anywhere, and a refuted mechanic whose code is still there.
//
// COMMENTS ARE NOT CODE, and that is not a nicety. MEASURED: the first run of this module
// reported the per-family break thresholds `implemented` because `piece.gd` contained the
// word "break" — inside the line `## breakage/debris system -- that is polish, and out of
// scope for v1`, which says the OPPOSITE. A file that documents the absence of a mechanic
// would have satisfied the check for having it.
//
// FAIL CLOSED, EVERYWHERE. No manifest, no entries, no pointer, an unreadable reference
// table, a `descopedBy` naming a gap the absence list does not carry — every one of those
// is `unknown`, and `unknown` counts as work remaining. None of them is ever `implemented`.
// A check that reports success in proportion to how little it was handed is the exact
// family this file exists downstream of.
import "./lib/script-run.mjs";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { parseCsv } from "./csv-codec.mjs";
import { gameDirRel, readConfig } from "./game-dir.mjs";
import { materialityVerdict, materialityWork } from "./materiality.mjs";
import { ABSENCE_LIST } from "./reference-absence.mjs";
import { provenanceVerdict, visualReferenceWork } from "./reference-provenance.mjs";
import { MECHANIC_STATUSES } from "./reference-vocabulary.mjs";
import { uiFidelityVerdict, uiFidelityWork } from "./ui-fidelity.mjs";
import {
  effortSplit,
  priorityHead,
  priorityVerdict,
  screenSceneSet,
  workVocabulary,
} from "./work-priority.mjs";

export { MECHANIC_STATUSES } from "./reference-vocabulary.mjs";

export const SCHEMA_VERSION = 1;
export const MANIFEST = ".playdreams/var/reference/mechanics-manifest.json";

// Work remaining is `missing` + `unknown`. `unknown` is IN, deliberately: a mechanic
// nothing could be derived about is precisely the thing that must not let a route claim
// it is finished, and the only other shelf for it is the one marked done.
export const OUTSTANDING = ["missing", "unknown"];

const readText = (p) => {
  try {
    return existsSync(p) ? readFileSync(p, "utf8") : null;
  } catch {
    return null;
  }
};
const readJson = (p) => {
  const t = readText(p);
  try {
    return t === null ? null : JSON.parse(t);
  } catch {
    return null;
  }
};
const arr = (v) => (Array.isArray(v) ? v : v ? [v] : []);
const clip = (s, n = 140) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

// ── the code pointer ─────────────────────────────────────────────────────────

// Each line with its trailing line comment removed. `#` covers GDScript, Python and shell;
// `//` covers C#, GDShader, JS. DELIBERATELY NAIVE about a marker inside a string literal:
// cutting at a `#` in "#ff0000" can only HIDE a match, which reports work as outstanding
// that is really done. That is the fail-closed direction, and it is the one to be naive in.
export function codeOnly(text) {
  return String(text)
    .split("\n")
    .map((line) => {
      const h = line.indexOf("#");
      const s = line.indexOf("//");
      const cut = h < 0 ? s : s < 0 ? h : Math.min(h, s);
      return cut < 0 ? line : line.slice(0, cut);
    })
    .join("\n");
}

// `{file, contains}`, with `file` relative to the ENGINE PROJECT (config.gameDir) rather
// than to the repo root — the harness already isolates the compileable game there, and a
// manifest written against repo paths would break the first time the game moved.
// Returns true/false, or null for a pointer too malformed to ask anything with.
export function pointerResolves(p, gameRoot) {
  if (!p || typeof p.file !== "string" || !p.file.trim()) return null;
  if (typeof p.contains !== "string" || !p.contains) return null;
  const text = readText(join(gameRoot, p.file));
  return text === null ? false : codeOnly(text).includes(p.contains);
}

// ── the reference tables ─────────────────────────────────────────────────────
// `docs/levels-reference.csv` and its kin carry facts the build may not implement — a
// per-level ball budget against a single hardcoded constant is the case this was written
// for. What is checked here is the DESIGN's claim about the reference ("this column
// varies"), not the build's: demanding work the reference data does not actually support
// would be inventing a requirement, which is the failure the absence list exists against.
export function referenceFactHolds(fact, root) {
  if (!fact || typeof fact.csv !== "string" || typeof fact.column !== "string")
    return { ok: null, why: "referenceFact needs both `csv` and `column`" };
  const text = readText(join(root, fact.csv));
  if (text === null) return { ok: null, why: `${fact.csv} is not readable` };
  const { rows } = parseCsv(text);
  const col = (rows[0] ?? []).indexOf(fact.column);
  if (col < 0) return { ok: null, why: `${fact.csv} has no "${fact.column}" column` };
  // Blank cells are ABSENT, not a distinct value: this corpus leaves a cell empty where
  // the number was never anchored (level 500's budget failed its own consistency identity
  // and was left empty rather than guessed), and counting that as variation would let a
  // table of one real number carry the claim.
  const values = new Set(
    rows
      .slice(1)
      .map((r) => (r[col] ?? "").trim())
      .filter(Boolean),
  );
  if (fact.varies === true && values.size < 2)
    return {
      ok: false,
      why: `${fact.csv} "${fact.column}" holds ${values.size} distinct value(s) — the design says it varies and the reference table does not show that`,
    };
  return { ok: true, why: `${fact.csv} "${fact.column}": ${values.size} distinct value(s)` };
}

// ── one mechanic ─────────────────────────────────────────────────────────────
export function mechanicStatus(e, { gameRoot = ".", root = ".", gapsById = new Map() } = {}) {
  const id = typeof e?.id === "string" && e.id.trim() ? e.id.trim() : null;
  const at = (status, why) => ({
    id: id ?? "(unnamed)",
    mechanic: typeof e?.mechanic === "string" ? e.mechanic : null,
    source: typeof e?.source === "string" ? e.source : null,
    status,
    why,
  });

  if (!id) return at("unknown", "no id — an unnamed mechanic cannot be tracked to a resolution");
  if (typeof e.mechanic !== "string" || !e.mechanic.trim())
    return at(
      "unknown",
      "no `mechanic` sentence — a row with only an id says nothing about what the build owes",
    );

  // DE-SCOPED IS DECIDED FIRST. A feature the project already resolved not to build is not
  // work, and asking the code about it would report it missing for the life of the project.
  if (e.descopedBy != null) {
    const gap = gapsById.get(String(e.descopedBy));
    if (!gap)
      return at(
        "unknown",
        `descopedBy names "${e.descopedBy}", which the absence list does not carry — the cut cannot be confirmed, and an unconfirmable cut is not a cut`,
      );
    const sr = typeof gap.scopeReduction === "string" ? gap.scopeReduction.trim() : "";
    // RE-SCOPED IS WORK. A gap whose scopeReduction was withdrawn is a feature back in the
    // build, and it has to come back as work rather than stay quietly filed under dropped.
    if (!sr)
      return at(
        "missing",
        `absence-list gap "${e.descopedBy}" no longer records a scopeReduction — the feature is back in scope and nothing has built it`,
      );
    return at("descoped", `dropped by absence-list gap "${e.descopedBy}": ${clip(sr)}`);
  }

  if (e.referenceFact) {
    const f = referenceFactHolds(e.referenceFact, root);
    if (f.ok !== true)
      return at("unknown", `the reference fact behind this is undetermined — ${f.why}`);
  }

  // THE DISCOVERY-CONTRADICTS-THE-BUILD ARM. A refuted mechanic is not absent from the
  // code, it is PRESENT and wrong, so no `satisfiedBy` pointer would ever notice it. This
  // is the arm the aiming refutation needed and did not have.
  for (const p of arr(e.refutedBy)) {
    const r = pointerResolves(p, gameRoot);
    if (r === null)
      return at("unknown", "a refutedBy entry is malformed — it needs {file, contains}");
    if (r)
      return at(
        "missing",
        `the build still contains "${p.contains}" in ${p.file}, which the design has since refuted`,
      );
  }

  const sat = arr(e.satisfiedBy);
  if (!sat.length)
    return at(
      "unknown",
      "no satisfiedBy pointer — nothing names the code that would satisfy this, so it is undeterminable rather than done",
    );
  const misses = [];
  for (const p of sat) {
    const r = pointerResolves(p, gameRoot);
    if (r === null)
      return at("unknown", "a satisfiedBy entry is malformed — it needs {file, contains}");
    if (!r) misses.push(`${p.file} does not contain "${p.contains}"`);
  }
  return misses.length
    ? at("missing", misses.join(" · "))
    : at(
        "implemented",
        `${sat.length} pointer(s) resolve under the engine project — presence, not behaviour`,
      );
}

// ── the verdict ──────────────────────────────────────────────────────────────
export function workVerdict({ root = ".", doc, absenceDoc = null, since = null } = {}) {
  const manifest = doc !== undefined ? doc : readJson(join(root, MANIFEST));
  const gameDir = gameDirRel(readConfig(root));
  const gameRoot = join(root, gameDir);
  const gapsById = new Map(
    arr(absenceDoc?.gaps)
      .filter((g) => g?.id)
      .map((g) => [String(g.id), g]),
  );

  // C3 — ASSERT THE ENUMERATION BEFORE THE PROPERTY. An absent or empty manifest must
  // never read as "nothing left to build": that is the shape of every vacuous pass in this
  // harness, and it would make `mayFinish` true the moment nobody wrote the file.
  // THE MATERIALITY RULE IS WORK, NOT A REPORT. A screen the design names with no scene file is
  // exactly "what the design says that the build does not have" — the question this module asks
  // — so it belongs in `workRemaining` and therefore makes `mayFinish` false while it is broken.
  // It is derived here rather than declared in the manifest for the same reason `implemented` is:
  // nobody can type it in, and it cannot go stale. `unknown` (unreadable docs, unknown engine, no
  // engine project) arrives as `unknown` and stays outstanding.
  const materiality = materialityVerdict({ root });
  // THE UI-FIDELITY RULE IS WORK TOO, and it is the SECOND half of the same question. Materiality
  // asks whether the screen exists on disk; this asks whether it was BROKEN INTO ITS PARTS
  // (priority 1) and whether those parts look like the reference (priority 2). A screen that exists
  // as a scene and is really one pasted screenshot is exactly "what the design says that the build
  // does not have", so it belongs here and makes `mayFinish` false while it holds.
  const uiFidelity = uiFidelityVerdict({ root });
  // AND THE VISUAL-REFERENCE STATE IS THE THIRD HALF OF THE SAME QUESTION. Materiality asks whether
  // the screen exists on disk; ui-fidelity asks whether it was broken into its parts and whether
  // those parts resemble the reference. Neither can ask whether it was built FROM the reference —
  // and neither has ever asked anything at all about an ANIMATION. A win screen with confetti
  // falling the wrong way passes both: it exists, it is decomposed, and its element boxes are
  // right. Derived here rather than declared, on the same reasoning as the two above: nobody can
  // type it in and it cannot go stale.
  const provenance = provenanceVerdict({ root });

  const entries = arr(manifest?.mechanics);
  const statuses = entries.length
    ? entries.map((e) => mechanicStatus(e, { gameRoot, root, gapsById }))
    : [
        {
          id: "mechanics-manifest",
          mechanic: "the design's own list of the mechanics this build owes",
          source: MANIFEST,
          status: "unknown",
          why: manifest
            ? `${MANIFEST} declares no mechanics[] — a check over an empty set passes vacuously, so an empty manifest is undetermined and not "nothing left"`
            : `${MANIFEST} is absent — nothing states what the design says the build owes, so what is left cannot be derived (\`reference-work.mjs --template\` prints one)`,
        },
      ];
  statuses.push(...materialityWork(materiality));
  statuses.push(...uiFidelityWork(uiFidelity));
  statuses.push(...visualReferenceWork(provenance));

  const problems = [];
  const seen = new Set();
  for (const s of statuses) {
    if (seen.has(s.id))
      problems.push(`duplicate mechanic id "${s.id}" — two rows racing to describe one mechanic`);
    seen.add(s.id);
  }

  // GAMEPLAY FIRST, SCREENS SECOND — the director's standing priority, as a partition of this
  // list rather than a sentence somebody repeats (work-priority.mjs). It tags every status with a
  // `layer` and reorders `workRemaining` so gameplay leads, which is the whole point: thirty items
  // in manifest order read as thirty equal items.
  //
  // STRICTLY ADVISORY — it deliberately does NOT touch `ok`. The harness already has real gates,
  // and a blocking gate on "you are doing screen work" would fire on legitimate screen work. What
  // was missing was visibility of the ordering, not permission.
  const priority = priorityVerdict({
    statuses,
    vocab: workVocabulary({ root }),
    materiality,
    entries,
    outstanding: OUTSTANDING,
    // The EARLY arm, opt-in: screen files changed since <ref> and no other game code did, while
    // gameplay work is outstanding. Off unless a ref is passed — a default ref would make the arm
    // fire on whatever the last commit happened to be, which is a coin toss, not a measurement.
    effort: effortSplit({ root, since, screenScenes: screenSceneSet(materiality), gameDir }),
  });
  const workRemaining = priority.outstanding;
  return {
    ok: workRemaining.length === 0 && problems.length === 0,
    priority: {
      advisory: true,
      ordering: priority.ordering,
      why: priority.why,
      counts: priority.counts,
      vocabulary: priority.vocabulary,
      effort: priority.effort,
    },
    manifest: { path: MANIFEST, present: Boolean(manifest), mechanics: entries.length },
    materiality: {
      ok: materiality.ok,
      violations: materiality.violations.length,
      engine: materiality.engine,
    },
    uiFidelity: {
      ok: uiFidelity.ok,
      violations: uiFidelity.violations.length,
      byStage: uiFidelity.counts?.byStage ?? {},
    },
    visualReference: {
      ok: provenance.ok,
      violations: provenance.violations.length,
      screens: provenance.counts?.screens ?? 0,
      animations: provenance.counts?.animations ?? 0,
    },
    gameDir,
    statuses: priority.tagged,
    workRemaining,
    problems,
    counts: Object.fromEntries(
      MECHANIC_STATUSES.map((k) => [k, statuses.filter((s) => s.status === k).length]),
    ),
  };
}

export const TEMPLATE = {
  schemaVersion: SCHEMA_VERSION,
  // Civi owns this file, for the same reason she owns the GDD: on the reference lane the
  // designer owns the UNDERSTANDING, not only the write-up. This is where the understanding
  // becomes checkable against the build.
  owner: "civi",
  note: "Named mechanics the design says this build owes. `file` in every pointer is relative to config.gameDir. Status is DERIVED on every read — do not record one here. `layer` is the ONE thing you do declare: gameplay | screen, the director's standing priority (work-priority.mjs). A row without it is `unclassified`, and while any outstanding item is unclassified the ordering verdict is `unknown` — the harness never guesses which half a mechanic belongs to.",
  mechanics: [
    {
      id: "example-mechanic",
      mechanic: "one sentence saying what the game must do",
      source: "docs/GDD.md#game-mechanics",
      // GAMEPLAY FIRST, SCREENS SECOND. One word, declared once, and the ordering is checkable
      // for the life of the project instead of being repeated by whoever remembers it.
      layer: "gameplay",
      satisfiedBy: [{ file: "scripts/example.gd", contains: "func do_the_thing" }],
    },
    {
      id: "example-refuted",
      mechanic:
        "a mechanic the footage later disproved — the build still implements the old reading",
      source: "harness-3d/gap-log.md#G34",
      refutedBy: [{ file: "scripts/config.gd", contains: "const OLD_FIXED_THING" }],
      satisfiedBy: [{ file: "scripts/example.gd", contains: "func new_behaviour" }],
    },
    {
      id: "example-descoped",
      mechanic: "a feature v1 is not building",
      source: "docs/GDD.md#scope",
      descopedBy: "example-gap",
    },
  ],
};

const USAGE = `reference-work — what the design says that the build does not have,
GAMEPLAY FIRST.

  node .playdreams/scripts/reference-work.mjs [--root <dir>] [--since <gitref>] [--json <out>]
  node .playdreams/scripts/reference-work.mjs --template

Derives a status for every mechanic the manifest names — implemented | missing |
descoped | unknown — from the absence list's scopeReductions, the reference
tables, and the code under config.gameDir. Work remaining is missing + unknown.
Exits 0 only when it is empty. Unrecognised flags exit nonzero.

Every item also carries a LAYER (work-priority.mjs) and the list is printed
gameplay first. That half is ADVISORY: it never changes the exit code. --since
<gitref> adds the early ordering arm — screen files changed and no other game
code did, while gameplay work is outstanding.`;

const WORK_FLAGS = new Set(["root", "json", "since", "template", "help", "h"]);
const WORK_BOOLEANS = new Set(["template", "help", "h"]);

const entry = process.argv[1];
if (entry && import.meta.url === pathToFileURL(entry).href) {
  const argv = process.argv.slice(2);
  const flag = (n) => {
    const i = argv.indexOf(`--${n}`);
    return i >= 0 ? argv[i + 1] : undefined;
  };
  const die = (msg, code = 2) => {
    console.error(`[X] ${msg}\n\n${USAGE}`);
    process.exit(code);
  };
  if (argv.includes("--help") || argv.includes("-h")) {
    console.log(`usage:\n${USAGE}`);
    process.exit(0);
  }
  const { unknownFlags } = await import("./footage-camera.mjs");
  const stray = unknownFlags(argv, WORK_FLAGS, WORK_BOOLEANS);
  if (stray.length) die(`unrecognised flag(s): ${stray.join(" ")}`);

  if (argv.includes("--template")) {
    console.log(JSON.stringify(TEMPLATE, null, 2));
    process.exit(0);
  }

  const root = flag("root") ?? ".";
  const v = workVerdict({
    root,
    absenceDoc: readJson(join(root, ABSENCE_LIST)),
    since: flag("since"),
  });

  const out = flag("json");
  if (out) {
    mkdirSync(dirname(out), { recursive: true });
    writeFileSync(out, `${JSON.stringify(v, null, 2)}\n`);
  }
  for (const p of v.problems) console.error(`[work] [X] ${p}`);
  // Printed in PRIORITY order, gameplay first, with the layer on every line — the ordering is the
  // deliverable, and a list nobody can read the ordering off is the state this replaced.
  for (const s of v.workRemaining)
    console.error(`  [${s.status === "missing" ? "X" : "?"}] (${s.layer}) ${s.id} — ${s.why}`);
  console.log(
    `[work] ${v.workRemaining.length} outstanding of ${v.statuses.length} · ` +
      MECHANIC_STATUSES.map((k) => `${k}=${v.counts[k]}`).join(" ") +
      ` · gameDir=${v.gameDir}`,
  );
  console.log(priorityHead({ counts: v.priority.counts, ordering: v.priority.ordering }));
  console.log(`[priority] ${v.priority.why}`);
  process.exit(v.ok ? 0 : 1);
}
