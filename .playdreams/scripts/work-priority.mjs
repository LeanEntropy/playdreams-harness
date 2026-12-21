// work-priority — GAMEPLAY FIRST, SCREENS SECOND, as a partition of the work list rather than
// as a sentence somebody has to keep saying.
//
//   node .playdreams/scripts/reference-work.mjs [--since <gitref>]      # this module's report
//
// A LIBRARY WITH NO CLI OF ITS OWN, deliberately. `reference-work.mjs` is the work list, and a
// second command printing a second ordering of the same list is how two surfaces come to disagree
// about what is left. It also cannot have one: reference-work imports this module, so a CLI here
// that imported reference-work back would deadlock the moment it ran as an entry point — which it
// did, once, and the failure was a hung process rather than an error.
//
// WHY IT EXISTS. The director said it once, in words: "please first focus on the gameplay. Get
// the gameplay right as a first priority. Screens are important but on a lower priority than
// nailing the gameplay as identical as possible to the reference video." On the project that
// produced it, substantial effort then went into screens, win sequences, badges and popups while
// four gameplay defects — a lobbed ball trajectory, flat shading, z-fighting, and levels built one
// rank deep — sat unfixed. All four passed every gate. The director found all four by playing.
//
// The rule was never wrong and was never encoded, so it decayed the moment nobody repeated it.
// `reference-work.mjs` already derives WHAT IS LEFT; it had no opinion about WHAT COMES FIRST, and
// a list of thirty items in manifest order reads as thirty equal items. This module gives every
// outstanding item a LAYER and orders the list by it, so the ordering is READ rather than recalled.
//
// ADVISORY, DELIBERATELY. This never blocks and never changes an exit code. The harness already
// has real gates (A/B/C, boot-smoke, validate, the materiality and UI-fidelity rules) and a
// blocking gate on "you are doing screen work" would fire on legitimate screen work — a screen is
// a real deliverable, and the director said screens are important, not forbidden. What was missing
// was VISIBILITY of the ordering, not permission. So: `advisory: true`, exit 0, always.
//
// THE CLASSIFIER IS DERIVED, AND WHERE IT CANNOT BE, IT SAYS SO.
//
//   * Items produced by materiality / ui-fidelity / visual-reference are classified by WHICH
//     ENUMERATION their check iterates. `ui-fidelity:screen:S6 Gameplay` is SCREEN work — it is
//     the decomposition of the screen the flowchart calls "Gameplay" — and a keyword classifier
//     would have called it gameplay on the strength of its name. That case is why this is keyed on
//     the producing enumeration and not on words. (It was tried; it got that one wrong.)
//   * An ANIMATION is classified by the SURFACE its own inventory row names, resolved against the
//     screen inventory. An animation on no known surface is `unclassified`, not guessed.
//   * A MECHANIC from the manifest is classified by an explicit one-word `layer` the designer
//     declares, or — the only inference offered — by its `satisfiedBy` pointers all landing in a
//     scene file materiality already matched to a named screen. Anything else is `unclassified`.
//
// WHY NOT INFER THE MECHANICS FROM THEIR SENTENCES. Because it cannot be done honestly. "Is
// `continue-offer` gameplay or a popup?" is a real question about design intent that its one-line
// description does not settle, and every keyword rule tried on the real corpus misclassified
// something. One declared word per mechanic settles it forever; a guess settles it wrongly and
// invisibly. So an undeclared mechanic is `unclassified` and `unclassified` makes the ORDERING
// VERDICT `unknown` — never a clean bill.
//
// FAIL-HONEST DIRECTION. Under-counting gameplay work is the failure that matters here: it makes
// the neglect harder to see, which is the whole defect. So nothing is ever classified `gameplay`
// on a guess, and nothing is ever reported `gameplay-first` while anything is unclassified or
// while the vocabulary itself could not be derived. A missing flowchart, a missing GDD piece
// table, no engine project → `unknown`, never `ok`.
import { existsSync, readFileSync } from "node:fs";
import { execFileSync } from "./lib/env-child.mjs";
import { findDocs, pieceFamilies, screenInventory } from "./materiality.mjs";
import { animationInventory } from "./reference-provenance.mjs";

export const SCHEMA_VERSION = 1;

// `infrastructure` is neither, and saying so is the point: the engine project existing and there
// being exactly one `art/` root are preconditions for both layers, so counting them as either
// would corrupt the split. `unclassified` is the honest fourth — see the header.
export const LAYERS = ["gameplay", "screen", "infrastructure", "unclassified"];

