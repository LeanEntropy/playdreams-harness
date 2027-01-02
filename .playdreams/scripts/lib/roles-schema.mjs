// THE ROLE REGISTRY SCHEMA (agent base/role-layer plan 7.1). Pure: `validateRoles(doc)` returns the
// problems as strings, [] when the document is valid. Required keys per kind, unknown keys refused,
// ids separator-free (D2), no id equal to another id plus a separator suffix, every persona has
// `other` among its reason codes, every pathRules owner and `tracks` entry resolves.

export const ROLE_ID_RE = /^[a-z][a-z0-9]*$/;
export const SEPARATORS = ["-", "_", "@", "."];
export const DESCRIPTION_MAX = 250;
const FRAGMENT_RE = /^[a-z][a-z0-9-]*$/;

const TOP = { required: ["version", "tracks", "roles", "pathRules"], optional: ["note"] };
const KINDS = {
  persona: {
    required: [
      "kind",
      "displayName",
      "title",
      "description",
      "modelRole",
      "defaultModel",
      "domain",
      "track",
      "ownerText",
      "varDir",
      "log",
      "knowledge",
      "research",
      "reasonCodes",
      "deliverables",
      "deps",
      "overrides",
    ],
    optional: [
      "ownerClasses",
      "gapAuthorDirs",
      "insightDomain",
      "base",
      "variants",
      "command",
      "docs",
    ],
  },
  system: {
    required: ["kind", "displayName"],
    optional: [
      "domain",
      "track",
      "ownerText",
      "varDir",
      "log",
      "lesson",
      "knowledge",
      "research",
      "ownerClasses",
      "gapAuthorDirs",
    ],
  },
};
const LOG_KEYS = ["path", "title", "numbered", "test"];
const LESSON_KEYS = ["kind", "destination", "owner", "section", "test"];
const LESSON_KINDS = ["memory-gotcha", "insights-queue"];
const RULE_KINDS = ["prefix", "basename", "regex"];
// The generated-docs inputs (plan Task 4.1, rendered by the dev repo's role-docs.mjs): the /<id> command's
// wording and the doctrine and domain-table cells. Every value is a non-empty string.
const COMMAND_KEYS = ["work", "guard", "load", "light", "heavy", "owns", "rider", "details"];
const DOCS_KEYS = ["summary", "writes", "area", "covers"];

const isObj = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const isStr = (v) => typeof v === "string" && v.length > 0;
const isStrList = (v) => Array.isArray(v) && v.every(isStr);

function keysProblems(where, obj, required, optional) {
  const out = [];
  for (const k of required) if (!Object.hasOwn(obj, k)) out.push(`${where}: missing "${k}"`);
  const known = new Set([...required, ...optional]);
  for (const k of Object.keys(obj)) if (!known.has(k)) out.push(`${where}: unknown key "${k}"`);
  return out;
}

function domainProblems(id, d, isPersona) {
  if (!isObj(d) || !isStr(d.id)) return [`${id}: domain must be an object with an id`];
  const out = keysProblems(`${id}.domain`, d, ["id"], ["what", "strong", "weak"]);
  if (isPersona) {
    if (!isStr(d.what)) out.push(`${id}: domain.what must be a non-empty string`);
    // May be empty: a scaffolded role starts with no lexicon, and the role contract lists it.
    if (!isStrList(d.strong)) out.push(`${id}: domain.strong must be a list of strings`);
    if (!isStrList(d.weak)) out.push(`${id}: domain.weak must be a list of strings`);
  }
  return out;
}

// `base: { required: [<fragment>] }` (plan 7.3): the _base fragments a role body includes.
function baseProblems(where, b) {
  if (!isObj(b) || !isStrList(b.required)) return [`${where}: base needs a required list`];
  const out = keysProblems(`${where}.base`, b, ["required"], []);
  for (const n of b.required)
    if (!FRAGMENT_RE.test(n)) out.push(`${where}: base fragment "${n}" is not a fragment name`);
  if (new Set(b.required).size !== b.required.length)
    out.push(`${where}: base lists a fragment twice`);
  return out;
}

