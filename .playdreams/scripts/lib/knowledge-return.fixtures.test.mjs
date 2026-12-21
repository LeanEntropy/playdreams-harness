// Shared fixtures for the return-path tests (no tests here): a project with one applied Jen lesson,
// decided store records built from it, and a shipped release (store file + refusal feed + index).
import { join } from "node:path";
import { readCandidates, writeCandidate } from "../lesson-events.mjs";
import { ART, apply, project, put, stage } from "./agent-lesson.fixtures.test.mjs";
import { formatApprovedVia } from "./field-knowledge-provenance.mjs";
import { fingerprintOf } from "./field-knowledge-record.mjs";
import { indexText, REFUSED_FEED, STORE_INDEX } from "./field-knowledge-store.mjs";

export const JEN_STORE = ".playdreams/knowledge/jen/universal/all.jsonl";
export const EDITED =
  "A limited palette of four to six hues keeps small sprites readable on phones, because extra hues blur.";
const REVIEW = "harness-dev/knowledge/reviews/2026-10-26.kbids";

/** A project holding one staged Jen lesson (the ART claim); `applied` also applies it. */
export async function jenProject({ applied = true } = {}) {
  const root = project();
  await stage(root, `lesson: [method universal] ${ART}`, { subagentType: "jen" });
  if (applied) await apply(root);
  return root;
}
export const lesson = (root) => readCandidates(root).find((c) => c.kind === "agent-lesson");
export function patch(root, over) {
  const c = lesson(root);
  writeCandidate(root, { ...c, ...over, kb: { ...c.kb, ...(over.kb ?? {}) } });
}

/** A valid decided Jen record carrying the lesson's filing; `over` replaces fields. */
export function record(c, over = {}) {
  const r = {
    id: "fk-jen-limited-palette-readable",
    agent: c.role,
    scope: c.kb.scope,
    genre: c.kb.genre,
    engine: c.kb.engine,
    kind: c.kb.kind,
    claim: c.lesson,
    applyWhen: { stages: [], tags: ["palette"] },
    evidence: [{ type: "lesson", outcome: "accepted", ref: "lessons/x.json", hash: "0123abcd" }],
    status: "approved",
    approvedBy: "owner",
    approvedVia: formatApprovedVia(REVIEW, 2),
    rev: 1,
    history: [],
    supersedes: null,
    ...over,
  };
  return { ...r, fingerprint: fingerprintOf(r) };
}

/** Ship a release into `root`: the Jen store file, the refusal feed (when given) and the index. */
export function ship(root, records = [], refused = null) {
  const files = {};
  if (records.length) files[JEN_STORE] = `${records.map((r) => JSON.stringify(r)).join("\n")}\n`;
  if (refused) files[REFUSED_FEED] = `${JSON.stringify(refused, null, 2)}\n`;
  for (const [rel, text] of Object.entries(files)) put(root, rel, text);
  put(root, STORE_INDEX, indexText(files));
}

export const at = (root, rel) => join(root, rel);
