// REVISION CAPTURE (agent base/role-layer plan Task 6.1, D12, section 10.2). Feedback is attributed
// to the persona revision that PRODUCED the work, never to the projected agent at decision time:
//   - the revision is the `role= base= deps=` triple in the projected agent's GENERATED marker
//     (.agents/skills/<id>/role.md, written by the composer); a marker without it is a legacy persona;
//   - at the end of a persona dispatch (hooks/log-dispatch.mjs, in process) every registry-declared
//     deliverable of that role whose content hash is new is recorded with the live revision in
//     .playdreams/var/state/persona-deliverables.json (bounded: the oldest drop past the cap);
//   - at a decision (a gate stamp, a rejection) the deliverable's CURRENT hash is looked up: a hit
//     gives the recorded revision (`revSource: "deliverable"`), a miss gives none (`unknown`);
//   - a declared override file (registry `overrides`, e.g. Jen's art-ethos.md) adds `localRev`.
// One read of the map per record and per lookup. No spawn, no network. Never throws.
import { createHash } from "node:crypto";
import nodeFs from "node:fs";
import nodePath from "node:path";
import { HARNESS_ROOT } from "../paths.mjs";
import { agentFile } from "./host.mjs";
import { loadRoles, matchRoleId, personaIds, roleById } from "./roles.mjs";

export const DELIVERABLES_FILE = ".playdreams/var/state/persona-deliverables.json";
export const DELIVERABLES_CAP = 200;
const MARKER_RE = /<!-- GENERATED from [^\n]*?-->/;
const REVS_RE = /\brole=([0-9a-f]{12}) base=([0-9a-f]{12}) deps=([0-9a-f]{12})\b/;

const lf = (s) => String(s).replace(/\r\n/g, "\n");
/** sha256 over LF-normalized text, 12 hex (the D12 hash). */
export const shortHash = (text) =>
  createHash("sha256").update(lf(text), "utf8").digest("hex").slice(0, 12);

function readMaybe(fsLike, abs) {
  try {
    return fsLike.readFileSync(abs, "utf8");
  } catch {
    return null;
  }
}

/** The marker's `{ role, base, deps }`; `"legacy"` for a marker without them; null for none. */
export function markerRevs(text) {
  const m = MARKER_RE.exec(String(text ?? ""));
  if (!m) return null;
  const r = REVS_RE.exec(m[0]);
  return r ? { role: r[1], base: r[2], deps: r[3] } : "legacy";
}

const persona = (id, reg) => {
  const r = roleById(id, reg);
  return r?.kind === "persona" ? r : null;
};

// Hash of the role's declared override files that exist (null when none does).
function localRevOf(entry, root, fsLike) {
  const parts = [];
  for (const p of entry.overrides ?? []) {
    const t = readMaybe(fsLike, nodePath.join(root, p));
    if (t !== null) parts.push(p, lf(t));
  }
  return parts.length ? shortHash(parts.join("\0")) : null;
}

/**
 * The working revision of persona `id`, read now from its projected agent:
 * `{ revSource: "live", revs, localRev? }` | `{ revSource: "legacy" }` | `{ revSource: "unknown" }`.
 */
export function liveAttribution(id, { root = HARNESS_ROOT, fsLike = nodeFs, reg } = {}) {
  try {
    const entry = persona(id, reg ?? loadRoles());
    if (!entry) return { revSource: "unknown" };
    const text = readMaybe(fsLike, nodePath.join(root, agentFile(id)));
    const revs = text === null ? null : (markerRevs(text) ?? "legacy");
    if (revs === null) return { revSource: "unknown" };
    if (revs === "legacy") return { revSource: "legacy" };
    const localRev = localRevOf(entry, root, fsLike);
    return { revSource: "live", revs, ...(localRev ? { localRev } : {}) };
  } catch {
    return { revSource: "unknown" };
  }
}

export const REV_SOURCES = ["live", "deliverable", "legacy", "unknown"];
const HEX12 = /^[0-9a-f]{12}$/;
// A ref is an id or `<deliverable id>@<12 hex>`: no path, no free text.
const REF_RE = /^[a-z0-9][a-z0-9-]{0,79}(?:@[0-9a-f]{12})?$/;
const hex = (v) => (typeof v === "string" && HEX12.test(v) ? v : null);

/**
 * THE attribution validator (every path that emits one goes through it: the projected marker, the
 * deliverable map, telemetry flags). Keeps only well-formed values —
 * revs and localRev 12 hex, revSource in REV_SOURCES, ref a slug or `<id>@<hash>` — and drops the
 * rest, never invents one. A revs triple with any malformed member is dropped whole.
 */
export function cleanAttribution(a) {
  if (!a || typeof a !== "object") return { revSource: "unknown" };
  const r = a.revs && typeof a.revs === "object" ? a.revs : null;
  const revs =
    r && hex(r.role) && hex(r.base) && hex(r.deps)
      ? { role: r.role, base: r.base, deps: r.deps }
      : null;
  const ref = typeof a.ref === "string" && REF_RE.test(a.ref) ? a.ref : null;
  const localRev = hex(a.localRev);
  return {
    revSource: REV_SOURCES.includes(a.revSource) ? a.revSource : "unknown",
    ...(revs ? { revs } : {}),
    ...(ref ? { ref } : {}),
    ...(localRev ? { localRev } : {}),
  };
}