function textProblems(where, obj, required, optional = []) {
  if (!isObj(obj)) return [`${where} must be an object`];
  const out = keysProblems(where, obj, required, optional);
  for (const [k, v] of Object.entries(obj))
    if (!isStr(v)) out.push(`${where}.${k} must be a string`);
  return out;
}

// `variants: { <name>: { description, base?, deps? } }` (plan D9): web-track and art-profile bodies.
function variantProblems(id, vs) {
  if (!isObj(vs)) return [`${id}: variants must be an object`];
  const out = [];
  for (const [name, v] of Object.entries(vs)) {
    const where = `${id}.variants.${name}`;
    if (!ROLE_ID_RE.test(name)) out.push(`${where}: a variant name is [a-z][a-z0-9]*`);
    if (!isObj(v)) {
      out.push(`${where}: must be an object`);
      continue;
    }
    out.push(...keysProblems(where, v, ["description"], ["base", "deps"]));
    if (!isStr(v.description) || v.description.length > DESCRIPTION_MAX)
      out.push(`${where}: description must be a string of at most ${DESCRIPTION_MAX} chars`);
    if (Object.hasOwn(v, "base")) out.push(...baseProblems(where, v.base));
    if (Object.hasOwn(v, "deps") && !isStrList(v.deps)) out.push(`${where}: deps must be paths`);
  }
  return out;
}

function roleProblems(id, r) {
  if (!isObj(r)) return [`${id}: entry must be an object`];
  const spec = KINDS[r.kind];
  if (!spec) return [`${id}: kind must be one of ${Object.keys(KINDS).join(", ")}`];
  const out = keysProblems(id, r, spec.required, spec.optional);
  const persona = r.kind === "persona";
  if (!isStr(r.displayName)) out.push(`${id}: displayName must be a non-empty string`);
  if (persona) {
    for (const k of [
      "title",
      "description",
      "modelRole",
      "defaultModel",
      "ownerText",
      "insightDomain",
    ])
      if (Object.hasOwn(r, k) && !isStr(r[k])) out.push(`${id}: ${k} must be a non-empty string`);
    if (isStr(r.description) && r.description.length > DESCRIPTION_MAX)
      out.push(`${id}: description is ${r.description.length} chars (max ${DESCRIPTION_MAX})`);
    if (r.track !== true) out.push(`${id}: a persona owns its track (track: true)`);
    if (!isStrList(r.reasonCodes) || !r.reasonCodes.includes("other"))
      out.push(`${id}: reasonCodes must list "other"`);
    if (!isObj(r.deliverables) || !Object.values(r.deliverables).every(isStr))
      out.push(`${id}: deliverables must map names to paths`);
    for (const k of ["deps", "overrides"])
      if (Object.hasOwn(r, k) && !isStrList(r[k])) out.push(`${id}: ${k} must be a list of paths`);
    if (Object.hasOwn(r, "base")) out.push(...baseProblems(id, r.base));
    if (Object.hasOwn(r, "variants")) out.push(...variantProblems(id, r.variants));
    if (Object.hasOwn(r, "command"))
      out.push(...textProblems(`${id}.command`, r.command, COMMAND_KEYS));
    if (Object.hasOwn(r, "docs"))
      out.push(...textProblems(`${id}.docs`, r.docs, DOCS_KEYS, ["aside"]));
  }
  if (Object.hasOwn(r, "domain")) out.push(...domainProblems(id, r.domain, persona));
  if (
    Object.hasOwn(r, "track") &&
    r.track !== true &&
    !(isStr(r.track) && ROLE_ID_RE.test(r.track))
  )
    out.push(`${id}: track must be true or a track id`);
  if (Object.hasOwn(r, "log")) {
    if (!isObj(r.log) || !isStr(r.log.path) || !isStr(r.log.title))
      out.push(`${id}: log needs a path and a title`);
    else out.push(...keysProblems(`${id}.log`, r.log, [], LOG_KEYS));
  }
  if (Object.hasOwn(r, "lesson")) {
    if (!isObj(r.lesson) || !LESSON_KINDS.includes(r.lesson.kind) || !isStr(r.lesson.destination))
      out.push(`${id}: lesson needs a kind (${LESSON_KINDS.join(", ")}) and a destination`);
    else out.push(...keysProblems(`${id}.lesson`, r.lesson, [], LESSON_KEYS));
    if (Object.hasOwn(r, "log")) out.push(`${id}: a role has a log or a lesson route, not both`);
  }
  for (const k of ["ownerClasses", "gapAuthorDirs"])
    if (Object.hasOwn(r, k) && !isStrList(r[k])) out.push(`${id}: ${k} must be a list of strings`);
  for (const k of ["knowledge", "research"])
    if (Object.hasOwn(r, k) && typeof r[k] !== "boolean") out.push(`${id}: ${k} must be a boolean`);
  return out;
}

