// WHO APPROVED, AND WHAT THEY SAW. Two things are decidable about a lesson approval and both are
// checked here; the one thing that is not — whether a local CLI caller is a human — is named, never
// papered over.
//
// APPROVAL SOURCES. `--by <owner|user|director>` is TRUST-ON-INVOCATION: any process can pass it,
// so it is recorded as `source: "cli"` and nothing more is claimed for it. `--via
// companion:<replyId>` is HUMAN-VERIFIED: the reply must exist in the Companion inbox (a click in
// the browser, appended by `decision-companion.mjs appendReply` with its own id), still stand
// (not withdrawn/amended away), carry an approve-family verdict (companion-lifecycle.mjs), and
// answer THIS candidate's question on THIS candidate's published page — `publish` records the page
// slug and the question id on the candidate, and the reply's `scope`/`ref` must match both.
//
// THE PREVIEW HASH binds an approval to the diff that was reviewed: `show` (and `publish`) record
// sha1(candidate core + destination pre-image + rendered insert) on the candidate; `approve`
// recomputes it (again inside the persona-log lock) and refuses on a mismatch — the operator runs
// `show` again, there is no override flag.
import { createHash } from "node:crypto";
import nodeFs from "node:fs";
import { join } from "node:path";
import { isApproveVerdict } from "./companion-lifecycle.mjs";
import { readRepliesRaw, resolveFeedback } from "./decision-companion.mjs";
import { readCandidate, writeCandidate } from "./lesson-events.mjs";
import { mayApprove, renderInsert, routeFor } from "./lesson-routes.mjs";
import { readThrough } from "./lib/relocated-file.mjs";
import { COMPANION_REPLIES } from "./paths.mjs";

// "auto": an AGENT candidate's only identity — the automatic apply (lesson-offer.mjs applyStaged),
// after the automatic checks. Nobody in the project is asked; the owner's review in harness-dev is
// the only human gate, and it guards the shared base KB. `auto` decides only agent candidates, and
// the CLI cannot reach it: every deciding verb refuses an agent candidate and parseVia refuses
// anything but companion:<replyId>.
export const APPROVAL_SOURCES = ["cli", "companion", "auto"];
const AGENT_KINDS = ["agent-lesson", "agent-finding"];

function resolveAutoApproval(c, via) {
  if (via !== "auto")
    throw new Error(
      `agent lesson ${c.id} is applied only by the harness's automatic path (lesson-offer.mjs applyStaged) — no CLI identity decides it`,
    );
  return { approver: "auto", source: "auto" };
}

/** The question id a published candidate's page carries; `kind` = approve | promote. */
export const lessonQuestionId = (id, kind = "approve") =>
  kind === "approve" ? `lesson:${id}` : `lesson:${id}:${kind}`;
export const lessonPageScope = (slug) => `page:${slug}`;

export function parseVia(via) {
  const m = /^companion:(.+)$/.exec(String(via ?? "").trim());
  if (!m) throw new Error(`--via must be companion:<replyId>; got "${via ?? ""}"`);
  return { replyId: m[1] };
}

/** The effective (amendment-resolved, non-withdrawn) reply with this id, or null. */
export function findReply(root, replyId) {
  return (
    resolveFeedback(readRepliesRaw(join(root, COMPANION_REPLIES))).find((r) => r.id === replyId) ??
    null
  );
}

const hasVia = (via) => via !== undefined && via !== null && via !== "" && via !== true;

/**
 * Resolve the approval identity for candidate `c` from `{ by, via }`; `kind` names which of the
 * page's questions the reply must answer (approve | promote). Throws on anything unverified.
 * Returns `{ approver, source, replyId?, replyTs? }`. Pure over the inbox — mutates nothing.
 */
