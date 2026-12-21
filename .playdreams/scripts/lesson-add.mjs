// AUTHORING A LESSON CANDIDATE — the `add` verb's validation, write and rendered diff.
// Kept apart from the verb table (lesson-verbs.mjs) because this is the only place a candidate is
// created, and its rules — cite a real ledger event, cite evidence, a known role/scope/category —
// are what make everything downstream safe to trust.
import { randomBytes } from "node:crypto";
import nodeFs from "node:fs";
import { join } from "node:path";
import { CATEGORIES } from "./harness-insights.mjs";
import { SCOPES } from "./insights-schema.mjs";
import { lessonTelemetry } from "./lesson-apply.mjs";
import { currentSessionId, readCandidate, readLedger, writeCandidate } from "./lesson-events.mjs";
import { validateEvidence } from "./lesson-evidence.mjs";
import {
  DEFAULT_INSIGHT_CATEGORY,
  defaultScope,
  ROLES,
  renderDiff,
  renderInsert,
  routeFor,
} from "./lesson-routes.mjs";
import { archiveIds, archivePathFor, logBaseOf } from "./lib/memory-archive.mjs";
import { ALIAS_RE, isValidYmd, parseRecordMeta, splitRecords } from "./lib/memory-records.mjs";
import { readThrough } from "./lib/relocated-file.mjs";
import { personaIds } from "./lib/roles.mjs";

const readText = (p, fsLike) => (fsLike.existsSync(p) ? fsLike.readFileSync(p, "utf8") : "");
const clean = (s) => String(s ?? "").trim();

export function newId(now = () => new Date().toISOString()) {
  return `L-${now().slice(0, 10).replace(/-/g, "")}-${randomBytes(3).toString("hex")}`;
}

/**
 * Validate + write one candidate. A candidate MUST cite an event that is in the ledger and at
 * least one piece of evidence; a role outside the route table, a scope or category outside the
 * insight schema, or an empty lesson is refused with one clean message.
 */
export function addCandidate(
  root,
  f = {},
  { now = () => new Date().toISOString(), fsLike = nodeFs, id = newId(now), session } = {},
) {
  if (!ROLES.includes(f.role)) throw new Error(`--role must be one of: ${ROLES.join(", ")}`);
  const route = routeFor(f.role);
  const event = clean(f.event);
  if (!event)
    throw new Error("--event <edge-id> is required — the transition this lesson came from");
  if (!readLedger(root, { fsLike }).some((e) => e.id === event))
    throw new Error(
      `event "${event}" is not in the ledger — node .playdreams/scripts/lesson-propose.mjs events`,
    );
  const lesson = clean(f.lesson);
  if (!lesson) throw new Error("--lesson is required (one paragraph, in your own words)");
  // Each evidence item is one of four VERIFIED shapes (lesson-evidence.mjs) — a claim is refused.
  const evidence = validateEvidence(root, f.evidence, { fsLike });
  const scope = f.scope ? String(f.scope) : defaultScope(f.role);
  if (!SCOPES.includes(scope)) throw new Error(`--scope must be one of: ${SCOPES.join(", ")}`);
  if (f.category !== undefined && !CATEGORIES.includes(f.category))
    throw new Error(`--category must be one of: ${CATEGORIES.join(", ")}`);
  if (readCandidate(root, id, { fsLike })) throw new Error(`lesson id ${id} already exists`);
  const meta = recordMeta(root, route, f, fsLike);
  const c = {
    id,
    role: f.role,
    destination: route.destination,
    owner: route.owner,
    event,
    lesson,
    evidence,
    scope,
    ...(f.role === "harness" ? { category: f.category ?? DEFAULT_INSIGHT_CATEGORY } : {}),
    ...meta,
    proposedAt: now(),
    session: session ?? f.session ?? currentSessionId(root),
    status: "proposed",
  };
  const path = writeCandidate(root, c, { fsLike });
  lessonTelemetry(
    root,
    { action: "proposed", role: c.role, id, session: c.session, scope },
    { fsLike, now },
  );
  return { candidate: c, path, diff: renderCandidateDiff(root, c, { fsLike }) };
}

/**
 * The optional record metadata (lib/memory-records.mjs) a persona-log lesson may carry — the
 * only way expiry/supersession reach a log without a hand edit. A `supersedes` target must be a
 * record id in the destination log or its archive.
 */
function recordMeta(root, route, f, fsLike) {
  const meta = {};
  if (f.expires === undefined && f.supersedes === undefined && f.aliases === undefined) return meta;
  if (route.kind !== "md-log")
    throw new Error(
      `--expires/--supersedes/--aliases are only for persona logs (${personaIds().join("|")})`,
    );
  if (f.expires !== undefined) {
    if (!isValidYmd(f.expires)) throw new Error("--expires must be a real YYYY-MM-DD (UTC)");
    meta.expires = String(f.expires);
  }
  if (f.aliases !== undefined) {
    const list = []
      .concat(f.aliases)
      .join(",")
      .split(",")
      .map((a) => a.trim().toLowerCase())
      .filter(Boolean);
    const bad = list.find((a) => !ALIAS_RE.test(a));
    if (bad) throw new Error(`--aliases: "${bad}" is not [letters/digits/-]{1,24}`);
    if (list.length) meta.aliases = [...new Set(list)];
  }
  if (f.supersedes !== undefined) {
    const target = clean(f.supersedes);
    const base = logBaseOf(route.destination);
    const log = readThrough(root, route.destination, fsLike) ?? "";
    const known = new Set([
      ...splitRecords(log).records.map((r) => parseRecordMeta(r, base).id),
      ...archiveIds(readText(join(root, archivePathFor(route.destination)), fsLike), base),
    ]);
    if (!known.has(target))
      throw new Error(`--supersedes ${target} not found in ${route.destination} or its archive`);
    // The meta line is whitespace-tokenized: an id with a space (a free-text "(…)" heading) cannot be carried.
    if (/\s|-->/.test(target))
      throw new Error(`--supersedes ${target} is not a single-token record id`);
    meta.supersedes = target;
  }
  return meta;
}

/** The full diff an approval would apply — rendered from the destination as it is NOW. */
export function renderCandidateDiff(root, c, { fsLike = nodeFs } = {}) {
  const route = routeFor(c.role);
  if (route.kind === "insights-queue") {
    const { insight, command } = renderInsert(route, c);
    return [
      `--- ${route.destination} (appendInsight, deduped by fingerprint)`,
      `+++ ${route.destination}`,
      `+${JSON.stringify(insight)}`,
      `(equivalent: ${command})`,
    ].join("\n");
  }
  const before = readThrough(root, route.destination, fsLike) ?? "";
  return renderDiff(route.destination, before, renderInsert(route, c, before).after);
}
