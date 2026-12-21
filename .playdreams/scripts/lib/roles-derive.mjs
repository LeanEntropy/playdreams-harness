// ROLE DERIVATIONS (agent base/role-layer plan section 8): each role list or map a module exports,
// computed from the registry. The modules keep their export names and values (D10) and call these;
// the role contract test pins every such export to its derivation. Pure: the registry is passed in
// (default: the shared memoized load), nothing here reads a file.
import { HARNESS_INSIGHTS } from "../paths.mjs";
import {
  knowledgeRoles,
  loadRoles,
  personaIds,
  reasonCodes,
  roleById,
  trackIds,
  trackOf,
  trackPersonaIds,
} from "./roles.mjs";

const persona = (reg) => (id) => roleById(id, reg)?.kind === "persona";
const entries = (reg) => Object.entries(reg.roles);
const reEscape = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** `{ <id>: displayName }` for the given ids (registry display names). */
export const displayNames = (ids, reg = loadRoles()) =>
  Object.fromEntries(ids.map((id) => [id, roleById(id, reg)?.displayName ?? id]));

/** Knowledge roles that are personas (the field-knowledge nomination route). */
export const knowledgePersonaIds = (reg = loadRoles()) => knowledgeRoles(reg).filter(persona(reg));

/** lesson-routes.mjs LESSON_ROUTES: a log is an md-log route; a `lesson` entry is its own route. */
export function lessonRoutes(reg = loadRoles()) {
  const out = {};
  for (const [id, r] of entries(reg)) {
    if (r.log)
      out[id] = {
        destination: r.log.path,
        owner: id,
        kind: "md-log",
        title: r.log.title,
        ...(r.log.numbered ? { numbered: true } : {}),
        test: r.log.test ?? null,
      };
    else if (r.lesson)
      out[id] = {
        // The insight queue's path is paths.mjs's constant, never registry data: its importers are a
        // reviewed allowlist (harness-insights.test.mjs), which a literal path would slip past.
        destination: r.lesson.kind === "insights-queue" ? HARNESS_INSIGHTS : r.lesson.destination,
        owner: r.lesson.owner ?? id,
        kind: r.lesson.kind,
        ...(r.lesson.section ? { section: r.lesson.section } : {}),
        test: r.lesson.test ?? null,
      };
  }
  return out;
}

/** lesson-routes.mjs OWNER_CLASSES: what classifyPath may return for each route owner. */
export function ownerClasses(reg = loadRoles()) {
  const out = {};
  for (const { owner } of Object.values(lessonRoutes(reg))) {
    if (Object.hasOwn(out, owner)) continue;
    const t = trackOf(owner, reg);
    out[owner] = roleById(owner, reg)?.ownerClasses ?? (t ? [t] : ["shared"]);
  }
  return out;
}

/** lesson-routes.mjs GAP_AUTHOR_DIRS_BY_ROLE: a persona's own dir by default, else the entry's. */
export function gapAuthorDirsByRole(reg = loadRoles()) {
  const out = {};
  for (const [id, r] of entries(reg)) {
    if (r.gapAuthorDirs) out[id] = [...r.gapAuthorDirs];
    else if (r.kind === "persona")
      out[id] = [
        ".playdreams/skills",
        `.playdreams/personas/${id}`,
        ".playdreams/agent-extensions",
      ];
  }
  return out;
}

/** memory-replay.mjs AGENT_LOGS: every role with a learning log. */
export const agentLogs = (reg = loadRoles()) =>
  Object.fromEntries(entries(reg).flatMap(([id, r]) => (r.log ? [[id, r.log.path]] : [])));

/** lib/owner-constraints.mjs CONSTRAINT_ROLES: each persona's var dir. */
export const constraintRoles = (reg = loadRoles()) =>
  Object.fromEntries(personaIds(reg).map((id) => [id, reg.roles[id].varDir]));

/** Roles with a domain, in track order (the domain order), untracked ones after. */
export function domainRoleIds(reg = loadRoles()) {
  const rank = (id) => {
    const i = reg.tracks.indexOf(trackOf(id, reg));
    return i === -1 ? reg.tracks.length : i;
  };
  return entries(reg)
    .filter(([, r]) => r.domain)
    .map(([id]) => id)
    .sort((a, b) => rank(a) - rank(b));
}

/** lib/telemetry-enums.mjs EVENT_ENUMS["domain-route"] role fields. */
export function domainRouteEnums(reg = loadRoles()) {
  const ids = domainRoleIds(reg);
  return {
    domain: ids.map((id) => reg.roles[id].domain.id),
    owner: ids,
    actor: ["main", "impl", ...trackPersonaIds(reg)],
  };
}

/** domain id -> owning role (`personasOnly`: the text domains lesson attribution uses). */
export const domainOwner = (reg = loadRoles(), { personasOnly = false } = {}) =>
  Object.fromEntries(
    domainRoleIds(reg)
      .filter((id) => !personasOnly || persona(reg)(id))
      .map((id) => [reg.roles[id].domain.id, id]),
  );

/** lib/domain-classifier.mjs DOMAINS: the per-persona signal table. */
export const domainTable = (reg = loadRoles()) =>
  domainRoleIds(reg)
    .filter(persona(reg))
    .map((id) => {
      const r = reg.roles[id];
      return {
        domain: r.domain.id,
        agent: r.displayName,
        command: `/${id}`,
        subagent: id,
        what: r.domain.what,
        strong: [...r.domain.strong],
        weak: [...r.domain.weak],
      };
    });

/** Regex alternation of the given ids, e.g. `jen|civi|dani` (escaped). */
export const idAlternation = (ids) => ids.map(reEscape).join("|");

/** lib/telemetry-knowledge.mjs: the persona/engineering log `#lesson-…` evidence pattern. */
export function lessonEvidencePattern(reg = loadRoles()) {
  const logs = knowledgeRoles(reg)
    .map((id) => reg.roles[id].log?.path)
    .filter(Boolean)
    .map((p) => reEscape(p.replace(/^\.playdreams\/var\//, "").replace(/\.md$/, "")));
  return `^\\.playdreams/var/(?:${logs.join("|")})\\.md#lesson-[a-z0-9-]+$`;
}

/** projection-build.mjs ROLE_MODEL_DEFAULTS: model role -> default model, every persona. */
export const roleModelDefaults = (reg = loadRoles()) =>
  Object.fromEntries(
    personaIds(reg).map((id) => [reg.roles[id].modelRole, reg.roles[id].defaultModel]),
  );

/** telemetry.mjs REASON_CODES. */
export const reasonCodeTable = (reg = loadRoles()) => reasonCodes(reg);

/** ownership.mjs BLOCKED_BY_TRACK: every track may not write any other track's paths. */
export const blockedByTrack = (reg = loadRoles()) =>
  Object.fromEntries(trackIds(reg).map((t) => [t, new Set(trackIds(reg).filter((x) => x !== t))]));

/** ownership.mjs OWNER_OF: the owner text per track, plus `shared`. */
export function ownerTextByTrack(reg = loadRoles()) {
  const out = {};
  for (const [id, r] of entries(reg)) {
    const t = trackOf(id, reg);
    if (t && r.ownerText) out[t] = r.ownerText;
  }
  out.shared = "shared";
  return out;
}

/** install-into.mjs: the persona command seeds, track order. */
export const personaCommandSeeds = (reg = loadRoles()) =>
  trackPersonaIds(reg).map((id) => `.claude/commands/${id}.md`);
