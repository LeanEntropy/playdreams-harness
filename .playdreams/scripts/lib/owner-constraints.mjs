// ACTIVE OWNER CONSTRAINTS — standing rules the owner gave in Civi's, Jen's or Dani's domain, kept
// APART from the persona's history log so the replay budget can never evict one. One file per persona
// (`.playdreams/var/<role>/owner-constraints.json`, committed with the game, inside the persona's own
// var dir); this module is the ONE write API (owner-rule.mjs is its CLI), under the file's exclusive
// lock, published by temp file + rename. A constraint is never edited in place: `supersede` retires it
// and adds its replacement, `remove` retires it with a reason; retired entries stay as history.
//
// Replay (memory-replay.mjs gatherSources): every ACTIVE constraint is rendered FIRST in the persona's
// AGENT MEMORY block, outside the discretionary history budget. The section has its own budget,
// CONSTRAINTS_BUDGET: a change that would leave it over and does not shrink it (an add, a growing
// supersede) is REFUSED with what to do; a remove or a shrinking supersede always goes through. A store already over it
// (hand-edited) still injects EVERY constraint — dropping one silently is the failure this exists to
// prevent — and the replay gate warns on every dispatch. It does not refuse the dispatch: the memory
// gate's contract is that it is never the reason persona work cannot happen, and a persona that sees
// all its constraints plus a longer block is strictly safer than one that is not dispatched.
import nodeFs from "node:fs";
import { dirname, join } from "node:path";
import { withLock } from "./memory-lock.mjs";
import { constraintRoles } from "./roles-derive.mjs";

export const CONSTRAINT_ROLES = constraintRoles();
export const CONSTRAINTS_BUDGET = 1500;
export const RULE_MAX = 600;
export const SECTION_HEADER = "[OWNER CONSTRAINTS · always in force]";
const SOURCES = ["memory", "insight", "correction"];

export const constraintsFile = (root, role) =>
  join(root, CONSTRAINT_ROLES[role], "owner-constraints.json");
const norm = (s) =>
  String(s ?? "")
    .replace(/\s+/g, " ")
    .trim();

function roleOf(role) {
  if (!Object.hasOwn(CONSTRAINT_ROLES, role))
    throw new Error(`--role must be one of: ${Object.keys(CONSTRAINT_ROLES).join(", ")}`);
  return role;
}

/**
 * The store as `{ state: "missing"|"ok"|"corrupt", list, error? }`. MISSING is empty; CORRUPT (an
 * unreadable file, bad JSON, no `constraints` array) is NOT — reading it as empty would replay no
 * constraints and let the next add overwrite every rule in it.
 */
export function readStore(root, role, fsLike = nodeFs) {
  const p = constraintsFile(root, roleOf(role));
  let text;
  try {
    text = fsLike.readFileSync(p, "utf8");
  } catch (e) {
    if (e?.code === "ENOENT") return { state: "missing", list: [] };
    return { state: "corrupt", list: [], error: e?.message ?? String(e) };
  }
  try {
    const j = JSON.parse(text);
    if (!Array.isArray(j?.constraints)) throw new Error("no `constraints` array");
    return { state: "ok", list: j.constraints.filter((c) => c && typeof c === "object") };
  } catch (e) {
    return { state: "corrupt", list: [], error: e?.message ?? String(e) };
  }
}

/** Every constraint (any status), oldest first. An unreadable store lists nothing (see readStore). */
export const listConstraints = (root, role, fsLike = nodeFs) => readStore(root, role, fsLike).list;
export const activeConstraints = (root, role, fsLike = nodeFs) =>
  listConstraints(root, role, fsLike).filter((c) => c.status === "active");

/** The replay section for `list` (active constraints), quoted as data; "" when none. */
export function renderConstraints(list) {
  if (!list.length) return "";
  return [SECTION_HEADER, ...list.map((c) => `> [${c.id}] ${norm(c.rule)}`)].join("\n");
}

/** The replay section for a persona: `{ text, over, chars, corrupt, error? }`. */
export function constraintsSection(root, role, fsLike = nodeFs) {
  if (!Object.hasOwn(CONSTRAINT_ROLES, role))
    return { text: "", over: false, chars: 0, corrupt: false };
  const s = readStore(root, role, fsLike);
  const text = renderConstraints(s.list.filter((c) => c.status === "active"));
  return {
    text,
    over: text.length > CONSTRAINTS_BUDGET,
    chars: text.length,
    corrupt: s.state === "corrupt",
    ...(s.error ? { error: s.error } : {}),
  };
}

