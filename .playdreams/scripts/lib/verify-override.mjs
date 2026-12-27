// verify-override — "done, not verified": the owner closed a feature without full proof, in their own
// words (`set-feature --status done --unverified "<reason>"`). Pure functions over the ledger list
// `verifyOverrides`; the turn-end gate, the status panel and the release check all read it here.
//
// An entry holds { feature, round, codeVersion, findings, reason, at } and, once full proof exists,
// `verifiedAt`. It covers ONE feature in ONE round (`round` = feature.startedAt, re-stamped by every
// fix or resume) and only the findings it recorded. The code version is recorded, not enforced: an
// edit alone does not end an override.
//
// Finding ids read `<section>:<missing|outdated|failed>`, e.g. `smoke:missing`, `test-first:failed`.

const list = (s) => (Array.isArray(s?.verifyOverrides) ? s.verifyOverrides : []);
const roundOf = (s) => s?.feature?.startedAt ?? null;
const sectionOf = (id) => String(id).split(":")[0];

/** The override in force for the ledger's current feature and round, else null. */
export function activeOverride(s) {
  if (s?.feature?.status !== "done" && s?.stage !== "done") return null;
  const id = s?.feature?.id ?? null;
  const mine = (o) => o?.feature === id && o.round === roundOf(s);
  const last = list(s).filter(mine).at(-1);
  return last && !last.verifiedAt ? last : null;
}

/**
 * Did the owner accept this finding when closing? Exactly this one, or "no current proof" (missing or
 * outdated) of a section they accepted in any form. A failure they did not see is never covered.
 * `route` covers `route.<check>`: no route result at all is every check missing.
 */
export function covers(override, id) {
  const accepted = Array.isArray(override?.findings) ? override.findings : [];
  if (accepted.includes(id)) return true;
  if (id.endsWith(":failed")) return false;
  const section = sectionOf(id);
  return accepted.some((a) => sectionOf(a) === section || sectionOf(a) === section.split(".")[0]);
}

/** Every feature still "done, not verified": its latest entry. The current feature only while in force. */
export function openOverrides(s) {
  const latest = new Map(list(s).map((o) => [o?.feature ?? null, o]));
  latest.delete(s?.feature?.id ?? null);
  const now = activeOverride(s);
  return [...[...latest.values()].filter((o) => o && !o.verifiedAt), ...(now ? [now] : [])];
}

/** Add an entry to `s` (mutates; the caller saves it together with the status). */
export function recordUnverified(s, { findings, codeVersion, reason, at }) {
  const entry = { feature: s.feature?.id ?? null, round: roundOf(s), codeVersion, findings };
  s.verifyOverrides = [...list(s), { ...entry, reason, at }];
}

/** Full proof exists for the current feature: its open entries stop being a label. True if any did. */
export function settleOverrides(s, at = new Date().toISOString()) {
  const open = list(s).filter((o) => o?.feature === (s?.feature?.id ?? null) && !o.verifiedAt);
  for (const o of open) o.verifiedAt = at;
  return open.length > 0;
}

/** `done, not verified: "<reason>" (not proven at closing: smoke, tests)` */
export function overrideLabel(o) {
  const sections = [...new Set((o.findings ?? []).map(sectionOf))].join(", ");
  return `done, not verified: "${o.reason}" (not proven at closing: ${sections || "?"})`;
}

/** `feature F1`, or `the project` for a reference route closed with no feature. */
export const overrideSubject = (o) => (o.feature ? `feature ${o.feature}` : "the project");
