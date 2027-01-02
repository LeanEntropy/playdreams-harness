// PROJECT MEMORY: one small file per role, `.playdreams/var/<role>/memory.jsonl`, committed with the
// game and apart from the role's log (logs are history; nothing here ever writes one). One JSON line
// per entry, changed one entry at a time by script under the file's exclusive lock:
//
//   { id, rev, kind, rule, reason, where, proof, date, status, replaces?, origin?, history? }
//
//   kind    ruling (the owner said so) | decision | failed (what failed here, and what to do instead)
//   where   { for: [phrases], not: [phrases], feature?, engine?, platforms? }; all empty = general
//   proof   { type, ref }: what outside the agent backs it (lib/agent-memory-proof.mjs decides)
//   status  active | waiting (its named proof has not arrived; never delivered) | off | replaced
//   origin  what produced it (`gate:B_gdd#2`), so an update or a second capture adds nothing;
//           `also` has later origins of the same rule
//   objections an agent's `wrong:` against an owner's ruling: the ruling stays on, the owner is told
//
// A line `{ id, status: "off", suppress: true }` switches off something kept elsewhere: a section of
// an old log (LOG-…) or a shared record (fk-…). LOCAL ONLY: no telemetry stream or collector
// reads this file (agent-memory-local.test.mjs).
import { createHash, randomBytes } from "node:crypto";
import nodeFs from "node:fs";
import { dirname, join } from "node:path";
import { inHarnessDevRepo } from "./dev-repo.mjs";
import { readConfig } from "./game-dir-config.mjs";
import { withLock } from "./memory-lock.mjs";
import { loadRoles } from "./roles.mjs";

/** role -> its var dir: every role that keeps a log also keeps a memory. */
// Built here, not in roles-derive.mjs: an update leaves a new file out when a script the project
// edited lacks a name it imports, and memory must arrive in every project.
export const MEMORY_ROLES = Object.fromEntries(
  Object.entries(loadRoles().roles).flatMap(([id, r]) => (r.log ? [[id, r.varDir]] : [])),
);
export const KINDS = ["ruling", "decision", "failed"];
export const RULE_MAX = 300;
export const REASON_MAX = 5000;
export const WAITING_MAX = 20;
/** Every id a `wrong:` can name. The second part of each is its role. */
export const MEMORY_ID_RE = /^(M|LOG|fk)-([a-z][a-z0-9]*)-[A-Za-z0-9][A-Za-z0-9-]{0,80}$/;

export const memoryRel = (role) => `${MEMORY_ROLES[role]}/memory.jsonl`;
export const roleOfId = (id) => {
  const role = MEMORY_ID_RE.exec(String(id))?.[2];
  return Object.hasOwn(MEMORY_ROLES, role ?? "") ? role : null;
};
const one = (s) =>
  String(s ?? "")
    .replace(/\s+/g, " ")
    .trim();
const originsOf = (e) => [e.origin, ...(e.also ?? [])];
const same = (a, b) => one(a).toLowerCase() === one(b).toLowerCase();
const today = (now) => (now ?? (() => new Date().toISOString()))().slice(0, 10);

/** Test, benchmark and practice projects (and the harness dev repo) store nothing. */
export function isPractice(root, { env = process.env } = {}) {
  if (/^(1|true|yes|on)$/i.test(String(env.PLAYDREAMS_PRACTICE ?? ""))) return true;
  return readConfig(root)?.practiceProject === true || inHarnessDevRepo(root);
}

// Every line, in order: { entry } or { raw } (a torn or merge-conflict line, kept as it is).
function parseLines(text) {
  return String(text ?? "")
    .replace(/^\uFEFF/, "")
    .split(/\r?\n/)
    .filter((l) => l.trim())
    .map((raw) => {
      try {
        const entry = JSON.parse(raw);
        return entry && typeof entry.id === "string" ? { entry } : { raw };
      } catch {
        return { raw };
      }
    });
}
const textOf = (lines) => lines.map((l) => `${l.raw ?? JSON.stringify(l.entry)}\n`).join("");
const entriesOf = (lines) => lines.flatMap((l) => (l.entry ? [l.entry] : []));

// An entry as readers need it. A line without a rule (edited by hand, a bad merge) is no entry.
function usable(e) {
  if (e.suppress) return [e];
  if (!one(e.rule)) return [];
  const { rule, reason, where, proof } = e;
  const text = { rule: String(rule), reason: String(reason ?? ""), where: cleanWhere(where ?? {}) };
  return [{ ...e, ...text, rev: e.rev ?? 1, proof: proof ?? { type: "unknown", ref: "-" } }];
}