export function resolveApproval(root, c, { by, via, kind = "approve" } = {}) {
  const what = c.kind === "skill-gap" ? "skill gap" : "lesson";
  if (AGENT_KINDS.includes(c.kind)) return resolveAutoApproval(c, via);
  if (via === "auto")
    throw new Error(`--via auto applies only an agent lesson; ${c.id} is not one`);
  if (hasVia(via)) {
    const { replyId } = parseVia(via);
    const r = findReply(root, replyId);
    if (!r)
      throw new Error(
        `--via companion:${replyId}: no such reply stands in the Companion inbox (never sent, or withdrawn)`,
      );
    const slug = c.companion?.slug;
    if (!slug)
      throw new Error(
        `${what} ${c.id} was never published to the Companion — lesson-propose.mjs publish first`,
      );
    if (r.scope !== lessonPageScope(slug))
      throw new Error(
        `reply ${replyId} belongs to ${r.scope || "no page"}, not ${lessonPageScope(slug)}`,
      );
    const want = lessonQuestionId(c.id, kind);
    if (r.ref !== want)
      throw new Error(`reply ${replyId} answers "${r.ref}", not the ${kind} question "${want}"`);
    if (!isApproveVerdict(r.verdict))
      throw new Error(`reply ${replyId} verdict "${r.verdict}" is not an approval`);
    return { approver: "user", source: "companion", replyId, replyTs: r.ts };
  }
  const owner = c.owner ?? routeFor(c.role).owner;
  if (!mayApprove({ owner }, by))
    throw new Error(
      `a ${c.role} ${what} is approved by its owner: --by ${owner} (or user|director), or --via companion:<replyId>; got "${by ?? ""}"`,
    );
  return { approver: String(by), source: "cli" };
}

// The fields the reviewer saw — every field the rendered entry reads (renderLogEntry /
// renderMetaLine / renderGotchaBullet / insightFor), record metadata and the heading date included.
// `scope` is deliberately NOT hashed: `approve --scope` is the approver's own decision made at
// approval time, and it never changes the destination text of an md-log or memory route.
const PREVIEW_FIELDS = [
  "id",
  "role",
  "destination",
  "event",
  "lesson",
  "evidence",
  "category",
  "proposedAt",
  "expires",
  "supersedes",
  "aliases",
];

/**
 * sha1(candidate core + destination pre-image + the rendered insert) — what an approval must still
 * match. Hashing the rendered text too means a render-affecting field this list forgets still
 * cannot change what lands after `show`.
 */
export function previewHash(root, c, { fsLike = nodeFs } = {}) {
  const route = routeFor(c.role);
  const pre = readThrough(root, route.destination, fsLike);
  const core = JSON.stringify(Object.fromEntries(PREVIEW_FIELDS.map((k) => [k, c[k] ?? null])));
  const r = c.kind === "skill-gap" ? {} : renderInsert(route, { ...c, scope: null }, pre ?? "");
  return createHash("sha1")
    .update(core)
    .update("\0")
    .update(pre === null ? "<absent>" : pre)
    .update("\0")
    .update(JSON.stringify(r.after ?? r.insight ?? null))
    .digest("hex");
}

/** `show`/`publish` call this: stamp the hash of what was just displayed. Null when not applicable. */
export function recordPreview(
  root,
  id,
  { fsLike = nodeFs, now = () => new Date().toISOString() } = {},
) {
  const c = readCandidate(root, id, { fsLike });
  if (!c || c.kind === "skill-gap" || c.status !== "proposed") return null;
  const hash = previewHash(root, c, { fsLike });
  writeCandidate(root, { ...c, previewHash: hash, previewedAt: now() }, { fsLike });
  return hash;
}

/** Refuse an approval whose candidate was never shown, or whose diff is not the one shown. */
export function assertPreviewed(root, c, { fsLike = nodeFs } = {}) {
  if (!c.previewHash)
    throw new Error(
      `lesson ${c.id} has not been shown — run: lesson-propose.mjs show ${c.id} (or publish), then approve`,
    );
  if (previewHash(root, c, { fsLike }) !== c.previewHash)
    throw new Error(
      `candidate or destination changed since lesson ${c.id} was shown — run show ${c.id} again`,
    );
}
