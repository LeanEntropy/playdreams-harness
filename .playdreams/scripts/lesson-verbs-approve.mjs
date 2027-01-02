// THE DECIDING VERBS of the lesson CLI — approve, publish — split from lesson-verbs.mjs
// (the listing/authoring verbs) at the line cap. Same contract: `(root, { id, flags })` returns
// `{ lines, verdict }`, a refusal throws. Identity (`--by` / `--via companion:<replyId>`) is
// resolved BEFORE any candidate field is touched, so an unauthorized approve changes nothing.
import { SCOPES } from "./insights-schema.mjs";
import { approve } from "./lesson-apply.mjs";
import { resolveApproval } from "./lesson-approve.mjs";
import { publishCandidates } from "./lesson-companion.mjs";
import { readCandidate, writeCandidate } from "./lesson-events.mjs";
import { approveForDraft } from "./skill-author.mjs";
import { isGapCandidate } from "./skill-gap.mjs";
import { unverifiable, verdict } from "./verdict.mjs";

export { promoteVerb } from "./lib/sharing-frozen.mjs"; // an old lesson-verbs.mjs lists it

export const UNIT = "candidate(s)";
export const one = (subject, detail) =>
  verdict({ status: "pass", checked: 1, of: 1, unit: UNIT, subject, detail });

const isTrue = (v) => v === "true" || v === true;

/** The verdict an approval earns. A rolled-back apply is `fail`; an absent test is unverifiable. */
function approveVerdict(id, r) {
  const t = r.test;
  if (t && t.ok === false)
    return verdict({
      status: "fail",
      checked: 1,
      of: 1,
      unit: UNIT,
      subject: id,
      reason: r.rolledBack
        ? `the targeted test ${t.argv[1]} FAILED — the apply was rolled back automatically; fix, then show + approve again`
        : `applied and KEPT on a failing ${t.argv[1]} (--keep-on-fail) — fix, or: lesson-propose.mjs rollback ${id}`,
    });
  if (t && t.ok === null)
    return unverifiable(`applied; the targeted test ${t.argv[1]} is not present in this project`, {
      checked: 1,
      of: 1,
      unit: UNIT,
      subject: id,
    });
  return one(id, t ? `applied; ${t.argv[1]} passed` : "applied");
}

export function approveVerb(root, { id, flags }) {
  const existing = readCandidate(root, id);
  if (!existing) throw new Error(`no lesson candidate "${id}"`);
  if (isGapCandidate(existing)) {
    // A skill gap's approval writes only its brief; the dispatch drafts it, skill-install installs it.
    const r = approveForDraft(root, id, { by: flags.by, via: flags.via });
    return {
      lines: [
        `[skill-gap] accepted ${id} — brief at ${r.briefPath}; it stays OPEN until installed`,
        r.dispatch,
      ],
      verdict: one(id, "accepted-open — brief written, draft owed"),
    };
  }
  // Identity first: nothing below runs for an unverified caller, --scope included.
  if (existing.status === "proposed")
    resolveApproval(root, existing, { by: flags.by, via: flags.via });
  if (flags.scope !== undefined) {
    if (!SCOPES.includes(String(flags.scope)))
      throw new Error(`--scope must be one of: ${SCOPES.join(", ")}`);
    if (existing.status === "proposed")
      writeCandidate(root, { ...existing, scope: String(flags.scope) });
  }
  const r = approve(root, id, {
    by: flags.by,
    via: flags.via,
    keepOnFail: isTrue(flags["keep-on-fail"]),
  });
  if (r.noop) return { lines: [`[lessons] ${r.message}`], verdict: one(id, "already applied") };
  const lines = [
    `[lessons] applied ${id} -> ${r.destination} (source: ${r.approvalSource}; rollback: lesson-propose.mjs rollback ${id})`,
  ];
  if (r.warning) lines.push(r.warning);
  if (r.projection)
    lines.push(
      `[lessons] projection-build: ${r.projection.ok ? "ok" : `FAILED\n${r.projection.output}`}`,
    );
  const t = r.test;
  if (t && t.ok === false) {
    lines.push(`[lessons] targeted test ${t.argv[1]}:\n${t.output}`);
    lines.push(
      r.rolledBack
        ? `[lessons] ROLLED BACK ${id}: ${r.destination} restored; the candidate is proposed again (lastFailure recorded)`
        : `[lessons] kept on fail: ${id} stays applied (audited)`,
    );
  }
  return { lines, verdict: approveVerdict(id, r) };
}

/** `publish [<id>]` — pending lessons become Companion pages; nothing is approved. */
export function publishVerb(root, { id }) {
  const { published } = publishCandidates(root, { ids: id ? [id] : undefined });
  if (!published.length)
    return {
      lines: ["[lessons] nothing to publish — no proposed lesson candidates"],
      verdict: unverifiable("no proposed lesson candidates to publish", { unit: UNIT }),
    };
  const lines = published.map(
    (p) => `[lessons] published ${p.id} -> ${p.path} (question ${p.questionId})`,
  );
  lines.push(
    "build + share: node .playdreams/scripts/render-companion-site.mjs [--notify]",
    "then, on a human click: node .playdreams/scripts/decision-companion.mjs --unread  ->  lesson-propose.mjs approve <id> --via companion:<replyId>",
    "STOP here — nothing is approved by publishing.",
  );
  return {
    lines,
    verdict: verdict({
      status: "pass",
      checked: published.length,
      of: published.length,
      unit: UNIT,
      detail: "published — nothing applied",
    }),
  };
}
