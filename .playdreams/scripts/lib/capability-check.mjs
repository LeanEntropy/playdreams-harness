// Capability reporting, the report check: all six section 8 layers over a report entry (at fill)
// or a wire row (at send) — schema, prose allowlist, vocabulary cap, copy guard, project tokens and
// scrub-identical. Pure given ctx; checkContext builds ctx from disk, spawn-free. Every failing
// layer adds reasons ("[field] <kind>: <detail>"); an empty list means the entry may leave.
// Plan: the 2026-11-20 capability-reporting plan (maintainer repo) §7, §8, §11.
import nodeFs from "node:fs";
import { join } from "node:path";
import { findLeak, leakInventory, prep } from "../lesson-leak.mjs";
import { AREAS } from "./capability-areas.mjs";
import { copyGuardOf, copyRefusals, loadVocabulary, proseRefusals } from "./capability-prose.mjs";
import { gitUserNamesFs, projectTokens } from "./capability-tokens.mjs";
import { scrubBatch } from "./outbound-scrub.mjs";

export const CAPABILITY_LIMITS = Object.freeze({
  capability: [8, 120],
  approach: [40, 480],
  reports: [1, 3],
  sentences: 3,
});
export const CAPABILITY_GUARD_DIR = ".playdreams/var/state/capability-guard";
const INVENTORY_BUDGET = 20000;
const SET_ID = /^[0-9a-f]{16}$/;
const KEY = /^[0-9a-f]{64}$/;
const SCOPES = ["general", "game-specific"];
const GENERAL_KEYS = ["scope", "area", "capability", "approach"];
const DOC_KEYS = ["set", "key", "reports"];
const isObj = (v) => v !== null && typeof v === "object" && !Array.isArray(v);

/** The copy guard file of a set (relative to `root`). */
export const guardPath = (root, setId) => join(root, CAPABILITY_GUARD_DIR, `${setId}.json`);

/** Section 8.1 for one text field. */
function textRefusals(field, text) {
  const s = typeof text === "string" ? text : null;
  if (s === null) return [`[${field}] schema: missing or not a string`];
  const out = [];
  const [min, max] = CAPABILITY_LIMITS[field];
  if (s.length < min || s.length > max)
    out.push(`[${field}] schema: length ${s.length} outside ${min}-${max}`);
  if (/[\r\n]/.test(s)) out.push(`[${field}] schema: more than one line`);
  if (/\p{Cc}/u.test(s.replace(/[\r\n]/g, ""))) out.push(`[${field}] schema: control character`);
  const nfkc = s.normalize("NFKC");
  if (prep(s) !== nfkc) out.push(`[${field}] schema: invisible format character`);
  else if (nfkc !== s) out.push(`[${field}] schema: not NFKC-normalized`);
  const ends = (s.match(/[.!?]+(?=\s|$)/g) ?? []).length;
  if (field === "approach" && ends > CAPABILITY_LIMITS.sentences)
    out.push(`[approach] schema: ${ends} sentences, at most ${CAPABILITY_LIMITS.sentences}`);
  return out;
}

const extraKeys = (where, obj, allowed) =>
  Object.keys(obj)
    .filter((k) => !allowed.includes(k))
    .map((k) => `[${where}] schema: extra key ${k}`);

/** Section 8.1 for one fill entry. */
function entryRefusals(e, where = "report") {
  if (!isObj(e)) return [`[${where}] schema: not an object`];
  if (!SCOPES.includes(e.scope)) return [`[${where}] schema: scope must be ${SCOPES.join(" or ")}`];
  if (e.scope === "game-specific") return extraKeys(where, e, ["scope"]);
  const out = extraKeys(where, e, GENERAL_KEYS);
  if (!AREAS.includes(e.area))
    out.push(`[${where}] schema: area must be one of ${AREAS.join(", ")}`);
  out.push(...textRefusals("capability", e.capability), ...textRefusals("approach", e.approach));
  return out;
}

