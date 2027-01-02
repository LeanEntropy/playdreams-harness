// MEMBERS-FOLLOW-LEAD groups that must also start as a whole (the character studio: plugin.json,
// plugin.mjs and the code they load; template-manifest.json `managed.groups`, rule stated). Two
// things the plain checks miss, both of which stop the studio from starting:
//   - a kept (edited) member still imports a name that the NEW version of another file dropped:
//     that file is held back too (rule kept-importer), only for a name it has today;
//   - a file outside the group imports from a member the group held back: it waits with it.
// Only a group with the stated rule is looked at, so every other group behaves as before. Pure.
import { holdIncompatible, importGaps, KEPT_IMPORTER } from "./import-group.mjs";
import { FOLLOW_LEAD, groupHolds, memberMatcher } from "./install-file-groups.mjs";

const norm = (p) => String(p).replaceAll("\\", "/");

/** `rel` -> whether it belongs to a stated-rule group (its lead included). */
function inMovingGroup(groups) {
  const tests = groups.map((g) => memberMatcher([g.lead, ...g.members]));
  return (rel) => tests.some((t) => t(rel));
}

/**
 * held: the holds so far (Map file -> hold), extended in place to a fixpoint. proposals: file -> the
 * text a write would land. current(rel): the text on disk. heldBack: files kept with a sidecar.
 * keptLocal: files kept because upstream did not change them. merged: files landing as a merge.
 */
export function holdMovingGroups({
  groups,
  held,
  staged,
  proposals,
  current,
  heldBack,
  keptLocal = [],
  merged = [],
}) {
  const moving = (Array.isArray(groups) ? groups : []).filter(
    (g) => g?.rule === FOLLOW_LEAD && g.lead && Array.isArray(g.members),
  );
  if (!moving.length) return held;
  const inGroup = inMovingGroup(moving);
  // The project's own text: a stock release is coherent with itself, an edited file may not be.
  const edited = new Set([...heldBack, ...keptLocal, ...merged].map(norm).filter(inGroup));
  if (!edited.size && ![...held.keys()].some(inGroup)) return held;
  for (let size = -1; size !== held.size; ) {
    size = held.size;
    const lands = (rel) => proposals.has(rel) && !held.has(rel) && !heldBack.has(rel);
    const add = (rel, hold) => {
      if (!held.has(rel)) held.set(rel, hold);
    };
    for (const rel of new Set([...edited, ...[...held.keys()].filter(inGroup)]))
      for (const gap of importGaps(rel, lands(rel) ? proposals.get(rel) : current(rel))) {
        if (!inGroup(gap.dep) || !lands(gap.dep)) continue;
        const had = new Set(gap.missingIn(current(gap.dep)));
        const lost = gap.missingIn(proposals.get(gap.dep)).filter((n) => !had.has(n));
        if (lost.length) add(gap.dep, { dependsOn: [rel], missing: lost, rule: KEPT_IMPORTER });
      }
    // A lead held by the group itself adds nothing: its members already wait on the kept lead.
    const kept = new Set([...heldBack]);
    for (const [rel, h] of held) if (h.rule !== FOLLOW_LEAD) kept.add(rel);
    for (const [rel, h] of groupHolds({ groups: moving, kept, staged })) add(rel, h);
    const back = new Set([...heldBack, ...held.keys()]);
    for (const [rel, h] of holdIncompatible({ proposals, current, heldBack: back })) add(rel, h);
  }
  return held;
}

/**
 * resolve-sidecars guard for the same two rules: a held file lands only when what held it is
 * settled in the same pass. entries: the plan rows (mutated); textAfter(rel): the text a file has
 * once the plan is applied; incoming(entry): the text the row would land. -> true when a row changed.
 */
export function holdMovingRows(entries, heldWithDependency, { textAfter, incoming }) {
  const byFile = new Map(entries.map((e) => [norm(e.file), e]));
  const lands = (e) => !!e?.auto && (e.verdict === "ADOPT" || e.verdict === "MERGED");
  const holds = (heldWithDependency ?? []).filter((h) =>
    [FOLLOW_LEAD, KEPT_IMPORTER].includes(h?.rule),
  );
  const blockers = (h, e) => {
    const deps = (h.dependsOn ?? []).map(norm);
    // A lead with no row left was resolved by hand.
    if (h.rule === FOLLOW_LEAD) return deps.filter((d) => byFile.get(d)?.auto === false);
    return deps.filter((d) =>
      importGaps(d, textAfter(d)).some(
        (gap) => gap.dep === norm(h.file) && gap.missingIn(incoming(e)).length,
      ),
    );
  };
  let changed = false;
  for (let again = true; again; ) {
    again = false;
    for (const h of holds) {
      const e = byFile.get(norm(h.file));
      if (!lands(e)) continue;
      const waiting = blockers(h, e);
      if (!waiting.length) continue;
      Object.assign(e, {
        verdict: "MERGE",
        confidence: "exact",
        evidence:
          h.rule === FOLLOW_LEAD
            ? `held with its group ${h.group}: resolve ${waiting.join(", ")} first, then adopt both together`
            : `your ${waiting.join(", ")} still imports ${h.missing.join(", ")} from it: change that first, then adopt it`,
        auto: false,
      });
      again = changed = true;
    }
  }
  return changed;
}
