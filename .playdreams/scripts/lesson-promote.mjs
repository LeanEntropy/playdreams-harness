// PROJECT → HARNESS PROMOTION: an approved lesson becomes a PROPOSAL in the harness insight queue.
//
// Steps 8/8b learn per project and stop there — project A's Civi cannot teach project B's Civi.
// The project→harness channel already exists and is the only one: `harness-insights.mjs` appends
// project-agnostic observations to `tracking/harness-insights.jsonl`, a human harvests them into
// the harness repo, and folds them into personas and skills by hand. Nothing fed it from the
// lesson store; this does. Promotion writes ONE queue line and nothing else — it never edits a
// persona, a skill or a doc, and the harvest stays human.
//
// A lesson is promoted when EITHER holds:
//   (a) the human said so — `approve <id> … --scope any-project`, or later `promote <id>` with an
//       identity (`--by <owner|user|director>`, trust-on-invocation, or `--via companion:<replyId>`,
//       human-verified). PROMOTE IS THE SCOPE DECISION: it sets `scope: any-project` explicitly and
//       records who decided and through which source.
//   (b) the same lesson recurs across ≥2 distinct PROJECT IDENTITIES (not directories). A single
//       project cannot see another's ledger, so (b) is evaluated where the queues meet — in the
//       harness repo, by `harness-insights.mjs --promotions` after `--export`.
// Either way the write below runs first through the structural leak check (lesson-leak.mjs) over
// EVERY field that reaches the queue; the event id never does — only its kind and a hash of it.
//
// A civi/jen/dani lesson is about an AGENT, not the harness: its promotion is a FIELD-KNOWLEDGE
// NOMINATION in the project outbox (lib/knowledge-outbox.mjs), never an insight. It needs a
// project-agnostic `--claim` (one line, your words — the lesson text stays in the project) plus
// `--kind` and `--kb-scope` (`--scope` on `promote`) [`--genre` `--engine` `--evidence` …]; the
// lesson itself rides as one typed evidence fact (ref + hash). The owner decides in the harness repo.
import { createHash } from "node:crypto";
import nodeFs from "node:fs";
import { KNOWLEDGE_OUTBOX } from "./field-knowledge.mjs";
import { appendInsight, CATEGORIES } from "./harness-insights.mjs";
import { lessonTelemetry } from "./lesson-apply.mjs";
import { resolveApproval } from "./lesson-approve.mjs";
import { appendAudit, readCandidate, writeCandidate } from "./lesson-events.mjs";
import { assertNoLeak } from "./lesson-leak.mjs";
import { contentHash } from "./lib/evidence-anchor.mjs";
import { inputFromFlags, nominate } from "./lib/knowledge-outbox.mjs";
import { knowledgePersonaIds } from "./lib/roles-derive.mjs";
import { HARNESS_INSIGHTS, LESSONS_DIR } from "./paths.mjs";
import { resolveProjectIdentity } from "./project-identity.mjs";

/** Roles whose promotion is a field-knowledge nomination (lib/field-knowledge-record.mjs AGENTS). */
export const KNOWLEDGE_ROLES = knowledgePersonaIds();
const KB_SCOPES = ["universal", "family", "genre"];

/** The nomination input for lesson `c` from the CLI flags; throws naming what is missing. */
export function lessonNominationInput(root, c, flags = {}) {
  const kbScope =
    flags["kb-scope"] ?? (KB_SCOPES.includes(String(flags.scope)) ? flags.scope : undefined);
  const input = inputFromFlags(
    root,
    { ...flags, agent: c.role, "kb-scope": kbScope },
    { scopeFlag: "kb-scope" },
  );
  const lesson = {
    type: "lesson",
    outcome: "accepted",
    ref: `${LESSONS_DIR}/${c.id}.json`,
    hash: contentHash(c.lesson),
  };
  return { ...input, evidence: [lesson, ...input.evidence] };
}

/** Would this lesson nominate cleanly? Builds and validates, writes nothing. Throws on a refusal. */
export function checkLessonNomination(root, c, flags) {
  return nominate(root, lessonNominationInput(root, c, flags), { source: "lesson", dryRun: true });
}

// WHICH EXISTING CATEGORY a promoted lesson lands in — no new category is invented, because the
// harvest reads these ten and a promoted lesson is not a new KIND of observation. Only the
// architect's lessons still reach the queue (a gotcha is a gotcha); civi/jen/dani nominate field
// knowledge instead. `--category` overrides it, and a candidate that already stored one wins.
export const PROMOTED_CATEGORY_BY_ROLE = {
  architect: "gotcha",
};
export const PROMOTED_CATEGORY_DEFAULT = "friction";

const oneLine = (s) =>
  String(s ?? "")
    .replace(/\s+/g, " ")
    .trim();

export function promotedCategory(candidate, override) {
  const cat =
    override ??
    candidate.promoteCategory ??
    candidate.category ??
    PROMOTED_CATEGORY_BY_ROLE[candidate.role] ??
    PROMOTED_CATEGORY_DEFAULT;
  if (!CATEGORIES.includes(cat))
    throw new Error(`--category must be one of: ${CATEGORIES.join(", ")}`);
  return cat;
}

/** The event as the queue may hold it: its KIND and a sha1 of the edge id — never a feature id. */
export function promotedEvent(edgeId) {
  const id = String(edgeId ?? "");
  if (!id) return undefined;
  return {
    kind: id.startsWith("feature:") ? "feature" : "gate",
    hash: createHash("sha1").update(id).digest("hex"),
  };
}