/** The section 7 fill document: exact keys, enums, lengths. */
export function validateFill(doc) {
  if (!isObj(doc)) return { ok: false, reasons: ["[fill] schema: the document must be an object"] };
  const reasons = extraKeys("fill", doc, DOC_KEYS);
  if (typeof doc.set !== "string" || !SET_ID.test(doc.set))
    reasons.push("[fill] schema: set must be the 16-hex setId shown by show");
  if (typeof doc.key !== "string" || !KEY.test(doc.key))
    reasons.push("[fill] schema: key must be the 64-hex key shown by show");
  const [lo, hi] = CAPABILITY_LIMITS.reports;
  if (!Array.isArray(doc.reports) || doc.reports.length < lo || doc.reports.length > hi)
    reasons.push(`[fill] schema: reports must hold ${lo}-${hi} entries`);
  else
    for (const [i, e] of doc.reports.entries())
      reasons.push(...entryRefusals(e, `report ${i + 1}`));
  return reasons.length ? { ok: false, reasons: [...new Set(reasons)] } : { ok: true, doc };
}

/** A wire row's agent texts: observation "[area] capability", suggestion "approach [cap …]". */
function rowTexts(row) {
  const obs = /^\[([a-z-]+)\] (.*)$/s.exec(String(row.observation ?? ""));
  return {
    scope: "general",
    area: obs?.[1],
    capability: obs ? obs[2] : row.observation,
    approach: String(row.suggestion ?? "").replace(/ \[cap [^\]]*\]$/, ""),
  };
}

/** All six section 8 layers; [] when the entry (or wire row) may leave. */
export function checkReport(entry, ctx = {}) {
  const isRow = isObj(entry) && "observation" in entry;
  const e = isRow ? rowTexts(entry) : entry;
  const reasons = isRow
    ? [
        ...(AREAS.includes(e.area) ? [] : ["[row] schema: observation has no valid area"]),
        ...textRefusals("capability", e.capability),
        ...textRefusals("approach", e.approach),
      ]
    : entryRefusals(entry);
  if (!isObj(e) || e.scope !== "general") return reasons;
  if (ctx.truncated) reasons.push("[report] unverifiable: project inventory incomplete");
  for (const field of ["capability", "approach"]) {
    const text = String(e[field] ?? "");
    for (const r of proseRefusals(text, { vocabulary: ctx.vocabulary }))
      reasons.push(`[${field}] ${r}`);
    for (const r of copyRefusals(text, ctx.guard)) reasons.push(`[${field}] ${r}`);
    const hit = findLeak(text, ctx.tokens ?? []);
    if (hit) reasons.push(`[${field}] leak: names project content "${hit.token}" (${hit.kind})`);
  }
  const payload = {
    insights: [
      isRow ? entry : { observation: `[${e.area}] ${e.capability}`, suggestion: e.approach },
    ],
  };
  const scrubbed = scrubBatch(payload, { userNames: ctx.userNames ?? [] });
  if (scrubbed.total > 0 || JSON.stringify(scrubbed.payload) !== JSON.stringify(payload))
    reasons.push(
      `[report] scrub: the outbound scrub would alter it (${Object.keys(scrubbed.scrubbed).join(", ")})`,
    );
  return [...new Set(reasons)];
}

function guardFromFile(root, setId, fsLike) {
  if (typeof setId !== "string" || !SET_ID.test(setId)) return null;
  try {
    const g = JSON.parse(fsLike.readFileSync(guardPath(root, setId), "utf8"));
    return Array.isArray(g?.lines) && Array.isArray(g?.runs) ? g : null;
  } catch {
    return null;
  }
}

function guardFromMembers(root, set, fsLike) {
  try {
    const members = set?.members ?? [];
    if (!members.length) return null;
    return copyGuardOf(members.map((m) => fsLike.readFileSync(join(root, m.rel), "utf8")));
  } catch {
    return null; // an unreadable member cannot clear anything
  }
}

/** ctx for checkReport, read fresh from disk. Anything unreadable makes the ctx refuse. */
export function checkContext(
  root,
  set,
  { fsLike = nodeFs, guardFrom = "members", budget = INVENTORY_BUDGET, userNames, home, env } = {},
) {
  let vocabulary = null;
  try {
    vocabulary = loadVocabulary(root, { fsLike });
  } catch {}
  let tokens = [];
  let truncated = true;
  try {
    const inv = leakInventory(root, { fsLike, budget });
    tokens = [...inv.tokens, ...projectTokens(root, { fsLike })];
    truncated = Boolean(inv.truncated);
  } catch {}
  const guard =
    guardFrom === "file"
      ? guardFromFile(root, set?.setId, fsLike)
      : guardFromMembers(root, set, fsLike);
  const names =
    userNames ??
    gitUserNamesFs(root, { fsLike, ...(home ? { home } : {}), ...(env ? { env } : {}) });
  return { vocabulary, guard, tokens, truncated, userNames: names };
}
