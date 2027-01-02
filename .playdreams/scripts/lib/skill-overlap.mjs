// skill-overlap — the update-time check that a harness skill this update brings in overlaps one of
// the project's own `local-` skills. It REPORTS and never acts: the local skill is the project's
// work, so nothing under .playdreams/project-skills/ is edited or deleted here. The owner keeps it,
// retires it by deleting its dir, or clears the flag (`skill-author.mjs overlaps --dismiss`).
// Three decidable reasons: the descriptions share enough topic tokens; the new skill would have
// covered the gap the local skill was written for; or the new skill IS this project's gap or
// nomination, shipped back by the harness developer.
import nodeFs from "node:fs";
import { dirname, join } from "node:path";
import { readCandidates } from "../lesson-events.mjs";
import { COVER_MIN_TOKENS, COVER_RATIO, coveredBy, entryTerms } from "../skill-gap-catalogue.mjs";
import { normalizeTokens } from "../skill-gap-keys.mjs";
import { NOMINATIONS } from "./skill-nominate.mjs";
import { LOCAL_PREFIX, PROJECT_SKILLS_DIR, parseSkill } from "./skills.mjs";

export const OVERLAP_STATE = ".playdreams/var/lessons/skill-overlaps.json";

const HARNESS_SKILL_RE = /^\.playdreams\/(?:engines\/[^/]+\/)?skills\/([^/]+)\/SKILL\.md$/;

/** The `copied` entries that are a harness skill's SKILL.md. */
export function changedHarnessSkills(copied = []) {
  return []
    .concat(copied ?? [])
    .filter((p) => HARNESS_SKILL_RE.test(String(p).replaceAll("\\", "/")));
}

/** `ratio = overlap / min(|a|, |b|)`; 0 when either set is empty. */
export function tokenOverlap(a, b) {
  if (!a.size || !b.size) return { overlap: 0, ratio: 0 };
  let overlap = 0;
  for (const t of a) if (b.has(t)) overlap++;
  return { overlap, ratio: overlap / Math.min(a.size, b.size) };
}

/** Why `incoming` overlaps `local`, as a list of reason codes (empty = no overlap). */
export function overlapReasons(local, incoming) {
  const reasons = [];
  const a = new Set(normalizeTokens(`${local.name ?? ""} ${local.description ?? ""}`));
  const b = new Set(normalizeTokens(`${incoming.name ?? ""} ${incoming.description ?? ""}`));
  const { overlap, ratio } = tokenOverlap(a, b);
  if (overlap >= COVER_MIN_TOKENS && ratio >= COVER_RATIO) reasons.push("description-overlap");
  const terms = entryTerms(incoming.name, incoming.description);
  if (local.queryKey && coveredBy(local.queryKey, [{ id: incoming.name, terms }]))
    reasons.push("covers-gap");
  const bare = String(local.name ?? "").replace(new RegExp(`^${LOCAL_PREFIX}`), "");
  if (incoming.name === bare || (local.nominatedAs && incoming.name === local.nominatedAs))
    reasons.push("from-this-project");
  return reasons;
}

function readSkillAt(root, rel, fsLike) {
  try {
    const p = parseSkill(fsLike.readFileSync(join(root, rel), "utf8").replace(/\r\n?/g, "\n"));
    return p ? { name: p.fields.name, description: p.fields.description ?? "" } : null;
  } catch {
    return null;
  }
}

function localSkills(root, fsLike) {
  const dir = join(root, PROJECT_SKILLS_DIR);
  let names = [];
  try {
    names = fsLike.existsSync(dir) ? fsLike.readdirSync(dir).map(String) : [];
  } catch {
    return [];
  }
  return names
    .filter((n) => n.startsWith(LOCAL_PREFIX))
    .sort()
    .map((n) => ({ name: n, rel: `${PROJECT_SKILLS_DIR}/${n}/SKILL.md` }))
    .filter((s) => fsLike.existsSync(join(root, s.rel)));
}

function readNominationRows(root, fsLike) {
  try {
    return fsLike
      .readFileSync(join(root, NOMINATIONS), "utf8")
      .split(/\r?\n/)
      .filter(Boolean)
      .map((l) => {
        try {
          return JSON.parse(l);
        } catch {
          return null;
        }
      })
      .filter(Boolean);
  } catch {
    return [];
  }
}

/**
 * Every `local-` project skill against every changed harness skill. Read-only. The incoming text is
 * read from `sourceRoot` when given (a dry run has not written it to `root`), else from `root`.
 */
