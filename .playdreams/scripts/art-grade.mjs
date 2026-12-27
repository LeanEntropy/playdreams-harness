// art-grade — the STRUCTURAL grade: does every real art asset have exactly one
// slot to drop into, with matching piece count, layering and pivot?
//
// It is deliberately NOT a similarity score. Fidelity is out of scope for this
// stage; the question is replaceability. The failure being graded for is the one
// the director named: discovering at replacement time that a real tile is three
// layered images while our entity accepts one, so swapping art means REWRITING
// the entity instead of dropping in files.
//
// So the verdicts are about slots, and the worst of them is not "wrong size" —
// it is UNSLOTTED: a real asset with nowhere to go, or a slot that is not an
// image slot at all (a symbol drawn as TEXT cannot receive a symbol PNG).
//
// Pure: takes the frozen derived structure and a real-asset inventory, returns a
// report. No I/O, so the grade is reproducible from two JSON documents.

export const VERDICTS = ["matched", "mismatched", "missing", "unassessed"];

// The severities the grade distinguishes. `blocking` means a real asset cannot be
// dropped in without changing code — the whole point of the stage.
export const SEVERITIES = ["blocking", "degraded", "note"];

const rank = { blocking: 0, degraded: 1, note: 2 };

// Does the target entity offer an IMAGE slot for each piece the reference needs?
// A piece whose slot is text, a code-drawn primitive, or absent is blocking: no
// file can be dropped into it.
export function gradePieces(derivedPieces, targetSlots) {
  const findings = [];
  const byId = new Map(targetSlots.map((s) => [s.id, s]));
  for (const piece of derivedPieces) {
    const slot = byId.get(piece.id);
    if (!slot) {
      findings.push({
        severity: piece.optional ? "degraded" : "blocking",
        piece: piece.id,
        kind: "no-slot",
        detail: `the reference composes this entity from a "${piece.id}" piece and the target has no slot for it${
          piece.optional ? " (optional piece, so degraded rather than blocking)" : ""
        }`,
      });
      continue;
    }
    if (slot.accepts !== "image" && piece.assetKind !== "none-measured") {
      findings.push({
        severity: "blocking",
        piece: piece.id,
        kind: "not-an-image-slot",
        detail: `slot "${slot.id}" accepts "${slot.accepts}", so a real image for this piece cannot be dropped in — the entity would have to be rewritten`,
      });
    }
    if (piece.assetKind === "9-slice" && slot.nineSlice !== true) {
      findings.push({
        severity: "blocking",
        piece: piece.id,
        kind: "flat-slot-for-sliced-asset",
        detail: `the reference asset is a 9-slice and slot "${slot.id}" is flat — a sliced asset needs a slice-inset contract, not just a texture`,
      });
    }
  }
  for (const slot of targetSlots) {
    if (!derivedPieces.some((p) => p.id === slot.id)) {
      findings.push({
        severity: "note",
        piece: slot.id,
        kind: "extra-slot",
        detail: `the target has a slot the reference does not require; harmless, but it will stay empty`,
      });
    }
  }
  return findings;
}

// Layering is ordered, so it is compared as a sequence over the pieces both sides
// share. Two entities can have the same pieces and still composite wrongly.
export function gradeLayering(derivedOrder, targetOrder) {
  const shared = derivedOrder.filter((id) => targetOrder.includes(id));
  const targetShared = targetOrder.filter((id) => shared.includes(id));
  if (shared.length < 2) return [];
  const same = shared.every((id, i) => targetShared[i] === id);
  return same
    ? []
    : [
        {
          severity: "degraded",
          kind: "layer-order",
          detail: `reference composites ${shared.join(" -> ")}; target composites ${targetShared.join(" -> ")}`,
        },
      ];
}

// A state the reference achieves with a tint needs NO image slot. A state it
// achieves with separate art DOES. Getting this backwards in either direction is
// a real finding: a missing slot blocks replacement, a redundant one wastes work.
export function gradeStates(derivedStates, targetStates) {
  const findings = [];
  const byName = new Map((targetStates ?? []).map((s) => [s.name, s]));
  for (const st of derivedStates ?? []) {
    if (st.decidable === false) continue;
    const t = byName.get(st.name);
    if (!t) {
      findings.push({
        severity: st.mechanism === "tint" ? "note" : "blocking",
        kind: "missing-state",
        detail: `the reference has a "${st.name}" state (${st.mechanism}) the target does not implement`,
      });
      continue;
    }
    if (t.mechanism !== st.mechanism) {
      findings.push({
        severity: st.mechanism === "separate-art" ? "blocking" : "degraded",
        kind: "state-mechanism",
        detail: `"${st.name}": reference uses ${st.mechanism}, target uses ${t.mechanism}`,
      });
    }
  }
  return findings;
}