// The print order. Gameplay leads; `unclassified` sits SECOND and not last, because an
// unclassified item might be gameplay and burying it under the screens would be the very
// mistake this module exists against.
export const LAYER_ORDER = ["gameplay", "unclassified", "screen", "infrastructure"];

// The producing-check families, keyed on the ENUMERATION each check iterates — not on words in
// the item's name. `materiality:texture` is gameplay because that concept iterates the GDD's piece
// families; `ui-fidelity:comparisonLedger` is screen because the ledger holds nothing but screen
// elements. `visual-reference:animation` is deliberately ABSENT: an animation is decided by its
// surface, below, and a table entry here would silently answer a question this table cannot.
export const CHECK_LAYERS = {
  "materiality:engineProject": "infrastructure",
  "materiality:assetRoot": "infrastructure",
  "materiality:screen": "screen",
  "materiality:popup": "screen",
  "materiality:hud": "screen",
  "materiality:gameplayObject": "gameplay",
  "materiality:texture": "gameplay",
  "materiality:level": "gameplay",
  "ui-fidelity:screen": "screen",
  "ui-fidelity:popup": "screen",
  "ui-fidelity:screenInventory": "screen",
  "ui-fidelity:comparisonLedger": "screen",
  "visual-reference:screen": "screen",
  "visual-reference:screenInventory": "screen",
  // PRECONDITIONS OF BOTH LAYERS, and therefore neither. An engine that will not open and a
  // measurement ledger that does not parse block gameplay and screen work alike; counting either
  // as one of them would put a precondition failure on one side of a split it sits underneath.
  // The ANIMATION inventory is here for the same reason and one more: it is the enumeration that
  // decides which layer an animation belongs to, so it cannot itself be decided by that answer.
  "ui-fidelity:engine": "infrastructure",
  "ui-fidelity:engineProject": "infrastructure",
  "ui-fidelity:measurementLedger": "infrastructure",
  "visual-reference:measurementLedger": "infrastructure",
  "visual-reference:animationInventory": "infrastructure",
  "visual-reference:citedSubjectsExist": "infrastructure",
};