export function corruptNote(role, error) {
  return `[memory-replay] OWNER CONSTRAINTS unreadable for ${role} (${constraintsFile(".", role).replace(/^\.[\\/]/, "")}: ${error}) — this dispatch runs WITHOUT them; repair the file (git log/diff it), every owner-rule.mjs change is refused until then.`;
}

export function overBudgetNote(role, chars) {
  return `[memory-replay] OWNER CONSTRAINTS over budget for ${role}: ${chars} > ${CONSTRAINTS_BUDGET} chars — every active constraint is still injected (none dropped), but trim them: node .playdreams/scripts/owner-rule.mjs list --role ${role}, then owner-rule.mjs remove|supersede <id>.`;
}

function mutate(root, role, fn, { fsLike = nodeFs, now }) {
  const p = constraintsFile(root, roleOf(role));
  return withLock(
    p,
    () => {
      const store = readStore(root, role, fsLike);
      if (store.state === "corrupt")
        throw new Error(
          `refused: the owner constraints store for ${role} is unreadable (${store.error}) — repair ${constraintsFile(".", role).replace(/^\.[\\/]/, "")} first; writing now would overwrite every rule in it`,
        );
      const list = store.list;
      const size = () => renderConstraints(list.filter((c) => c.status === "active")).length;
      const before = size();
      const r = fn(list, now());
      if (r.noop) return r;
      const after = size();
      // Over budget is refused only when the change does not SHRINK the set: a remove (or a smaller
      // supersede) on an oversized store is exactly the repair the over-budget warning prescribes.
      if (after > CONSTRAINTS_BUDGET && after >= before)
        throw new Error(
          `refused: the active owner constraints for ${role} would be ${after} chars, over the ${CONSTRAINTS_BUDGET}-char budget that is always replayed — supersede or remove one first (owner-rule.mjs list --role ${role}; owner-rule.mjs supersede|remove <id>)`,
        );
      fsLike.mkdirSync(dirname(p), { recursive: true });
      const tmp = `${p}.${process.pid}.tmp`;
      fsLike.writeFileSync(tmp, `${JSON.stringify({ constraints: list }, null, 2)}\n`);
      fsLike.renameSync(tmp, p);
      return r;
    },
    { fsLike, exclusive: true },
  ).value;
}

function checkRule(rule, source) {
  const text = norm(rule);
  if (!text) throw new Error('--rule "<one paragraph>" is required');
  if (/[\r\n]/.test(String(rule)) || text.length > RULE_MAX)
    throw new Error(`--rule must be one paragraph of at most ${RULE_MAX} characters`);
  if (!SOURCES.includes(source)) throw new Error(`--source must be one of: ${SOURCES.join(", ")}`);
  return text;
}
const nextId = (role, list) =>
  `OC-${role}-${1 + Math.max(0, ...list.map((c) => Number(/-(\d+)$/.exec(c.id ?? "")?.[1]) || 0))}`;
function findActive(list, id) {
  const c = list.find((x) => x.id === id && x.status === "active");
  if (!c) throw new Error(`no active owner constraint "${id}" — owner-rule.mjs list --role <role>`);
  return c;
}

/** Add an active constraint. Same rule already active -> `{ noop: true, id }`. */
export function addConstraint(
  root,
  { role, rule, source = "correction", now = () => new Date().toISOString(), fsLike = nodeFs },
) {
  const text = checkRule(rule, source);
  return mutate(
    root,
    role,
    (list, ts) => {
      const same = list.find((c) => c.status === "active" && norm(c.rule) === text);
      if (same) return { noop: true, id: same.id };
      const id = nextId(role, list);
      list.push({ id, rule: text, source, status: "active", addedAt: ts });
      return { noop: false, id };
    },
    { fsLike, now },
  );
}

/** Retire `id` and add its replacement in one write. */
export function supersedeConstraint(
  root,
  { role, id, rule, source = "correction", now = () => new Date().toISOString(), fsLike = nodeFs },
) {
  const text = checkRule(rule, source);
  return mutate(
    root,
    role,
    (list, ts) => {
      const old = findActive(list, id);
      const nid = nextId(role, list);
      Object.assign(old, { status: "superseded", supersededBy: nid, retiredAt: ts });
      list.push({ id: nid, rule: text, source, status: "active", addedAt: ts, supersedes: id });
      return { noop: false, id: nid };
    },
    { fsLike, now },
  );
}

/** Retire `id` with a reason. */
export function removeConstraint(
  root,
  { role, id, reason = "", now = () => new Date().toISOString(), fsLike = nodeFs },
) {
  return mutate(
    root,
    role,
    (list, ts) => {
      Object.assign(findActive(list, id), {
        status: "removed",
        retiredAt: ts,
        reason: norm(reason),
      });
      return { noop: false, id };
    },
    { fsLike, now },
  );
}
