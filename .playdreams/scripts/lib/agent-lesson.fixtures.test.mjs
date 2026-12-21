// Shared fixtures for the agent-lesson tests (no tests here): the frozen clock, two claims, a temp
// project with a scope-state, the staging call and the automatic apply.
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { recordEvent } from "../lesson-events.mjs";
import { applyStaged } from "../lesson-offer.mjs";
import { SCOPE_STATE } from "../paths.mjs";
import { stageLessons } from "./agent-lesson-stage.mjs";
import { makeTempDir } from "./test-tmp.mjs";

export const NOW = () => "2026-10-26T10:00:00.000Z";
export const CTX = { engine: "godot", genre: "" };
export const NEUTRAL =
  "Pool projectiles instead of instancing them each shot, because allocation spikes read as stutter.";
export const ART =
  "A limited color palette keeps sprites readable at small sizes, because extra hues blur on phones.";
export const run = () => ({ ok: true, argv: [], output: "" });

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
    ctx: CTX,
    now: NOW,
    ...over,
  });
export const apply = (root, over = {}) => applyStaged(root, { now: NOW, run, ...over });
/** Stage `text` and apply it: the state a Stop leaves behind. */
export async function staged(text = `lesson: [method universal] ${NEUTRAL}`, state) {
  const root = project(state);
  await stage(root, text);
  await apply(root);
  return root;
}