const readText = (p) => {
  try {
    return existsSync(p) ? readFileSync(p, "utf8") : null;
  } catch {
    return null;
  }
};
const arr = (v) => (Array.isArray(v) ? v : v ? [v] : []);
const norm = (s) =>
  String(s ?? "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();

// ── the vocabulary ───────────────────────────────────────────────────────────
// Derived from the two design documents the route already produces, through the SAME parsers the
// materiality rule uses. Two copies of a parser are how two surfaces come to disagree about what
// the design says, and the classifier disagreeing with the check it classifies would be worse than
// no classifier at all.
export function workVocabulary({ root = ".", docsDir = "docs" } = {}) {
  const docs = findDocs(root, docsDir);
  const screensMd = docs.screens ? readText(docs.screens) : null;
  const inv = screenInventory(screensMd);
  const anim = animationInventory(screensMd);
  const fam = pieceFamilies(docs.gdd ? readText(docs.gdd) : null);

  // Every way an inventory entry can be named: its id ("S6"), its name ("Gameplay"), and the
  // "S6 Gameplay" form the work-item ids actually carry.
  const screenKeys = new Map();
  const screenIds = new Set();
  for (const e of [...arr(inv.entries), ...arr(inv.excluded)]) {
    for (const k of [e.id, e.name, `${e.id} ${e.name}`]) if (norm(k)) screenKeys.set(norm(k), e);
    if (/^[a-z]\d+$/.test(norm(e.id))) screenIds.add(norm(e.id));
  }

  const problems = [];
  if (!inv.ok) problems.push(`screen inventory: ${inv.why ?? "not derivable"}`);
  if (!fam.ok) problems.push(`piece families: ${fam.why ?? "not derivable"}`);
  // NOT a problem when absent: a project with no animations legitimately has no animation table,
  // and reference-provenance already raises that as its own violation. Classifying animations is
  // the only thing lost, and an unclassifiable animation lands in `unclassified` where it is seen.

  return {
    ok: problems.length === 0,
    problems,
    docs: { screens: docs.screens, gdd: docs.gdd },
    screens: inv.entries ?? [],
    screenKeys,
    screenIds,
    animations: arr(anim.entries),
    families: fam.families ?? [],
  };
}

/**
 * The scene files materiality already matched to a named screen, popup or HUD, relative to
 * `config.gameDir` — the same frame the manifest's pointers use.
 *
 * Materiality reports a matched screen as `"S1 Home -> scenes/screens/home.tscn"` and a HUD as the
 * bare path, so both forms are read. Parsing its report rather than re-deriving the match is
 * deliberate: a second matcher would be a second answer to "which scene is this screen?".
 */
export function screenSceneSet(materiality) {
  const out = new Set();
  for (const c of arr(materiality?.concepts)) {
    if (!["screen", "popup", "hud"].includes(c.concept)) continue;
    for (const f of arr(c.found)) {
      const s = String(f).replaceAll("\\", "/");
      const i = s.indexOf(" -> ");
      out.add(i < 0 ? s.trim() : s.slice(i + 4).trim());
    }
  }
  return out;
}

// ── one item ─────────────────────────────────────────────────────────────────

// The manifest's declared layer. Only `gameplay` and `screen` are declarable — `infrastructure`
// is a property of a harness-derived concept, never of a mechanic the design owns, and
// `unclassified` is an outcome rather than a choice.
export const DECLARABLE_LAYERS = ["gameplay", "screen"];

/**
 * `{ layer, basis, why }` for one work item. `entry` is the mechanics-manifest row behind it when
 * there is one (manifest items only); `vocab` and `screenScenes` come from the two helpers above.
 */
export function classifyWork(status, { vocab: raw, screenScenes = new Set(), entry = null } = {}) {
  const id = String(status?.id ?? "");
  const at = (layer, basis, why) => ({ layer, basis, why });
  const vocab = {
    screenKeys: new Map(),
    screenIds: new Set(),
    animations: [],
    families: [],
    ...(raw ?? {}),
  };

  // 1 — the producing check's own enumeration.
  const parts = id.split(":");
  if (parts.length >= 2) {
    const family = `${parts[0]}:${parts[1]}`;
    const mapped = CHECK_LAYERS[family];
    if (mapped)
      return at(mapped, "check-enumeration", `${family} iterates the ${mapped} enumeration`);

    // 2 — an animation, by the surface its own inventory row names.
    if (family === "visual-reference:animation") {
      const key = parts.slice(2).join(":").trim();
      const row = vocab.animations.find(
        (a) =>
          norm(`${a.id} ${a.name}`) === norm(key) ||
          norm(a.name) === norm(key) ||
          norm(a.id) === norm(key),
      );
      if (!row)
        return at(
          "unclassified",
          "animation-surface",
          `no animation-inventory row matches "${key}", so the surface it plays on is unknown — and an animation could belong to either layer`,
        );
      if (!row.surface)
        return at(
          "unclassified",
          "animation-surface",
          `animation "${row.name}" declares no Surface — add a Surface column to the animation inventory and the layer follows from it`,
        );
      const screen = vocab.screenKeys.get(norm(row.surface));
      if (screen)
        return at(
          "screen",
          "animation-surface",
          `plays on "${row.surface}", which the screen inventory names`,
        );
      // A TRANSITION cell names two screens ("S6 Gameplay → S7"), so the whole-cell lookup misses.
      // Matching an inventory ID as a whole token is still exact — `S6` is a structured id, not an
      // English word — and an animation between two screens is screen work either way.
      const idHit = norm(row.surface)
        .split(" ")
        .find((t) => /^[a-z]\d+$/.test(t) && vocab.screenIds.has(t));
      if (idHit)
        return at(
          "screen",
          "animation-surface",
          `surface "${row.surface}" names screen id "${idHit.toUpperCase()}"`,
        );
      const famHit = vocab.families.find((f) => norm(row.surface).split(" ").includes(f));
      if (famHit)
        return at(
          "gameplay",
          "animation-surface",
          `plays on "${row.surface}", a piece family the GDD names`,
        );
      return at(
        "unclassified",
        "animation-surface",
        `surface "${row.surface}" matches neither the screen inventory nor a GDD piece family`,
      );
    }
  }

  // 3 — a manifest mechanic the designer declared.
  if (entry && entry.layer != null) {
    const declared = String(entry.layer).trim().toLowerCase();
    if (DECLARABLE_LAYERS.includes(declared))
      return at(declared, "declared", `the manifest declares layer "${declared}"`);
    return at(
      "unclassified",
      "declared",
      `the manifest declares layer "${entry.layer}", which is not one of ${DECLARABLE_LAYERS.join(" | ")}`,
    );
  }

  // 4 — the only inference offered on a mechanic: every pointer lands in a scene file materiality
  // already matched to a named screen. Exact, not a guess. The converse is NOT inferred — a
  // pointer outside a screen scene proves nothing, since UI logic lives in ordinary scripts too.
  if (entry) {
    const pointers = [...arr(entry.satisfiedBy), ...arr(entry.refutedBy)]
      .map((p) => (typeof p?.file === "string" ? p.file.replaceAll("\\", "/") : null))
      .filter(Boolean);
    if (pointers.length && pointers.every((f) => screenScenes.has(f)))
      return at(
        "screen",
        "pointer-in-screen-scene",
        `every pointer lands in a scene the flowchart names: ${pointers.join(", ")}`,
      );
    return at(
      "unclassified",
      "undeclared",
      'the manifest row declares no `layer` — a mechanic\'s sentence cannot settle whether it is gameplay or screen, so it is undetermined rather than guessed. Add `"layer": "gameplay"` or `"screen"` to the row.',
    );
  }

  return at(
    "unclassified",
    "unrecognised",
    `nothing classifies work item "${id}" — it comes from no enumeration this module knows`,
  );
}

// ── the ordering ─────────────────────────────────────────────────────────────

/** Stable sort into LAYER_ORDER. Within a layer, input order is preserved. */
export function orderWork(items) {
  return items
    .map((s, i) => [s, i])
    .sort((a, b) => {
      const la = LAYER_ORDER.indexOf(a[0].layer ?? "unclassified");
      const lb = LAYER_ORDER.indexOf(b[0].layer ?? "unclassified");
      return la === lb ? a[1] - b[1] : la - lb;
    })
    .map(([s]) => s);
}

// ── the effort arm (optional, git) ───────────────────────────────────────────
// The terminal form of the violation — "every screen item is done and gameplay still is not" —
// only fires at the end, which is far too late to be useful. THIS is the director's actual
// observation, and it is decidable: of the engine-project files changed since <ref>, how many are
// screens the flowchart names, and how many are anything else.
//
// Measured with execFileSync and no shell. A count taken through a shell pipe was silently
// truncated on this project (50 read where the true value was 260), and a plan built on a
// truncated count is worse than no count.
export function changedFiles(root, since) {
  try {
    const out = execFileSync("git", ["-C", root, "diff", "--name-only", `${since}...HEAD`], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    });
    return {
      ok: true,
      files: out
        .split("\n")
        .map((s) => s.trim())
        .filter(Boolean),
    };
  } catch (e) {
    return {
      ok: false,
      files: [],
      why: `git diff against "${since}" failed: ${String(e.message ?? e).split("\n")[0]}`,
    };
  }
}

