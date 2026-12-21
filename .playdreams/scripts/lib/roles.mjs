// THE ROLE REGISTRY LOADER (agent base/role-layer plan D1, D2, U5). Every role list in code derives
// from `.playdreams/personas/roles.json` through this module. One small JSON read per process
// (memoized per fsLike + path), resolved from this file's own location, never the cwd. A missing,
// unparseable or schema-invalid file never throws: the shipped roles (roles-fallback.mjs) are used
// with `degraded: true`, and the session banner says so once. No spawn, no network.
import nodeFs from "node:fs";
import { fileURLToPath } from "node:url";
import { FALLBACK_ROLES } from "./roles-fallback.mjs";
import { validateRoles } from "./roles-schema.mjs";

export { ROLE_ID_RE, validateRoles } from "./roles-schema.mjs";

export const ROLES_FILE = fileURLToPath(new URL("../../personas/roles.json", import.meta.url));

const memo = new WeakMap(); // fsLike -> Map(path -> registry)
let override = null;

const build = (doc, degraded, reason) => ({
  version: doc.version,
  tracks: doc.tracks,
  roles: doc.roles,
  pathRules: doc.pathRules,
  degraded,
  ...(reason ? { reason } : {}),
});

// Retired keys an installed roles.json may still carry (the Companion page prefixes, which moved to
// Companion's own lib/companion-partitions.mjs): dropped before validation, so an older file loads
// clean and nothing downstream ever sees them.
const LEGACY_ROLE_KEYS = ["lessonPagePrefix", "companionPrefix"];

function dropLegacy(doc) {
  if (!doc?.roles || typeof doc.roles !== "object") return doc;
  for (const r of Object.values(doc.roles))
    if (r && typeof r === "object") for (const k of LEGACY_ROLE_KEYS) delete r[k];
  return doc;
}

function read(fsLike, path) {
  let text;
  try {
    text = fsLike.readFileSync(path, "utf8");
  } catch (e) {
    return build(FALLBACK_ROLES, true, `roles.json unreadable (${e?.code ?? "error"})`);
  }
  let doc;
  try {
    doc = JSON.parse(text);
  } catch {
    return build(FALLBACK_ROLES, true, "roles.json is not valid JSON");
  }
  const errs = validateRoles(dropLegacy(doc));
  if (errs.length) return build(FALLBACK_ROLES, true, `roles.json invalid: ${errs[0]}`);
  return build(doc, false);
}

/** The registry `{ version, tracks, roles, pathRules, degraded, reason? }`. Never throws. */
export function loadRoles({ fsLike = nodeFs, path = ROLES_FILE } = {}) {
  if (override && fsLike === nodeFs && path === ROLES_FILE) return override;
  let byPath = memo.get(fsLike);
  if (!byPath) {
    byPath = new Map();
    memo.set(fsLike, byPath);
  }
  if (!byPath.has(path)) byPath.set(path, read(fsLike, path));
  return byPath.get(path);
}

/**
 * TEST SEAM: make the default load return `doc` (validated; null restores the file). Modules derive
 * their lists at import time, so a test sets this BEFORE importing the module under test.
 */
export function setRolesOverride(doc) {
  if (doc == null) {
    override = null;
    return;
  }
  const errs = validateRoles(doc);
  if (errs.length) throw new Error(`setRolesOverride: ${errs.join("; ")}`);
  override = build(doc, false);
}

export const rolesDegraded = (reg = loadRoles()) => reg.degraded === true;
export const roleById = (id, reg = loadRoles()) =>
  typeof id === "string" && Object.hasOwn(reg.roles, id) ? reg.roles[id] : null;
const idsWhere = (pred, reg) =>
  Object.entries(reg.roles)
    .filter(([, r]) => pred(r))
    .map(([id]) => id);

/** Persona role ids, registry order. */
export const personaIds = (reg = loadRoles()) => idsWhere((r) => r.kind === "persona", reg);
/** Claimable track ids, in the registry's `tracks` order. */
export const trackIds = (reg = loadRoles()) => [...reg.tracks];
/** Persona ids in track order (the domain order). */
export const trackPersonaIds = (reg = loadRoles()) =>
  reg.tracks.filter((t) => reg.roles[t]?.kind === "persona");
/** The track a role writes as (its own id, a named track, or null). */
export function trackOf(id, reg = loadRoles()) {
  const r = roleById(id, reg);
  if (!r || !Object.hasOwn(r, "track")) return null;
  return r.track === true ? id : r.track;
}
export const knowledgeRoles = (reg = loadRoles()) => idsWhere((r) => r.knowledge === true, reg);
export const researchRoles = (reg = loadRoles()) => idsWhere((r) => r.research === true, reg);
export const pathRules = (reg = loadRoles()) => reg.pathRules.map((r) => ({ ...r }));
/** `{ <persona>: [codes] }`, registry order. */
export const reasonCodes = (reg = loadRoles()) =>
  Object.fromEntries(personaIds(reg).map((id) => [id, [...reg.roles[id].reasonCodes]]));
/** A role's var dir; an unregistered id gets the conventional `.playdreams/var/<id>`. */
export const roleVarDir = (id, reg = loadRoles()) =>
  roleById(id, reg)?.varDir ?? `.playdreams/var/${id}`;

const SPLIT_RE = /[-_@.]/;

/**
 * THE identity parser (D2): which registered role a runtime name is, or null. A namespace prefix
 * (`playdreams:jen`) is dropped; the name must lead with a registered id, alone or followed by a
 * separator (`jen-ui`, `dani@team`); a name naming two roles (`deploy-jen`) is nobody. `ids`
 * narrows the candidates (default: every registered role).
 */
export function matchRoleId(name, { ids, reg } = {}) {
  const list = ids ?? Object.keys((reg ?? loadRoles()).roles);
  const a = String(name ?? "")
    .trim()
    .toLowerCase()
    .replace(/^[\w-]+:(?=[^:]+$)/, "");
  if (!a) return null;
  if (list.includes(a)) return a;
  const parts = a.split(SPLIT_RE);
  return list.includes(parts[0]) && parts.filter((p) => list.includes(p)).length === 1
    ? parts[0]
    : null;
}
