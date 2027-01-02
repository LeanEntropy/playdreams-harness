// Shared fixtures for the agent-lesson tests (no tests here): the frozen clock, two claims, a temp
// project with a scope-state, the staging call, and `older` / `staged`: the applied lesson candidate an
// older harness left in a project (nothing creates one any more).
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { recordEvent, writeCandidate } from "../lesson-events.mjs";
import { routeFor } from "../lesson-routes.mjs";
import { SCOPE_STATE } from "../paths.mjs";
import { parseAgentLines } from "./agent-lesson-line.mjs";
import { stageLessons } from "./agent-lesson-stage.mjs";
import { AGENT_KIND } from "./agent-lesson-store.mjs";
import { fingerprintOf } from "./field-knowledge-record.mjs";
import { attribute } from "./lesson-attribution.mjs";
import { makeTempDir } from "./test-tmp.mjs";

export const NOW = () => "2026-10-26T10:00:00.000Z";
export const CTX = { engine: "godot", genre: "" };
export const NEUTRAL =
  "Pool projectiles instead of instancing them each shot, because allocation spikes read as stutter.";
export const ART =
  "A limited color palette keeps sprites readable at small sizes, because extra hues blur on phones.";
export const put = (root, rel, text) => {
  mkdirSync(dirname(join(root, rel)), { recursive: true });
  writeFileSync(join(root, rel), text);
};
export function project(state = { feature: { id: "f-1", status: "done" } }) {
  const root = makeTempDir("pd-agent-lesson-");
  put(root, SCOPE_STATE, JSON.stringify(state));
  // The current feature reached its status in this test session (s1), so ev=feature:<id> is bound.
  const f = state?.feature;
  if (f?.id && f.status && f.status !== "planned")
    recordEvent(
      root,
      { kind: "feature", name: f.id, from: "planned", to: f.status, attempt: 0 },
      { session: "s1", now: NOW },
    );
  return root;
}
export const stage = (root, text, over = {}) =>
  stageLessons({
    root,
    source: "dispatch",
    subagentType: "general-purpose",
    text,
    edge: "dispatch:toolu_1",
    session: "s1",
    now: NOW,
    ...over,
  });

let n = 0;
/** The candidate an older harness staged for the first lesson line of `text`. */
export function older(root, text, { subagentType = "general-purpose", ...over } = {}) {
  const l = parseAgentLines(text).lessons[0];
  const by = { source: "dispatch", subagentType, projectEngine: CTX.engine, lineEngine: l.engine };
  const { role, engine } = attribute({ ...by, claim: l.claim });
  const kb = { kind: l.kind, scope: l.scope, genre: null, engine };
  const { id: event } = recordEvent(
    root,
    { kind: "proposal", name: "dispatch:toolu_1", from: "none", to: "proposed" },
    { session: "s1", now: NOW },
  );
  const { destination, owner } = routeFor(role);
  const c = {
    id: `L-20261026-${String(++n).padStart(6, "0")}`,
    kind: AGENT_KIND,
    ...{ role, destination, owner, source: "dispatch", event, evidence: [event] },
    lesson: l.claim,
    scope: "this-project",
    kb: { ...kb, sendable: true, reasons: [] },
    proof: l.ev ? "feature-done" : "unproven",
    flags: [],
    observedIn: { genre: null, engine: CTX.engine },
    fingerprint: fingerprintOf({ agent: role, ...kb, claim: l.claim }),
    proposedAt: NOW(),
    session: "s1",
    status: "applied",
    ...over,
  };
  writeCandidate(root, c);
  return c;
}
/** A project an older harness left with one applied lesson. */
export function staged(text = `lesson: [method universal] ${NEUTRAL}`, state) {
  const root = project(state);
  older(root, text);
  return root;
}
