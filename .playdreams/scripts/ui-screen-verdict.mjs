#!/usr/bin/env node
import { cellName } from "./materiality.mjs";
// ui-screen-verdict — the per-screen half of THE UI-FIDELITY RULE: what a screen's elements ARE
// (mined from the flowchart's own `| Element | … |` table) and which of the four stages a screen
// fails at. Split out of ui-fidelity.mjs, which keeps the ledger-level concepts and the CLI.
//
// THE ORDER IS THE POINT. scene -> decomposition -> separability -> skin, priority 1 before
// priority 2: the pixel comparison is never reached until the screen is made of individually
// addressable parts, because a flat screenshot pasted as a background scores 100% on resemblance
// and zero on the capability.
//
// AND THE MATCHING IS ONE-TO-ONE. Every measurement and every node satisfies AT MOST ONE element
// (`name-match.mjs`). The filter it replaced let one generically named record stand for several
// elements, which is how "decomposed into N individually addressable element(s)" became a false
// statement of fact with nobody lying.
import { assignOneToOne, norm } from "./name-match.mjs";
import { effectiveBoxTolerance } from "./ui-comparison.mjs";
import { boxOutsideFrame, parseResolution, sceneNodes } from "./ui-scene.mjs";

// A screen whose scene carries fewer addressable nodes than this is one picture, not a screen.
export const MIN_SEPARABLE_NODES = 2;
// An element covering this much of the frame is full-bleed. A screen whose only substantial
// elements are full-bleed images is a pasted screenshot.
export const FULL_BLEED_COVERAGE = 0.9;
export const STAGES = ["scene", "decomposition", "separability", "skin"];
export const isUnknown = (c) => c.epistemic === "unknown";

const nonBlank = (v) => typeof v === "string" && v.trim() !== "";

// A heading resets the section, so a table under `## Layout notes` belongs to no screen and is
// never mined. Only a heading of the shape `### S2 — Home` opens one.
const SECTION_RE = /^(?:\*\*)?([A-Za-z]\d+)(?:\*\*)?\s*[—–-]\s*(.+)$/;