/** Every usable entry of one role (any status), oldest first. No file: []. */
export function readMemory(root, role, fsLike = nodeFs) {
  if (!Object.hasOwn(MEMORY_ROLES, role)) return [];
  try {
    const text = fsLike.readFileSync(join(root, memoryRel(role)), "utf8");
    return entriesOf(parseLines(text)).flatMap(usable);
  } catch {
    return [];
  }
}

/** Run `fn(lines)` on the parsed file under its lock; write it when `fn` changed something. */
export function mutate(root, role, fn, fsLike = nodeFs) {
  if (!Object.hasOwn(MEMORY_ROLES, role))
    throw new Error(`--role must be one of: ${Object.keys(MEMORY_ROLES).join(", ")}`);
  const p = join(root, memoryRel(role));
  return withLock(
    p,
    () => {
      const lines = parseLines(fsLike.existsSync(p) ? fsLike.readFileSync(p, "utf8") : "");
      const before = textOf(lines);
      const r = fn(lines);
      const after = textOf(lines);
      if (after === before) return r;
      fsLike.mkdirSync(dirname(p), { recursive: true });
      const tmp = `${p}.${process.pid}.tmp`;
      fsLike.writeFileSync(tmp, after);
      fsLike.renameSync(tmp, p);
      return r;
    },
    { fsLike, exclusive: true },
  ).value;
}

const list = (v) => {
  const all = (Array.isArray(v) ? v : String(v ?? "").split(",")).map(one).filter(Boolean);
  return [...new Set(all)].slice(0, 12);
};

/** The stored `where`: only the parts that say something. */
export function cleanWhere(w = {}) {
  const out = {};
  if (list(w.for).length) out.for = list(w.for);
  if (list(w.not).length) out.not = list(w.not);
  for (const k of ["feature", "engine"]) if (one(w[k])) out[k] = one(w[k]);
  if (list(w.platforms).length) out.platforms = list(w.platforms).map((p) => p.toLowerCase());
  return out;
}

/** A text of any length as { rule, reason }: a long one gives its first sentence and keeps it all. */
export function splitRule(text) {
  const t = one(text);
  if (t.length <= RULE_MAX) return { rule: t, reason: "" };
  const first = t.split(/(?<=[.!?])\s+/)[0];
  const rule = first.length <= RULE_MAX ? first : `${t.slice(0, RULE_MAX - 3)}...`;
  return { rule, reason: String(text).trim().slice(0, REASON_MAX) };
}

const OWNER_ONLY =
  "a ruling is the owner's word: only their own words (--quote) make or change one";
const ownersRuling = (e, proof) => e.kind === "ruling" && proof?.type !== "owner";

function checked({ role, kind, rule, reason = "", where, proof }) {
  if (!KINDS.includes(kind)) throw new Error(`kind must be one of: ${KINDS.join(", ")}`);
  const text = one(rule);
  if (!text || text.length > RULE_MAX)
    throw new Error(`a rule is one sentence of 1 to ${RULE_MAX} characters`);
  if (String(reason).length > REASON_MAX)
    throw new Error(`a reason has at most ${REASON_MAX} characters`);
  if (!proof?.type || !proof?.ref) throw new Error(`a ${role} memory entry needs proof`);
  if (ownersRuling({ kind }, proof)) throw new Error(OWNER_ONLY);
  return { kind, rule: text, reason: String(reason).trim(), where: cleanWhere(where), proof };
}

// Another revision of an entry, on again; the one it had goes to its history.
function renew(e, fields, date) {
  const { rev = 1, rule, status, offReason } = e;
  e.history = [...(e.history ?? []), { rev, rule, status, ...(offReason && { offReason }) }];
  delete e.offReason;
  delete e.objections;
  Object.assign(e, fields, { rev: rev + 1, status: "active", date });
}

function newId(role, all) {
  for (;;) {
    const id = `M-${role}-${randomBytes(3).toString("hex")}`;
    if (!all.some((e) => e.id === id)) return id;
  }
}

/**
 * Add one entry whose proof the caller has checked: `{ id, noop?, off? }` or `{ skipped: "practice" }`.
 * The same origin or rule adds nothing. A rule that was switched off (`off`, the reason) comes back
 * when the owner says it again, or with `revise`.
 */
