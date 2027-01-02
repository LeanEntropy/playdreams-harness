// AUTHORING A LESSON CANDIDATE — the `add` verb's validation, write and rendered diff.
// Kept apart from the verb table (lesson-verbs.mjs) because this is the only place a candidate is
// created, and its rules — cite a real ledger event, cite evidence, a known role/scope/category —
// are what make everything downstream safe to trust.
import { randomBytes } from "node:crypto";
import nodeFs from "node:fs";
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
import { readThrough } from "./lib/relocated-file.mjs";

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
    proposedAt: now(),
    session: session ?? f.session ?? currentSessionId(),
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