export function elementInventory(md) {
  if (md == null)
    return {
      ok: false,
      why: "the screens flowchart was not found — the element inventory cannot be derived",
      screens: {},
    };
  const lines = String(md).split(/\r?\n/);
  const cells = (l) =>
    l
      .trim()
      .replace(/^\|/, "")
      .replace(/\|$/, "")
      .split("|")
      .map((c) => c.trim());
  const screens = {};
  let cur = null;
  let tables = 0;
  for (let i = 0; i < lines.length; i++) {
    const h = lines[i].match(/^#{1,6}\s+(.*)$/);
    if (h) {
      const m = h[1].match(SECTION_RE);
      cur = m ? { id: m[1], name: cellName(m[2]) } : null;
      continue;
    }
    if (!cur || !lines[i].trim().startsWith("|")) continue;
    if (!/^\|[\s:|-]+\|?\s*$/.test((lines[i + 1] ?? "").trim())) continue;
    const header = cells(lines[i]);
    if (!/^element$/i.test(cellName(header[0]))) continue;
    tables += 1;
    if (!screens[cur.id])
      screens[cur.id] = { id: cur.id, name: cur.name, elements: [], excluded: [] };
    const entry = screens[cur.id];
    for (let j = i + 2; j < lines.length && lines[j].trim().startsWith("|"); j++) {
      const r = cells(lines[j]);
      const name = cellName(r[0]);
      if (!name || !norm(name)) continue;
      // EXCLUDED ONLY WHEN THE ELEMENT ITSELF IS UNKNOWN. An element whose BEHAVIOUR is `[unknown]`
      // is still on screen and its box is still measurable.
      if (/\[unknown\]/i.test(r[0] ?? "")) {
        entry.excluded.push({
          id: cur.id,
          name,
          why: "the flowchart records this element's existence as [unknown] — measuring a box for something nobody has established is on screen would be an invented requirement",
        });
        continue;
      }
      entry.elements.push({ name });
    }
  }
  return tables
    ? { ok: true, screens }
    : {
        ok: false,
        why: "the screens flowchart carries no `| Element | … |` table under any screen section",
        screens,
      };
}

// ── the verdict ──────────────────────────────────────────────────────────────
export function concept(id, extra) {
  const c = { concept: id, expected: [], found: [], missing: [], ...extra };
  // `unknown` AS A PUBLIC VERDICT IS A PROSE GUARANTEE. Its safety rested on every present and
  // FUTURE consumer remembering to treat it as blocking. So the STATUS is `violated` — the safe
  // answer, decidable by anyone who reads only that field — and the epistemics survive beside it in
  // `epistemic`, which is what the human print and the work bridge read for the `[?]` distinction.
  if (c.status === "unknown") return { ...c, status: "violated", epistemic: "unknown" };
  return c;
}

/** Which stage a screen failed at, and why. Ordered: priority 1 before priority 2. */
export function screenVerdict(entry, ctx) {
  const {
    engine,
    engineOk,
    gameDir,
    spec,
    scene,
    sceneCollision,
    sceneText,
    elements,
    measurements,
    comparisons,
    tol,
  } = ctx;
  const id = `${entry.kind}:${entry.id} ${entry.name}`;
  const base = { kind: entry.kind, priority: 1 };

  // Stage 1 — THE ENGINE PROJECT, THEN THE SCENE, AND THEY ARE DIFFERENT ANSWERS. This stage used
  // to ask one question — "is there a scene file for this screen?" — so "there is no engine project
  // at all" and "there is an engine project and no scene for THIS screen" were indistinguishable in
  // the production code, whatever any fixture wrote. That is the G36 shape exactly: the condition
  // the check exists to catch reads as the ordinary miss. `spec.markers` is consulted FIRST, and
  // "nobody looked" is `unknown` while "we looked and it is not there" is a plain violation.
  if (engineOk === false)
    return concept(id, {
      ...base,
      stage: "scene",
      status: "unknown",
      missing: [`${gameDir}/${spec.markers[0]}`],
      why: `there is no ${engine} project under config.gameDir="${gameDir}" (looked for ${spec.markers.join(", ")}), so NOTHING WAS ENUMERATED and "${entry.name}" was never looked for. That is a different answer from "we looked and there is no scene for it", and undetermined is a violation, never an exemption.`,
    });
  if (sceneCollision)
    return concept(id, {
      ...base,
      stage: "scene",
      status: "violated",
      missing: [sceneCollision.why],
      why: `"${entry.name}" has no scene file of its own — ${sceneCollision.why}`,
    });
  if (!scene)
    return concept(id, {
      ...base,
      stage: "scene",
      status: "violated",
      missing: [
        `${entry.name}: no ${spec.scene.join("/")} named for it anywhere under the engine project`,
      ],
      why: `no scene file for "${entry.name}" — there is nothing to decompose and nothing to compare (THE MATERIALITY RULE owns this one)`,
    });

  // Stage 2 — DECOMPOSITION. NO TABLE IS `unknown`, NEVER "owes nothing".
  const inv = elements[entry.id];
  if (!inv || !inv.elements.length)
    return concept(id, {
      ...base,
      stage: "decomposition",
      status: "unknown",
      why: `the flowchart names no elements for ${entry.id} — add a \`| Element | … |\` table to its detail section. A screen whose parts were never written down cannot be shown to be BROKEN INTO PARTS, and undetermined is a violation, never an exemption.`,
    });

  const want = inv.elements.map((e) => e.name);
  const wants = want.map((n, i) => ({ key: `${i}:${n}`, token: norm(n), name: n }));
  const token = norm(entry.name);
  const pool = measurements
    .filter((m) => norm(m.screen) === norm(entry.id) || norm(m.screen) === token)
    .map((m) => ({ key: m.id, token: norm(m.element), item: m }));

  // ONE MEASUREMENT SATISFIES ONE ELEMENT. Not N.
  const ma = assignOneToOne(wants, pool);
  const measuredOf = (w) => ma.byKey.get(w.key)?.item ?? null;
  if (ma.unmatched.length || ma.collisions.length)
    return concept(id, {
      ...base,
      stage: "decomposition",
      status: "violated",
      expected: want,
      found: wants.filter((w) => ma.byKey.has(w.key)).map((w) => w.name),
      missing: [
        ...ma.unmatched.map(
          (w) => `${w.name}: no ui-element measurement (role + box + source resolution)`,
        ),
        ...ma.collisions.map(
          (c) =>
            `${c.want.name}: the only measurement matching it (${c.poolKey}) is already the measurement for "${c.rival?.name ?? "another element"}" — ONE MEASUREMENT CANNOT SATISFY TWO ELEMENTS. Measure "${c.want.name}" in its own right, or name the two elements distinctly.`,
        ),
      ],
      why:
        ma.unmatched.length && ma.collisions.length
          ? `${ma.unmatched.length} of ${want.length} element(s) have NO ui-element measurement and ${ma.collisions.length} share one with another element — an unmeasured screen is a VIOLATION, never an exemption`
          : ma.collisions.length
            ? `${ma.collisions.length} of ${want.length} element(s) on ${entry.id} resolve to a measurement another element already owns — a single generically named record standing for several elements is how "decomposed into N elements" becomes a false statement of fact`
            : `${ma.unmatched.length} of ${want.length} element(s) the flowchart names for ${entry.id} have NO ui-element measurement — an unmeasured screen is a VIOLATION, never an exemption`,
    });

  // An element the footage could not resolve is outstanding work with a named remedy, not a pass.
  const unresolved = wants.filter((w) => measuredOf(w)?.unresolved === true);
  if (unresolved.length)
    return concept(id, {
      ...base,
      stage: "decomposition",
      status: "unknown",
      expected: want,
      missing: unresolved.map(
        (w) =>
          `${w.name}: measured [unknown] — remedy: ${measuredOf(w).remedy}; assumed: ${JSON.stringify(measuredOf(w).assumed)}`,
      ),
      why: `${unresolved.length} element(s) are recorded as unresolved from the footage — declared honestly with a remedy and an assumed value, and therefore OUTSTANDING until footage closes them`,
    });

  // Stage 3 — SEPARABILITY. THE TRAP THIS CHECK EXISTS FOR.
  const nodes = sceneNodes(sceneText, engine);
  const nodePool = nodes
    .map((n, i) => ({ key: `${i}:${n}`, token: norm(n), item: n }))
    .filter((p) => p.token);
  // `node: ""` USED TO MATCH EVERY NODE — `norm("")` is `""` and `n.includes("")` is true for
  // everything, so a blank field addressed the whole scene. A blank `node` is ABSENT, and the
  // element's own name is the token.
  const nodeWants = wants.map((w) => {
    const m = measuredOf(w);
    return { ...w, token: nonBlank(m?.node) ? norm(m.node) : w.token };
  });
  // ONE NODE SATISFIES ONE ELEMENT, for the same reason one measurement does.
  const na = assignOneToOne(nodeWants, nodePool);

  const coverage = (m) => {
    const r = parseResolution(m?.resolution);
    return r && m?.box ? (m.box.w * m.box.h) / (r.w * r.h) : 0;
  };
  // FULL-BLEED IS LEGITIMATE FOR EXACTLY ONE ROLE: `background`.
  const fullBleed = wants.filter(
    (w) => measuredOf(w)?.role !== "background" && coverage(measuredOf(w)) >= FULL_BLEED_COVERAGE,
  );
  // A BOX THAT IS NOT IN ITS OWN FRAME evades the coverage test by not being in the picture.
  const impossible = wants
    .map((w) => ({ w, why: boxOutsideFrame(measuredOf(w)?.box, measuredOf(w)?.resolution) }))
    .filter((x) => x.why);
  const tooFewNodes = nodes.length < Math.max(MIN_SEPARABLE_NODES, want.length);
  const flat = tooFewNodes || fullBleed.length > 0 || impossible.length > 0;
  if (flat || na.unmatched.length || na.collisions.length)
    return concept(id, {
      ...base,
      stage: "separability",
      status: "violated",
      expected: want,
      found: nodeWants.filter((w) => na.byKey.has(w.key)).map((w) => w.name),
      missing: [
        ...(tooFewNodes
          ? [
              `${scene}: ${nodes.length} addressable node(s) for ${want.length} named element(s) — this screen is one picture, not a screen`,
            ]
          : []),
        ...fullBleed.map(
          (w) =>
            `${w.name}: measured full-bleed (>=${Math.round(FULL_BLEED_COVERAGE * 100)}% of the frame) with role "${measuredOf(w).role}" — only a background may cover the frame`,
        ),
        ...impossible.map((x) => `${x.w.name}: ${x.why}`),
        ...na.unmatched.map(
          (w) => `${w.name}: no individually addressable node named for it in ${scene}`,
        ),
        ...na.collisions.map(
          (c) =>
            `${c.want.name}: the only node matching it (${c.poolKey.replace(/^\d+:/, "")}) is already the node for "${c.rival?.name ?? "another element"}" — ONE NODE CANNOT BE TWO ELEMENTS, and two elements sharing one node are not individually replaceable`,
        ),
      ],
      why: tooFewNodes
        ? `${scene} declares ${nodes.length} addressable node(s) while the design names ${want.length} element(s) — A FLAT SCREENSHOT PASTED AS A BACKGROUND WOULD MATCH THE REFERENCE PERFECTLY AND BE WORTHLESS. Decomposition is priority 1 and is not tradeable against resemblance.`
        : impossible.length
          ? `${impossible.length} element(s) on ${entry.id} carry a box that is not inside the frame it was measured in — an impossible rectangle is not a measurement and evades every coverage test`
          : fullBleed.length
            ? `${fullBleed.length} element(s) on ${entry.id} are measured full-bleed while claiming a non-background role — that is a pasted plate wearing an element's name, and it is the shape a pixel comparison rewards`
            : na.collisions.length
              ? `${na.collisions.length} of ${want.length} element(s) share a node with another element in ${scene} — a node serving two elements makes neither individually replaceable`
              : `${na.unmatched.length} of ${want.length} element(s) are not individually addressable in ${scene} — an element you cannot point at cannot be reskinned or replaced`,
    });

  // Stage 4 — THE SKIN. Only now, and only by comparison. The deltas used here are the ones
  // DERIVED from each record's rendered rect and the two resolutions, never the typed numbers.
  const problems = [];
  // AN ELEMENT JUDGED AT 30 px AND ONE JUDGED AT 6 px MUST NOT PRINT IDENTICALLY. A reader has to
  // be able to see that a pass was cheap, so every loosened tolerance is named beside its element.
  const loosened = [];
  let assumedTolerance = 0;
  for (const w of wants) {
    const m = measuredOf(w);
    const c = comparisons.get(m.id);
    const t = effectiveBoxTolerance(m, tol.box);
    if (t.basis !== "global") {
      loosened.push(
        `${w.name}: box judged at ${t.px}px — the reference's OWN ${t.provenance} uncertainty (${t.basis}), not the ${tol.box}px default (${m.id})`,
      );
      if (t.assumed) assumedTolerance += 1;
    }
    if (!c) {
      problems.push(
        `${w.name}: no comparison record for ${m.id} — fidelity is VERIFIED BY COMPARISON, never asserted`,
      );
      continue;
    }
    const worst = c.derived?.worstPx ?? c.worstPx;
    if (worst > t.px)
      problems.push(
        t.basis === "global"
          ? `${w.name}: worst box delta ${Math.round(worst * 100) / 100}px > ${t.px}px of source frame (${m.id})`
          : `${w.name}: worst box delta ${Math.round(worst * 100) / 100}px > ${t.px}px — the reference's own declared uncertainty (${t.basis}), not the ${tol.box}px default (${m.id})`,
      );
    if (m.colour != null && c.colourDeltaMax > tol.colour)
      problems.push(
        `${w.name}: colour delta ${c.colourDeltaMax} > ${tol.colour} per channel (${m.id})`,
      );
    if (m.fontSizePx != null && c.fontSizeDeltaPx > tol.font)
      problems.push(`${w.name}: font-size delta ${c.fontSizeDeltaPx}px > ${tol.font}px (${m.id})`);
  }
  // A tolerance resting on an ASSUMED uncertainty is not a measured pass. The elements still
  // report, and the screen is undetermined rather than clean.
  const status = problems.length ? "violated" : assumedTolerance ? "unknown" : "satisfied";
  return concept(id, {
    ...base,
    stage: "skin",
    priority: 2,
    status,
    expected: want,
    found: wants.filter((w) => comparisons.has(measuredOf(w).id)).map((w) => w.name),
    missing: problems,
    // Its OWN field, not folded into `missing`: a loosened tolerance is a fact about how the check
    // was run, not an item of outstanding work, and the CLI prints it under every verdict including
    // a satisfied one — which is the case where a reader most needs to see that a pass was cheap.
    tolerances: loosened,
    why: problems.length
      ? `${problems.length} element(s) have no comparison or exceed tolerance (box ${tol.box}px default, colour ${tol.colour}/255, font ${tol.font}px — box and font in the MEASUREMENT's source pixels)${
          loosened.length
            ? `; ${loosened.length} element(s) are judged at their own WIDER declared uncertainty instead`
            : ""
        }`
      : assumedTolerance
        ? `${assumedTolerance} of ${want.length} element(s) are judged at a tolerance resting on an ASSUMED uncertainty — a pass bought by an assumption is undetermined, not clean. Measure the uncertainty (provenance "measured") or narrow it.`
        : `decomposed into ${want.length} individually addressable element(s), each with its OWN measurement and its OWN node, every one compared within tolerance${
            loosened.length
              ? ` (${loosened.length} at its own measured uncertainty, WIDER than the ${tol.box}px default — see below)`
              : ""
          }`,
  });
}
