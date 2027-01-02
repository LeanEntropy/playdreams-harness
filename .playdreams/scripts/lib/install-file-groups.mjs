// MANIFEST FILE GROUPS (agent base/role-layer plan U4): files that only work with a given version of
// another file — the role-layer persona files and the projector that composes them. A group in
// template-manifest.json `managed.groups` is { id, lead, members, why, rule? }. Two rules:
//
//   (default) members-follow-lead — when an update keeps the lead at the project's version
//     (customized, unknown, or held with its own dependency), every member it would write is held
//     back too: the project's old file stays, the new one goes to <file>.harness-new, and the summary
//     names the group. A kept old projector therefore never meets a role-layer persona.
//   lead-needs-members (MCP & tokens plan M5.2, rule E9) — the lead is written only when EVERY member
//     is active with stock content after the run (written now, or already stock on disk). Otherwise
//     the lead is held: the project keeps its current lead (the full doctrine, which still holds
//     every rule), the new one goes to <lead>.harness-new, and the summary names the member to adopt.
//     Members are never held by this rule.
// A group may state the default rule by name ("rule": "members-follow-lead"). Its files must also
// start as a whole: lib/moving-groups.mjs adds the import checks, and resolve-sidecars keeps a held
// member waiting while its lead is unresolved. A group without a rule is not affected by either.
// Pure; no I/O.

const norm = (p) => String(p).replaceAll("\\", "/");
// A member may hold `*` for one path segment (`.playdreams/personas/*/agent.md`), so a persona
// added to the registry is held with the projector without a manifest edit.
export const memberMatcher = (members) => {
  const exact = new Set(members.map(norm).filter((m) => !m.includes("*")));
  const globs = members
    .map(norm)
    .filter((m) => m.includes("*"))
    .map(
      (m) =>
        new RegExp(
          `^${m
            .split("*")
            .map((s) => s.replace(/[.+?^${}()|[\]\\]/g, "\\$&"))
            .join("[^/]+")}$`,
        ),
    );
  return (rel) => exact.has(rel) || globs.some((re) => re.test(rel));
};

export const LEAD_NEEDS_MEMBERS = "lead-needs-members";
export const FOLLOW_LEAD = "members-follow-lead";

/**
 * groups: the manifest's managed.groups; kept: rels kept at the project's version; staged: the
 * writes about to land ([{ relN }]); active: rels already on disk with stock content (current or
 * unchanged). -> Map file -> { dependsOn, missing, group, rule?, groups? } (holdIncompatible's shape
 * plus the group id). Default rule: the held files are members and dependsOn is the lead.
 * lead-needs-members: the held file is the lead and dependsOn lists the members that are not active
 * stock; a lead held by several groups gets one entry (`groups` lists them, `group` joins them).
 * inScope: the rels this install ships (a profile's file set), or null/undefined for every file. A
 * lead-needs-members member outside it is not required: the art profile ships the pinned catalogue
 * but no GDScript hook, and a member the profile never ships can never land.
 */