/** The insight a promotion WOULD append — the same object `--dry-run` prints and `promote` writes. */
export function promotedInsight(candidate, { category, project }) {
  const ev = promotedEvent(candidate.event);
  return {
    category,
    observation: oneLine(candidate.lesson),
    suggestion: oneLine(candidate.suggestion ?? ""),
    severity: candidate.severity ?? "info",
    scope: "any-project",
    // Provenance: which lesson, whose, from where. `insights-schema.mjs` validates the shape.
    promoted: {
      lessonId: candidate.id,
      role: candidate.role,
      project,
      ...(ev ? { event: ev } : {}),
    },
    ...(candidate.resolved === undefined ? {} : { resolved: candidate.resolved }),
    ...(candidate.fix ? { fix: candidate.fix } : {}),
  };
}

/** Every string the queue line carries in clear — each one goes through the leak check. */
export function promotedStrings(insight) {
  return [
    ["observation", insight.observation],
    ["suggestion", insight.suggestion],
    ["fix", insight.fix],
  ].filter(([, v]) => typeof v === "string" && v.trim());
}

/**
 * Promote one APPLIED lesson into the harness insight queue. Returns what happened
 * (`{ insight, project, fingerprint, approvalSource }`, plus `dryRun` or `skipped`); throws on a
 * refusal — no identity, an unknown/unapplied candidate, a harness-routed one (its approval
 * already writes the queue), an unknown category, or a field that names project content.
 */
export function promote(
  root,
  id,
  {
    by,
    via,
    category,
    knowledge = {},
    dryRun = false,
    now = () => new Date().toISOString(),
    fsLike = nodeFs,
  } = {},
) {
  const c = readCandidate(root, id, { fsLike });
  if (!c) throw new Error(`no lesson candidate "${id}" — lesson-propose.mjs list`);
  if (c.kind === "skill-gap")
    throw new Error(`${id} is a skill-gap proposal, not a lesson — nothing to promote`);
  if (c.role === "harness")
    throw new Error(
      `lesson ${id} is harness-routed — its approval already appends to the insight queue`,
    );
  if (c.status !== "applied")
    throw new Error(
      `lesson ${id} is ${c.status} — only an applied (approved) lesson is promoted; approve it first`,
    );
  // Identity BEFORE anything else: promotion is the scope decision, and a decision has a decider.
  const approval = resolveApproval(root, c, { by, via, kind: "promote" });
  if (KNOWLEDGE_ROLES.includes(c.role))
    return nominateLesson(root, c, approval, { knowledge, dryRun, now, fsLike });
  const cat = promotedCategory(c, category);
  const { identity, source } = resolveProjectIdentity(root, { fsLike });
  const insight = promotedInsight(c, { category: cat, project: identity });
  for (const [field, text] of promotedStrings(insight)) assertNoLeak(text, root, { fsLike, field });
  const base = {
    insight,
    project: identity,
    identitySource: source,
    destination: HARNESS_INSIGHTS,
  };
  if (dryRun) return { dryRun: true, approvalSource: approval.source, ...base };
  const r = appendInsight(insight, { root, fsLike });
  if (r.skipped) return { skipped: true, fingerprint: r.fingerprint, ...base };
  const ts = now();
  writeCandidate(
    root,
    {
      ...c,
      scope: "any-project",
      promoted: {
        at: ts,
        by: approval.approver,
        approvalSource: approval.source,
        ...(approval.replyId ? { replyId: approval.replyId } : {}),
        category: cat,
        fingerprint: r.fingerprint,
      },
    },
    { fsLike },
  );
  appendAudit(
    root,
    {
      id,
      action: "promoted",
      by: approval.approver,
      source: approval.source,
      ...(approval.replyId ? { replyId: approval.replyId } : {}),
      lessonId: id,
      fingerprint: r.fingerprint,
      category: cat,
    },
    { now, fsLike },
  );
  lessonTelemetry(
    root,
    {
      action: "promoted",
      role: c.role,
      id,
      by: approval.approver,
      source: approval.source,
      session: c.session ?? "",
      scope: "any-project",
    },
    { fsLike, now },
  );
  return {
    ok: true,
    fingerprint: r.fingerprint,
    approvalSource: approval.source,
    ...base,
    insight: r,
  };
}

/** The civi/jen/dani half of `promote`: one outbox nomination, then the same candidate/audit/telemetry
 * bookkeeping as an insight promotion. `approval` was resolved by the caller (identity first). */
function nominateLesson(root, c, approval, { knowledge, dryRun, now, fsLike }) {
  const r = nominate(root, lessonNominationInput(root, c, knowledge), {
    source: "lesson",
    dryRun,
    now,
    fsLike,
  });
  const fingerprint = r.envelope.record.fingerprint;
  const base = { nomination: r.envelope, destination: KNOWLEDGE_OUTBOX, fingerprint };
  if (r.dryRun) return { dryRun: true, approvalSource: approval.source, ...base };
  if (!r.appended) return { skipped: true, ...base };
  const replyId = approval.replyId ? { replyId: approval.replyId } : {};
  const who = { by: approval.approver, approvalSource: approval.source, ...replyId };
  writeCandidate(
    root,
    { ...c, scope: "any-project", promoted: { at: now(), ...who, nomination: fingerprint } },
    { fsLike },
  );
  appendAudit(
    root,
    {
      id: c.id,
      action: "promoted",
      by: approval.approver,
      source: approval.source,
      ...replyId,
      lessonId: c.id,
      fingerprint,
      destination: "knowledge-outbox",
    },
    { now, fsLike },
  );
  lessonTelemetry(
    root,
    {
      action: "promoted",
      role: c.role,
      id: c.id,
      by: approval.approver,
      source: approval.source,
      session: c.session ?? "",
      scope: "any-project",
    },
    { fsLike, now },
  );
  return { ok: true, approvalSource: approval.source, ...base };
}