export function addEntry(root, e, { fsLike = nodeFs, now } = {}) {
  const fields = checked(e);
  if (isPractice(root)) return { skipped: "practice" };
  const waiting = e.status === "waiting";
  return mutate(
    root,
    e.role,
    (lines) => {
      const all = entriesOf(lines);
      const seen = e.origin && all.find((x) => originsOf(x).includes(e.origin));
      if (seen) return { id: seen.id, noop: true };
      const old = e.replaces ? all.find((x) => x.id === e.replaces) : null;
      if (e.replaces && !old) throw new Error(`no entry ${e.replaces} to replace`);
      if (old && ownersRuling(old, fields.proof)) throw new Error(OWNER_ONLY);
      const known = all.find((x) => x.rule && x.status !== "replaced" && same(x.rule, fields.rule));
      if (known) {
        const { id, status, offReason: off } = known;
        if (e.origin) known.also = [...(known.also ?? []), e.origin];
        if (status === "waiting" && !waiting)
          Object.assign(known, fields, { status: "active", date: today(now) });
        else if (status === "off" && fields.proof.type === "owner")
          renew(known, fields, today(now));
        else return { id, noop: true, ...(status === "off" && { off }) };
        if (old && old !== known) Object.assign(old, { status: "replaced", replacedBy: id });
        return { id };
      }
      const id = newId(e.role, all);
      if (old) Object.assign(old, { status: "replaced", replacedBy: id });
      const entry = { id, rev: 1, ...fields };
      Object.assign(entry, { date: e.date ?? today(now), status: waiting ? "waiting" : "active" });
      if (old) entry.replaces = old.id;
      if (e.origin) entry.origin = e.origin;
      lines.push({ entry });
      const open = lines.filter((l) => l.entry?.status === "waiting");
      for (const l of open.slice(0, -WAITING_MAX)) lines.splice(lines.indexOf(l), 1);
      return { id };
    },
    fsLike,
  );
}

/** A new revision of an entry (rule, reason, scope or proof changed). It is active again. */
export function reviseEntry(root, id, change, { fsLike = nodeFs, now } = {}) {
  return mutate(
    root,
    roleOfId(id),
    (lines) => {
      const e = entriesOf(lines).find((x) => x.id === id && !x.suppress);
      if (!e) throw new Error(`no memory entry ${id}`);
      const given = Object.fromEntries(Object.entries(change).filter(([, v]) => v !== undefined));
      if (ownersRuling(e, change.proof)) throw new Error(OWNER_ONLY);
      renew(e, checked({ role: roleOfId(id), ...e, ...given }), today(now));
      return { id, rev: e.rev };
    },
    fsLike,
  );
}

/**
 * `wrong: <id> <reason>`: switch the entry's current revision off. `id` may carry `@<rev>`. Another
 * revision, or a reason an earlier one already had (a message read twice), changes nothing; the owner
 * may repeat a reason. A LOG-/fk- id gets a line of its own. An owner's ruling goes off only with the
 * owner's words as `proof`; else it stays on, `{ id, objection: true }` (lib/memory-objections.mjs).
 */
export function switchOff(root, idRev, reason, { proof, fsLike = nodeFs, now } = {}) {
  const [id, rev] = String(idRev).split("@");
  const role = roleOfId(id);
  const offReason = one(reason).slice(0, RULE_MAX);
  if (!role) throw new Error(`${idRev} is not a memory id`);
  if (!offReason) throw new Error("wrong needs a reason: wrong: <id> <reason>");
  const off = { status: "off", offReason, date: today(now) };
  return mutate(
    root,
    role,
    (lines) => {
      const e = entriesOf(lines).find((x) => x.id === id);
      if (!e && id.startsWith("M-")) return { id, noop: true, unknown: true };
      if (!e) {
        lines.push({ entry: { id, rev: 1, suppress: true, ...off } });
        return { id };
      }
      const used =
        proof?.type !== "owner" && (e.history ?? []).some((h) => h.offReason === offReason);
      const live = e.status === "active" || e.status === "waiting";
      if ((rev && Number(rev) !== e.rev) || used || !live) return { id, noop: true };
      if (ownersRuling(e, proof)) {
        const told = e.objections ?? [];
        if (!told.some((o) => o.reason === offReason))
          e.objections = [...told, { reason: offReason, date: off.date }];
        return { id, objection: true };
      }
      delete e.objections;
      Object.assign(e, off);
      return { id };
    },
    fsLike,
  );
}

/** Activate every waiting entry whose proof has arrived. `prove(entry)` -> a proof or null. */
export function settleWaiting(root, prove, { fsLike = nodeFs } = {}) {
  const settled = [];
  const due = (e) => e.status === "waiting" && prove(e);
  for (const role of Object.keys(MEMORY_ROLES)) {
    if (!readMemory(root, role, fsLike).some(due)) continue;
    const settle = (lines) => {
      for (const e of entriesOf(lines)) {
        const proof = due(e);
        if (!proof) continue;
        Object.assign(e, { status: "active", proof });
        settled.push(e.id);
      }
    };
    mutate(root, role, settle, fsLike);
  }
  return settled;
}

/** The id of a log section. It changes with the text, so an edited section is a new one. */
export const sectionId = (role, text) =>
  `LOG-${role}-${createHash("sha1").update(one(text)).digest("hex").slice(0, 8)}`;