/** The optional event fields of an attribution, validated (all absent but `revSource` when unknown). */
export function attributionFields(a) {
  const c = cleanAttribution(a);
  return {
    revSource: c.revSource,
    ...(c.ref ? { ref: c.ref } : {}),
    ...(c.revs ? { roleRev: c.revs.role, baseRev: c.revs.base, depsRev: c.revs.deps } : {}),
    ...(c.localRev ? { localRev: c.localRev } : {}),
  };
}

/**
 * The attribution fields named by `telemetry.mjs agent` flags (`--rev-source --ref --role-rev
 * --base-rev --deps-rev --local-rev`), through the same validator; malformed values are dropped.
 */
export function attributionFromFlags(f = {}) {
  const revs = { role: f["role-rev"], base: f["base-rev"], deps: f["deps-rev"] };
  const c = cleanAttribution({
    revSource: f["rev-source"],
    ref: f.ref,
    revs,
    localRev: f["local-rev"],
  });
  const out = attributionFields(c);
  if (!REV_SOURCES.includes(f["rev-source"])) delete out.revSource; // absent flag: field stays absent
  return out;
}

function readMap(root, fsLike) {
  const t = readMaybe(fsLike, nodePath.join(root, DELIVERABLES_FILE));
  if (t === null) return [];
  try {
    const doc = JSON.parse(t);
    return Array.isArray(doc?.entries) ? doc.entries.filter((e) => e && typeof e === "object") : [];
  } catch {
    return []; // a corrupt map starts over; it is a cache of attributions, not a source of truth
  }
}

const refOf = (deliverable, hash) => `${deliverable}@${hash}`;

/**
 * Record every declared deliverable of persona `id` whose content hash is new, with the live
 * revision. Returns the entries added. Never throws.
 */
export function recordDeliverables(
  id,
  { root = HARNESS_ROOT, fsLike = nodeFs, reg, now = () => new Date().toISOString() } = {},
) {
  try {
    const entry = persona(id, reg ?? loadRoles());
    const declared = Object.entries(entry?.deliverables ?? {});
    const current = [];
    for (const [deliverable, rel] of declared) {
      const t = readMaybe(fsLike, nodePath.join(root, rel));
      if (t !== null) current.push({ deliverable, hash: shortHash(t) });
    }
    if (!current.length) return [];
    const entries = readMap(root, fsLike);
    const known = new Set(entries.map((e) => `${e.role}|${e.deliverable}|${e.hash}`));
    const fresh = current.filter((c) => !known.has(`${id}|${c.deliverable}|${c.hash}`));
    if (!fresh.length) return [];
    const live = liveAttribution(id, { root, fsLike, reg });
    const ts = now();
    const added = fresh.map((c) => ({
      ref: refOf(c.deliverable, c.hash),
      role: id,
      deliverable: c.deliverable,
      hash: c.hash,
      revSource: live.revSource === "live" ? "deliverable" : live.revSource,
      ...(live.revs ? { revs: live.revs } : {}),
      ...(live.localRev ? { localRev: live.localRev } : {}),
      ts,
    }));
    const kept = [...entries, ...added].slice(-DELIVERABLES_CAP);
    const abs = nodePath.join(root, DELIVERABLES_FILE);
    fsLike.mkdirSync(nodePath.dirname(abs), { recursive: true });
    fsLike.writeFileSync(abs, `${JSON.stringify({ version: 1, entries: kept }, null, 2)}\n`);
    return added;
  } catch {
    return [];
  }
}

// A hook spawned by a test must not write into the harness repo's own state (telemetry.mjs rule).
const underTestInOwnRepo = (root, fsLike) =>
  !!(process.env.NODE_TEST_CONTEXT || process.env.PLAYDREAMS_TEST_CHILD) &&
  fsLike === nodeFs &&
  nodePath.resolve(root) === nodePath.resolve(HARNESS_ROOT);

/** log-dispatch's entry: a dispatched subagent name -> its persona's new deliverables recorded. */
export function recordDispatchDeliverables(name, opts = {}) {
  const { root = HARNESS_ROOT, fsLike = nodeFs } = opts;
  if (underTestInOwnRepo(root, fsLike)) return [];
  try {
    const id = matchRoleId(name, { ids: personaIds(opts.reg ?? loadRoles()) });
    return id ? recordDeliverables(id, { ...opts, root, fsLike }) : [];
  } catch {
    return [];
  }
}

/**
 * The attribution of persona `id`'s deliverable as it is NOW: the revision recorded for its current
 * content (`deliverable`, or `legacy`), else `unknown`. `ref` names the content judged.
 */
export function lookupDeliverable(
  id,
  deliverable,
  { root = HARNESS_ROOT, fsLike = nodeFs, reg } = {},
) {
  try {
    const rel = persona(id, reg ?? loadRoles())?.deliverables?.[deliverable];
    const t = rel ? readMaybe(fsLike, nodePath.join(root, rel)) : null;
    if (t === null) return { revSource: "unknown" };
    const hash = shortHash(t);
    const ref = refOf(deliverable, hash);
    const hit = readMap(root, fsLike).findLast(
      (e) => e.role === id && e.deliverable === deliverable && e.hash === hash,
    );
    if (!hit) return { revSource: "unknown", ref };
    if (hit.revSource === "legacy") return { revSource: "legacy", ref };
    if (!hit.revs) return { revSource: "unknown", ref };
    return {
      revSource: "deliverable",
      revs: hit.revs,
      ref,
      ...(hit.localRev ? { localRev: hit.localRev } : {}),
    };
  } catch {
    return { revSource: "unknown" };
  }
}