export function effortSplit({ root = ".", since, screenScenes, gameDir, files = null }) {
  if (!since) return null;
  // `files` is the injection point the tests use, so the SPLIT is testable without a git fixture
  // for every case. The git path itself is exercised too — a split that only ever ran on a
  // hand-fed array would not prove the diff it is meant to read.
  const d = files ? { ok: true, files } : changedFiles(root, since);
  if (!d.ok) return { ok: false, since, why: d.why, screenFiles: [], gameplayFiles: [] };
  const prefix = gameDir && gameDir !== "." ? `${gameDir}/` : "";
  const screenFiles = [];
  const gameplayFiles = [];
  for (const f of d.files) {
    if (prefix && !f.startsWith(prefix)) continue; // outside the engine project — docs, harness, CI
    const rel = prefix ? f.slice(prefix.length) : f;
    (screenScenes.has(rel) ? screenFiles : gameplayFiles).push(rel);
  }
  return {
    ok: true,
    since,
    screenFiles,
    gameplayFiles,
    why: `${screenFiles.length} changed file(s) are screens the flowchart names, ${gameplayFiles.length} are other game code`,
  };
}

// ── the verdict ──────────────────────────────────────────────────────────────
export const ORDERINGS = ["gameplay-first", "screens-ahead", "unknown"];

/**
 * `statuses` are reference-work's, each already carrying `status`. `entries` is the manifest's
 * `mechanics[]` (used to find the declared layer per id). Never blocks: `advisory` is always true.
 */