function idProblems(ids) {
  const out = [];
  for (const id of ids) {
    if (!ROLE_ID_RE.test(id))
      out.push(
        `role id "${id}" must match [a-z][a-z0-9]* (no separators: a team member is <id>-<x>)`,
      );
    for (const other of ids)
      if (other !== id && SEPARATORS.some((s) => id.startsWith(`${other}${s}`)))
        out.push(`role id "${id}" is "${other}" plus a separator suffix`);
  }
  return out;
}

function trackProblems(doc) {
  const out = [];
  if (!isStrList(doc.tracks)) return ["tracks must be a list of track ids"];
  const owned = Object.entries(doc.roles)
    .filter(([, r]) => isObj(r) && Object.hasOwn(r, "track"))
    .map(([id, r]) => (r.track === true ? id : r.track));
  for (const t of owned) if (!doc.tracks.includes(t)) out.push(`tracks: missing "${t}"`);
  for (const t of doc.tracks) if (!owned.includes(t)) out.push(`tracks: "${t}" is no role's track`);
  if (new Set(doc.tracks).size !== doc.tracks.length) out.push("tracks: duplicate entry");
  return out;
}

function ruleProblems(doc) {
  if (!Array.isArray(doc.pathRules)) return ["pathRules must be a list"];
  const out = [];
  for (const [i, rule] of doc.pathRules.entries()) {
    const where = `pathRules[${i}]`;
    if (!isObj(rule)) {
      out.push(`${where}: must be an object`);
      continue;
    }
    const kinds = RULE_KINDS.filter((k) => Object.hasOwn(rule, k));
    if (kinds.length !== 1 || !isStr(rule[kinds[0]]))
      out.push(`${where}: exactly one of ${RULE_KINDS.join(", ")} (a non-empty string)`);
    out.push(...keysProblems(where, rule, ["owner"], RULE_KINDS));
    if (!Array.isArray(doc.tracks) || !doc.tracks.includes(rule.owner))
      out.push(`${where}: owner "${rule.owner}" is not a registered track`);
    if (kinds[0] === "regex")
      try {
        new RegExp(rule.regex);
      } catch {
        out.push(`${where}: regex does not compile`);
      }
  }
  return out;
}

/** Every problem with a registry document, [] when it is valid. Never throws. */
export function validateRoles(doc) {
  if (!isObj(doc)) return ["the registry must be a JSON object"];
  const out = [];
  for (const k of TOP.required) if (!Object.hasOwn(doc, k)) out.push(`missing top-level "${k}"`);
  const known = new Set([...TOP.required, ...TOP.optional]);
  for (const k of Object.keys(doc)) if (!known.has(k)) out.push(`unknown top-level key "${k}"`);
  if (doc.version !== 1) out.push("version must be 1");
  if (!isObj(doc.roles)) return [...out, "roles must be an object"];
  const ids = Object.keys(doc.roles);
  out.push(...idProblems(ids));
  for (const id of ids) out.push(...roleProblems(id, doc.roles[id]));
  out.push(...trackProblems(doc), ...ruleProblems(doc));
  return out;
}