// Pivots are normalized, so they compare directly. The tolerance exists because
// the reference pivot is usually an ASSUMPTION (centre-of-bounds) rather than a
// measurement — a difference inside it is not evidence of anything.
export function gradePivots(derivedPieces, targetSlots, { tolerance = 0.02 } = {}) {
  const byId = new Map(targetSlots.map((s) => [s.id, s]));
  const findings = [];
  for (const piece of derivedPieces) {
    const slot = byId.get(piece.id);
    if (!slot?.pivot || !piece.pivot) continue;
    const dx = Math.abs(slot.pivot.x - piece.pivot.x);
    const dy = Math.abs(slot.pivot.y - piece.pivot.y);
    if (dx > tolerance || dy > tolerance) {
      findings.push({
        severity: "degraded",
        piece: piece.id,
        kind: "pivot",
        detail: `pivot ${slot.pivot.x},${slot.pivot.y} vs reference ${piece.pivot.x},${piece.pivot.y}${
          piece.pivot.provenance ? ` (reference pivot provenance: ${piece.pivot.provenance})` : ""
        }`,
      });
    }
  }
  return findings;
}

export function gradeEntity(derived, target) {
  if (!target) {
    return {
      entity: derived.id,
      verdict: "missing",
      pieceCountReference: derived.pieceCountLowerBound,
      pieceCountTarget: 0,
      findings: [
        {
          severity: "blocking",
          kind: "entity-missing",
          detail: `the target has no "${derived.id}" entity at all, so none of its ${derived.pieceCountLowerBound} reference pieces has anywhere to land`,
        },
      ],
    };
  }
  const findings = [
    ...gradePieces(derived.pieces ?? [], target.slots ?? []),
    ...gradeLayering(derived.layering ?? [], target.layering ?? []),
    ...gradeStates(derived.states, target.states),
    ...gradePivots(derived.pieces ?? [], target.slots ?? []),
  ].sort((a, b) => rank[a.severity] - rank[b.severity]);
  const blocking = findings.filter((f) => f.severity === "blocking");
  return {
    entity: derived.id,
    verdict: blocking.length ? "mismatched" : findings.length ? "matched" : "matched",
    imageSlotsTarget: (target.slots ?? []).filter((s) => s.accepts === "image").length,
    pieceCountReference: derived.pieceCountLowerBound,
    pieceCountTarget: (target.slots ?? []).length,
    blockingCount: blocking.length,
    findings,
  };
}

// The headline number the stage exists to produce: how many real assets have
// EXACTLY ONE slot to drop into. An asset mapped to no slot cannot be dropped in;
// an asset mapped to several is ambiguous, which is the same problem wearing a
// different hat.
export function gradeAssetCoverage(realAssets, targetSlots) {
  const rows = realAssets.map((asset) => {
    const matches = targetSlots.filter(
      (s) => s.accepts === "image" && (s.assetIds ?? []).includes(asset.id),
    );
    return {
      asset: asset.id,
      file: asset.file,
      slots: matches.map((m) => m.id),
      status: matches.length === 1 ? "one-slot" : matches.length === 0 ? "no-slot" : "ambiguous",
    };
  });
  return {
    total: rows.length,
    oneSlot: rows.filter((r) => r.status === "one-slot").length,
    noSlot: rows.filter((r) => r.status === "no-slot").map((r) => r.asset),
    ambiguous: rows.filter((r) => r.status === "ambiguous").map((r) => r.asset),
    rows,
  };
}

export function gradeReport(derivedDoc, targetDoc) {
  const targets = new Map((targetDoc?.entities ?? []).map((e) => [e.id, e]));
  const entities = (derivedDoc?.entities ?? []).map((d) => gradeEntity(d, targets.get(d.id)));
  const coverage = gradeAssetCoverage(
    targetDoc?.realAssets ?? [],
    (targetDoc?.entities ?? []).flatMap((e) => e.slots ?? []),
  );
  return {
    schemaVersion: 1,
    derivedFrom: derivedDoc?.video ?? null,
    entities,
    summary: {
      matched: entities.filter((e) => e.verdict === "matched").length,
      mismatched: entities.filter((e) => e.verdict === "mismatched").length,
      missing: entities.filter((e) => e.verdict === "missing").length,
      blockingFindings: entities.reduce((a, e) => a + (e.blockingCount ?? 0), 0),
    },
    assetCoverage: coverage,
  };
}