export function findOverlaps(root, copied, { fsLike = nodeFs, sourceRoot } = {}) {
  const incoming = changedHarnessSkills(copied)
    .map((rel) => {
      const s = readSkillAt(sourceRoot ?? root, rel, fsLike);
      const name = HARNESS_SKILL_RE.exec(String(rel).replaceAll("\\", "/"))[1];
      return s ? { name: s.name || name, description: s.description } : null;
    })
    .filter(Boolean);
  if (!incoming.length) return [];
  const locals = localSkills(root, fsLike);
  if (!locals.length) return [];
  const gaps = readCandidates(root, { fsLike }).filter(
    (c) => c?.kind === "skill-gap" && c.status === "closed",
  );
  const noms = readNominationRows(root, fsLike);
  const out = [];
  for (const l of locals) {
    const s = readSkillAt(root, l.rel, fsLike) ?? { description: "" };
    const gap = gaps.find((c) => String(c.installed?.path ?? "").replaceAll("\\", "/") === l.rel);
    const nom = noms.filter((r) => r.local === l.name).at(-1);
    const local = {
      name: l.name,
      description: s.description,
      queryKey: gap?.queryKey,
      nominatedAs: nom?.name,
    };
    for (const inc of incoming) {
      const reasons = overlapReasons(local, inc);
      if (reasons.length) out.push({ local: l.name, harnessSkill: inc.name, reasons });
    }
  }
  return out;
}

function readState(root, fsLike) {
  try {
    const s = JSON.parse(fsLike.readFileSync(join(root, OVERLAP_STATE), "utf8"));
    return s && typeof s === "object" && !Array.isArray(s) ? s : {};
  } catch {
    return {};
  }
}

function writeState(root, state, fsLike) {
  const p = join(root, OVERLAP_STATE);
  fsLike.mkdirSync(dirname(p), { recursive: true });
  fsLike.writeFileSync(p, `${JSON.stringify(state, null, 2)}\n`);
}

/**
 * Record the flags; writes only OVERLAP_STATE. A re-flag against the harness skill the owner already
 * dismissed keeps the dismissal; a different harness skill replaces the entry and flags it again.
 */
export function recordOverlaps(
  root,
  overlaps,
  { fsLike = nodeFs, now = () => new Date().toISOString(), version = null } = {},
) {
  if (!overlaps?.length) return;
  const state = readState(root, fsLike);
  for (const o of overlaps) {
    const prev = state[o.local];
    const kept = prev?.harnessSkill === o.harnessSkill ? prev.dismissedAt : undefined;
    state[o.local] = {
      harnessSkill: o.harnessSkill,
      reasons: [...o.reasons],
      version,
      flaggedAt: now(),
      ...(kept ? { dismissedAt: kept } : {}),
    };
  }
  writeState(root, state, fsLike);
}

/** Clear one flag (the owner decided). Throws when nothing is flagged under that name. */
export function dismissOverlap(
  root,
  localName,
  { fsLike = nodeFs, now = () => new Date().toISOString() } = {},
) {
  const state = readState(root, fsLike);
  if (!state[localName]) throw new Error(`no skill overlap is flagged for "${localName}"`);
  state[localName] = { ...state[localName], dismissedAt: now() };
  writeState(root, state, fsLike);
  return state[localName];
}

export function overlapLines(overlaps, prefix = "[update]") {
  return []
    .concat(overlaps ?? [])
    .map(
      (o) =>
        `${prefix} skill overlap: ${o.local} ↔ ${o.harnessSkill} (${o.reasons.join(", ")}) — review it; nothing was changed. Keep, delete ${PROJECT_SKILLS_DIR}/${o.local}/ to retire, or: skill-author.mjs overlaps --dismiss ${o.local}` +
        (o.reasons.includes("from-this-project")
          ? " — the harness now ships a skill made from this project's gap or nomination"
          : ""),
    );
}

/** Flagged and not dismissed, for the SessionStart banner. */
export function pendingOverlaps(root, { fsLike = nodeFs } = {}) {
  return Object.entries(readState(root, fsLike))
    .filter(([, v]) => v && !v.dismissedAt)
    .map(([local, v]) => ({ local, harnessSkill: v.harnessSkill, reasons: v.reasons ?? [] }));
}

export function pendingOverlapLines(root, { fsLike = nodeFs } = {}) {
  return overlapLines(pendingOverlaps(root, { fsLike }), "[skills]");
}