export function groupHolds({ groups, kept, staged, active = [], inScope = null }) {
  const out = new Map();
  const keptN = new Set([...kept].map(norm));
  const activeN = new Set([...active].map(norm));
  const stagedN = new Set(staged.map((s) => norm(s.relN)));
  const scopeN = inScope ? new Set([...inScope].map(norm)) : null;
  for (const g of Array.isArray(groups) ? groups : []) {
    if (!g?.lead || !Array.isArray(g.members)) continue;
    const lead = norm(g.lead);
    if (g.rule === LEAD_NEEDS_MEMBERS) {
      if (!stagedN.has(lead) || keptN.has(lead)) continue;
      const lands = (m) => (stagedN.has(m) && !keptN.has(m)) || activeN.has(m);
      const unmet = g.members.map(norm).filter((m) => (!scopeN || scopeN.has(m)) && !lands(m));
      if (!unmet.length) continue;
      // A lead in two groups (the doctrine leads `doctrine` and `gdscript-doctrine`) gets ONE
      // entry: the union of every group's unmet members and reasons, group ids joined.
      const prev = out.get(lead);
      const groups = [...(prev?.groups ?? []), g.id ?? lead];
      out.set(lead, {
        dependsOn: [...new Set([...(prev?.dependsOn ?? []), ...unmet])],
        missing: [...(prev?.missing ?? []), g.why ?? `group ${g.id}`],
        group: groups.join("+"),
        groups,
        rule: LEAD_NEEDS_MEMBERS,
      });
      continue;
    }
    if (!keptN.has(lead)) continue;
    const isMember = memberMatcher(g.members);
    for (const s of staged)
      if (isMember(norm(s.relN))) {
        // Two stated-rule groups can share members (each studio entry file leads one): with both
        // leads kept, a member waits on both.
        const prev = g.rule === FOLLOW_LEAD ? out.get(norm(s.relN)) : undefined;
        out.set(norm(s.relN), {
          dependsOn: [...(prev?.dependsOn ?? []), lead],
          missing: [g.why ?? `group ${g.id}`],
          group: [...(prev ? [prev.group] : []), g.id ?? lead].join("+"),
          ...(g.rule === FOLLOW_LEAD ? { rule: FOLLOW_LEAD } : {}),
        });
      }
  }
  return out;
}

/**
 * resolve-sidecars guard: a lead held by a lead-needs-members group never auto-lands from its
 * sidecar unless every member it waits on lands in the same pass. entries: the resolver's plan
 * rows ({ file, verdict, auto }); heldWithDependency: the update report's list. Mutates entries.
 */
export function holdGroupLeads(entries, heldWithDependency = []) {
  const lands = (e) => !!e?.auto && (e.verdict === "ADOPT" || e.verdict === "MERGED");
  const byFile = new Map(entries.map((e) => [norm(e.file), e]));
  for (const h of heldWithDependency ?? []) {
    if (h?.rule !== LEAD_NEEDS_MEMBERS) continue;
    const e = byFile.get(norm(h.file));
    const waiting = (h.dependsOn ?? []).filter((m) => !lands(byFile.get(norm(m))));
    if (!lands(e) || !waiting.length) continue;
    Object.assign(e, {
      verdict: "MERGE",
      confidence: "exact",
      evidence: `held with its group ${h.group}: adopt ${waiting.map((m) => `${m}.harness-new`).join(", ")} first, then rerun the update`,
      auto: false,
    });
  }
}

/** One line per held group: what stays, why, and the fix. */
export function groupLines(held, prefix = "[update]") {
  const byGroup = new Map();
  const leadLines = [];
  for (const [file, h] of held) {
    if (!h.group) continue;
    if (h.rule === LEAD_NEEDS_MEMBERS) {
      leadLines.push(
        `${prefix} HELD GROUP ${h.group}: ${file} stays at your version because ${h.dependsOn.join(", ")} ` +
          `${h.dependsOn.length > 1 ? "are" : "is"} not the harness's stock version (${h.missing.join("; ")}). ` +
          `Fix: adopt ${h.dependsOn.map((m) => `${m}.harness-new`).join(", ")} (move your own content ` +
          `elsewhere), then rerun the update — ${file} lands with it.`,
      );
      continue;
    }
    if (!byGroup.has(h.group))
      byGroup.set(h.group, { leads: h.dependsOn, why: h.missing[0], files: [] });
    byGroup.get(h.group).files.push(file);
  }
  return [
    ...[...byGroup].map(
      ([id, g]) =>
        `${prefix} HELD GROUP ${id}: ${g.files.length} file(s) stay at your version because ${g.leads.join(", ")} ${g.leads.length > 1 ? "do" : "does"} (${g.why}). ` +
        `Fix: adopt ${g.leads.map((l) => `${l}.harness-new`).join(", ")} (port your edits), then rerun the update — the group lands with it.`,
    ),
    ...leadLines,
  ];
}
