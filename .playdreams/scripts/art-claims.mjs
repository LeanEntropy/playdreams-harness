// art-claims — turn the frozen art-structure derivation into CITABLE CLAIMS, in
// the same shape as the reference trace, so a slot can name the evidence that
// promotes it past `provisional-template`.
//
// WHY THIS EXISTS AND WHY IT IS GENERATED. The slot contract refuses to promote a
// slot unless `measuredFrom` names a claim that exists and was not refused. Until
// now the only claim source was the rule/geometry trace, which says nothing about
// art composition — so every art slot except one was stuck at
// `provisional-template` no matter how well it had actually been measured. This
// closes that gap WITHOUT weakening the rule: the claims are derived from the
// frozen structure document mechanically, and the document's own
// `couldNotDetermine` list becomes REFUSED claims (`unknown: true`) that can never
// back a promotion. A thing the footage could not settle stays unsettled by
// construction rather than by anyone remembering.

export const SCHEMA_VERSION = 1;

const slug = (s) =>
  String(s)
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, "-")
    .replace(/^-|-$/g, "");

function ref(structure) {
  return [
    {
      sourceUrl: `file://${structure.video}`,
      at: `${structure.sampling?.gameplayFrames ?? "?"} gameplay frames sampled at ${structure.sampling?.fps ?? "?"} fps from a ${structure.captureSize?.w}x${structure.captureSize?.h} capture`,
      accessedAt: (structure.frozenAt ?? new Date().toISOString()).slice(0, 10),
    },
  ];
}

// Every entity yields the same three structural claims, because those are the
// three questions the stage exists to answer: how many pieces, in what order,
// and what kind of asset each piece is.
function entityClaims(entity, refs) {
  const id = slug(entity.id);
  const claims = [
    {
      id: `ART-${id}-PIECES`,
      field: `art.${entity.id}.pieceCountLowerBound`,
      statement: `"${entity.label ?? entity.id}" is composed of at least ${entity.pieceCountLowerBound} distinct art pieces: ${(entity.pieces ?? []).map((p) => p.id).join(", ")}`,
      value: {
        lowerBound: entity.pieceCountLowerBound,
        pieces: (entity.pieces ?? []).map((p) => ({
          id: p.id,
          assetKind: p.assetKind,
          layer: p.layer,
          optional: p.optional === true,
        })),
      },
      domain: (entity.screens ?? []).join(", ") || "unspecified",
      tier: "observed",
      confidence: "high",
      loadBearing: true,
      riskClass: "art-structure",
      // The ceiling, carried ON the claim rather than in a footnote: footage sees
      // the composite, never the authoring, so this is a floor and says so.
      bound: "lower",
      refs,
    },
    {
      id: `ART-${id}-LAYERING`,
      field: `art.${entity.id}.layering`,
      statement: `"${entity.label ?? entity.id}" composites ${(entity.layering ?? []).join(" over ")}`,
      value: entity.layering ?? [],
      domain: (entity.screens ?? []).join(", ") || "unspecified",
      tier: "observed",
      confidence: (entity.layering ?? []).length >= 2 ? "high" : "low",
      loadBearing: true,
      riskClass: "art-structure",
      refs,
    },
  ];

  for (const piece of entity.pieces ?? []) {
    const geom = piece.sizeCapturePx ?? piece.boundsNormToTile ?? piece.boundsNormToButton;
    if (!geom) continue;
    claims.push({
      id: `ART-${id}-${slug(piece.id)}-GEOM`,
      field: `art.${entity.id}.${piece.id}.geometry`,
      statement: piece.evidence ?? `geometry of the ${piece.id} piece`,
      value: {
        assetKind: piece.assetKind,
        layer: piece.layer,
        size: piece.sizeCapturePx ?? null,
        bounds: piece.boundsNormToTile ?? piece.boundsNormToButton ?? null,
        pivot: piece.pivot ?? null,
      },
      domain: (entity.screens ?? []).join(", ") || "unspecified",
      tier: "observed",
      confidence: piece.pivot?.provenance?.startsWith("assumed") ? "medium" : "high",
      loadBearing: true,
      riskClass: "art-structure",
      refs,
    });
  }

  for (const st of entity.states ?? []) {
    const decidable = st.decidable !== false;
    claims.push({
      id: `ART-${id}-STATE-${slug(st.name)}`,
      field: `art.${entity.id}.state.${slug(st.name).toLowerCase()}`,
      statement: decidable
        ? `the "${st.name}" state is achieved by ${st.mechanism}${st.separateArt === false ? " — no separate image is required" : ""}`
        : `the "${st.name}" state exists but its mechanism could NOT be determined from the footage`,
      value: { mechanism: st.mechanism, separateArt: st.separateArt ?? null },
      domain: (entity.screens ?? []).join(", ") || "unspecified",
      tier: decidable ? "observed" : "refused",
      confidence: decidable ? "high" : "none",
      loadBearing: true,
      riskClass: "art-structure",
      // A refusal is not a measurement. Marked so the slot validator rejects it
      // as backing evidence, which is the whole safety property.
      ...(decidable ? {} : { unknown: true, reason: st.reason ?? "undetermined from footage" }),
      refs,
    });
  }
  return claims;
}

export function artClaims(structure) {
  if (!structure || !Array.isArray(structure.entities)) {
    throw new Error("artClaims: expected a derived art-structure document with entities[]");
  }
  const refs = ref(structure);
  const claims = structure.entities.flatMap((e) => entityClaims(e, refs));

  // The document's own list of things it could not settle becomes refused claims.
  // Generated, not written by hand: an unknown that a person has to remember to
  // record is an unknown that eventually is not recorded.
  (structure.couldNotDetermine ?? []).forEach((text, i) => {
    claims.push({
      id: `ART-UNKNOWN-${String(i + 1).padStart(3, "0")}`,
      field: "art.undetermined",
      statement: text,
      value: null,
      domain: "the supplied footage",
      tier: "refused",
      confidence: "none",
      loadBearing: true,
      riskClass: "art-structure",
      unknown: true,
      reason: "the footage does not contain the evidence this would need",
      refs,
    });
  });

  const seen = new Set();
  for (const c of claims) {
    if (seen.has(c.id)) throw new Error(`artClaims: duplicate claim id ${c.id}`);
    seen.add(c.id);
  }
  return {
    schemaVersion: SCHEMA_VERSION,
    title: "Art-structure claims derived from the reference footage",
    source: structure.video,
    derivedFrom: structure.freeze ?? null,
    generatedBy: "art-claims.mjs — regenerate, never hand-edit",
    claims,
  };
}

// Merge the art claims with the rule/geometry trace so a slot can cite either.
// Duplicate ids are a hard error rather than a silent overwrite: two different
// measurements answering to one name is precisely how a refusal gets laundered
// into a fact.
export function mergeTraces(...traces) {
  const claims = [];
  const seen = new Map();
  for (const t of traces) {
    for (const c of t?.claims ?? []) {
      if (seen.has(c.id)) {
        throw new Error(`mergeTraces: claim id "${c.id}" appears in two traces`);
      }
      seen.set(c.id, true);
      claims.push(c);
    }
  }
  return { schemaVersion: SCHEMA_VERSION, merged: traces.length, claims };
}