export function priorityVerdict({
  statuses = [],
  vocab,
  materiality = null,
  entries = [],
  outstanding = ["missing", "unknown"],
  effort = null,
} = {}) {
  const screenScenes = screenSceneSet(materiality);
  const byId = new Map(
    arr(entries)
      .filter((e) => e?.id)
      .map((e) => [String(e.id).trim(), e]),
  );
  const tagged = statuses.map((s) => {
    const c = classifyWork(s, { vocab, screenScenes, entry: byId.get(String(s.id)) ?? null });
    return { ...s, layer: c.layer, layerBasis: c.basis, layerWhy: c.why };
  });

  const left = tagged.filter((s) => outstanding.includes(s.status));
  const count = (list) =>
    Object.fromEntries(LAYERS.map((l) => [l, list.filter((s) => s.layer === l).length]));
  const counts = { all: count(tagged), outstanding: count(left) };

  // THE VERDICT. `unknown` wins over everything, and it wins on the two conditions under which a
  // clean answer would be a lie: the vocabulary could not be derived from the design documents, or
  // some outstanding item could not be placed. Both are common, both are honest, and both used to
  // be the shape of a vacuous pass.
  let ordering = "gameplay-first";
  const why = [];
  if (!vocab.ok) {
    ordering = "unknown";
    why.push(
      `the layer vocabulary is not derivable — ${vocab.problems.join(" · ")}. Nothing can be ordered against a design nobody can read.`,
    );
  }
  if (counts.outstanding.unclassified > 0) {
    ordering = "unknown";
    why.push(
      `${counts.outstanding.unclassified} outstanding item(s) are unclassified — an unclassified item may be gameplay, so "gameplay first" cannot be confirmed while any remain. Declare \`layer\` on the manifest rows below.`,
    );
  }
  if (ordering !== "unknown") {
    // The terminal form: every screen item this route can see is finished, and gameplay is not.
    if (counts.outstanding.gameplay > 0 && counts.outstanding.screen === 0) {
      ordering = "screens-ahead";
      why.push(
        `${counts.outstanding.gameplay} gameplay item(s) outstanding with NO screen work left — screens were finished ahead of the gameplay they sit around.`,
      );
    }
  }
  // The early form, from git: screens were touched since <ref> and nothing else was, while
  // gameplay work is outstanding. This is the one that can fire mid-build, when it still helps.
  if (
    effort?.ok &&
    counts.outstanding.gameplay > 0 &&
    effort.screenFiles.length > 0 &&
    effort.gameplayFiles.length === 0
  ) {
    ordering = ordering === "unknown" ? "unknown" : "screens-ahead";
    why.push(
      `since ${effort.since}, ${effort.screenFiles.length} screen file(s) changed and NO other game code did, while ${counts.outstanding.gameplay} gameplay item(s) are outstanding.`,
    );
  }
  if (!why.length)
    why.push(
      counts.outstanding.gameplay > 0
        ? `${counts.outstanding.gameplay} gameplay item(s) lead the list, ahead of ${counts.outstanding.screen} screen item(s).`
        : "no gameplay work outstanding.",
    );

  return {
    schemaVersion: SCHEMA_VERSION,
    // ADVISORY. This verdict never gates anything; `ok` mirrors `ordering` for readability and is
    // deliberately not wired to an exit code anywhere.
    advisory: true,
    ordering,
    ok: ordering === "gameplay-first",
    why: why.join(" "),
    counts,
    vocabulary: {
      ok: vocab.ok,
      screens: vocab.screens.length,
      animations: vocab.animations.length,
      families: vocab.families.length,
      problems: vocab.problems,
    },
    effort,
    tagged,
    ordered: orderWork(tagged),
    outstanding: orderWork(left),
  };
}

/** The one line a report leads with. Gameplay first, literally. */
export function priorityHead(v) {
  const c = v.counts.outstanding;
  const split = LAYER_ORDER.filter((l) => c[l] > 0)
    .map((l) => `${l}=${c[l]}`)
    .join(" ");
  const verdict =
    v.ordering === "screens-ahead"
      ? "[X] SCREENS AHEAD OF GAMEPLAY"
      : v.ordering === "unknown"
        ? "[?] ORDERING UNKNOWN"
        : "[V] gameplay first";
  return `[priority] ${verdict} · outstanding ${split || "none"} · ADVISORY`;
}
