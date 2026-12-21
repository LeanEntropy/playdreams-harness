// The sidecar resolver's persona guard (agent base/role-layer plan Task 3.7): a persona agent.md
// lands only if it would project — a role layer that composes, or a legacy file today's transform
// takes — never a merge of the two that fails to compose. Such a row goes back to the residue and
// the project's file stays untouched.
import { personaProblem } from "./persona-compose.mjs";

const PERSONA_RE = /(^|\/)personas\/[^/]+\/agent\.md$/;

const GUARDED = new Set(["ADOPT", "MERGED", "OVERLAY"]);

/**
 * Mutates the plan rows: an ADOPT/MERGED/OVERLAY persona that would not project becomes manual
 * (MERGE). A row's proposed `overlay` text is composed together with its proposed role text, before
 * either is written; without one, the project's overlay on disk is composed.
 */
export function holdBrokenPersonas(entries, read, { fsLike, root }) {
  for (const e of entries) {
    if (!e.auto || !GUARDED.has(e.verdict)) continue;
    if (!PERSONA_RE.test(String(e.file).replaceAll("\\", "/"))) continue;
    const text = e.verdict === "MERGED" ? e.merged : read(e.sidecar);
    const opts = { fsLike, root, rel: e.file, text, overlay: e.overlay };
    const why = text == null ? "unreadable" : personaProblem(opts);
    if (why)
      Object.assign(e, {
        verdict: "MERGE",
        confidence: "exact",
        evidence: `the resolved persona would not project (${why}) — resolve by hand`,
        auto: false,
      });
  }
  return entries;
}
