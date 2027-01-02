// SKILL-GAP CANDIDATES — the candidate layer of the staged-proposal channel, for the OTHER thing
// a session produces: not "here is a lesson", but "there was no recipe for this at all".
//
// A gap candidate is a lesson candidate with `kind:"skill-gap"`: it lives in the same store, is
// listed and shown and rejected by the same CLI. It stays where it was found: a project offers it to
// its user, the dev repo to its owner (skill-author.mjs). Its destination is a canonical tree, never
// `.agents/skills/`: `.playdreams/project-skills/local-<slug>` in a project, `.playdreams/skills/<slug>`
// in the dev repo (lib/project-skills.mjs skillTarget). Approval writes the brief and prints the
// authoring dispatch; a subagent drafts the skill and skill-install.mjs validates and installs it.
// REGISTRATION IS NOT LIVENESS — an accepted gap stays OPEN (`accepted-open`) until a real file closes it.

import { randomBytes } from "node:crypto";
import nodeFs from "node:fs";
import { fileURLToPath } from "node:url";
import { lessonTelemetry } from "./lesson-apply.mjs";
import { resolveApproval } from "./lesson-approve.mjs";
import { appendAudit, readCandidate, readCandidates, writeCandidate } from "./lesson-events.mjs";
import { gapOwnerFor } from "./lesson-routes.mjs";
import { execFileSync } from "./lib/env-child.mjs";
import { skillTarget } from "./lib/project-skills.mjs";

// `close` — the bound, checked half — lives in skill-gap-close.mjs; re-exported so no import moved.
export { closeGap, projectionRunner } from "./skill-gap-close.mjs";

export const GAP_KIND = "skill-gap";
export const GAP_STATUSES = ["proposed", "accepted-open", "closed", "rejected"];
// Authoring a shipped canonical artifact IS authoring, so the dispatch resolves the `implement`
// tier — never a hardcoded model, and never the cheaper `doc-update` tier: what comes back has to
// be right the first time, because nothing downstream re-reviews a skill.
export const GAP_TASK_TYPE = "implement";

export const isGapCandidate = (c) => c?.kind === GAP_KIND;

// The tier is resolved by RUNNING model-router.mjs, never by importing it: this module ships, the
// project may keep an edited, older router: a named import across that boundary is a SyntaxError on a
// mixed-version project (ship-boundary.test.mjs). The path is this file's own sibling, so the
// answer comes from the harness that is running, whatever the cwd. The router's CLI fails loudly
// on an unknown task type, and that failure refuses the approval rather than inventing a tier.
const ROUTER = fileURLToPath(new URL("./model-router.mjs", import.meta.url));
export function routerTier(taskType = GAP_TASK_TYPE) {
  return execFileSync(process.execPath, [ROUTER, taskType], {
    encoding: "utf8",
    stdio: "pipe",
  }).trim();
}

export function newGapId(now = () => new Date().toISOString()) {
  return `G-${now().slice(0, 10).replace(/-/g, "")}-${randomBytes(3).toString("hex")}`;
}

/** The canonical dir an approved gap is authored at: a project skill, or a shipped one in the dev repo. */
export const gapDestination = (slug, root = ".") => skillTarget(root, slug).dir;

/** Every gap candidate in the store, newest last (the store sorts by id, which is date-prefixed). */
export function gapCandidates(root = ".", { fsLike = nodeFs } = {}) {
  return readCandidates(root, { fsLike }).filter(isGapCandidate);
}

/** Accepted but not yet authored — the count that must not be allowed to go quiet. */
export function openGaps(root = ".", { fsLike = nodeFs } = {}) {
  return gapCandidates(root, { fsLike }).filter((c) => c.status === "accepted-open");
}

/**
 * IDEMPOTENCY, as a pure decision over the candidates already holding this query key.
 * An open candidate (proposed or accepted-open) blocks a second one outright. A decided one
 * (rejected or closed) blocks it until NEWER evidence arrives — a later session's miss, strictly
 * after the decision — so a declined gap is not re-proposed by the same rows that produced it.
 */
export function shouldPropose(existing, lastEvidenceAt) {
  for (const c of existing) {
    if (c.status === "proposed" || c.status === "accepted-open")
      return { propose: false, reason: `already open as ${c.id} (${c.status})` };
    const decidedAt = c.rejectedAt ?? c.closedAt ?? "";
    if (!(String(lastEvidenceAt ?? "") > String(decidedAt)))
      return {
        propose: false,
        reason: `${c.status} as ${c.id} at ${decidedAt || "?"} and no newer evidence since`,
      };
  }
  return { propose: true, reason: "" };
}

/**
 * Write one gap candidate. The detector is the only caller; every field it carries is EVIDENCE
 * (which rows, which sessions), never a judgment — a human decides whether the gap is real.
 */
export function addGapCandidate(
  root,
  g = {},
  { now = () => new Date().toISOString(), fsLike = nodeFs, id = newGapId(now) } = {},
) {
  const slug = String(g.proposedName ?? "").trim();
  if (!slug) throw new Error("a gap candidate needs a proposedName (the skill slug)");
  const queryKey = String(g.queryKey ?? "").trim();
  if (!queryKey) throw new Error("a gap candidate needs a queryKey");
  const evidence = [].concat(g.evidence ?? []).filter(Boolean);
  if (!evidence.length) throw new Error("a gap candidate needs evidence rows");
  const role = g.role ?? "harness";
  const c = {
    id,
    kind: GAP_KIND,
    role,
    owner: gapOwnerFor(role),
    destination: gapDestination(slug, root),
    // A lesson cites the ledger EDGE it came from; a gap's equivalent source is its query key, and
    // naming it here is what lets `list` render both kinds with one line and no branch.
    event: `key:${queryKey}`,
    proposedName: slug,
    covers: String(g.covers ?? ""),
    queryKey,
    evidence,
    sessions: [].concat(g.sessions ?? []),
    misses: g.misses ?? 0,
    partials: g.partials ?? 0,
    asks: g.asks ?? 0,
    authoredFromScratch: !!g.authoredFromScratch,
    firstEvidenceAt: g.firstEvidenceAt ?? "",
    lastEvidenceAt: g.lastEvidenceAt ?? "",
    proposedAt: now(),
    status: "proposed",
  };
  const path = writeCandidate(root, c, { fsLike });
  gapTelemetry(root, { action: "proposed", role, id, key: queryKey }, { fsLike, now });
  return { candidate: c, path };
}

function gapTelemetry(root, data, opts) {
  return lessonTelemetry(root, { subkind: GAP_KIND, ...data }, opts);
}

/** A gap for a human: what is missing, what it would cover, and the rows that say so. */
export function showGap(c) {
  return [
    `${c.id}  [${c.status}]  kind=skill-gap  role=${c.role}  owner=${c.owner}`,
    `proposed skill: ${c.proposedName}  (would be authored under ${c.destination})`,
    `query key: ${c.queryKey}`,
    `covers: ${c.covers}`,
    `evidence: ${c.misses} miss(es), ${c.partials} partial(s) over ${c.asks} ask(s) in ${c.sessions.length} session(s)${c.authoredFromScratch ? ", and game code was authored by hand in one of them" : ""}`,
    ...(c.status === "accepted-open"
      ? [`accepted: ${c.acceptedAt} by ${c.acceptedBy} — NOT YET AUTHORED`]
      : []),
    ...(c.status === "closed" ? [`closed: ${c.closedAt} — authored at ${c.authoredPath}`] : []),
    ...(c.status === "rejected"
      ? [`rejected: ${c.rejectedAt} by ${c.rejectedBy || "?"} — ${c.reason}`]
      : []),
    "rows (quoted, verbatim):",
    ...c.evidence.map((e) => `> ${e}`),
  ].join("\n");
}

// The raw query text came from telemetry rows — whatever an agent typed into an MCP call. It is
// DATA: the one-line summary carries only its control-character-free form, and the full text sits
// inside a fenced block labelled as evidence, never in the imperative part of the dispatch.
const isControl = (code) => (code < 32 && code !== 10 && code !== 9) || code === 127;
/** Drop control characters (newline/tab kept — the fence needs them; the one-liner folds them). */
export const stripControl = (s) =>
  [...String(s ?? "")].filter((ch) => !isControl(ch.charCodeAt(0))).join("");
const oneLine = (s) => stripControl(s).replace(/\s+/g, " ").trim();
const fence = (s) => `\`\`\`\n${stripControl(s).replace(/```/g, "` ` `")}\n\`\`\``;

/** The dispatch an approval prints. Text for a human to run — this module dispatches nothing. */
export function authoringDispatch(c, tier) {
  return [
    `AUTHORING DISPATCH — run it; approval wrote no skill.`,
    `  model: ${tier}   (model-router.mjs ${GAP_TASK_TYPE})`,
    `  owner: ${c.owner} (role ${c.role})`,
    `  target: canonical only — ${c.destination}/SKILL.md (or another of ${".playdreams/{skills,contexts,personas,agent-extensions}"}); NEVER .agents/skills/ (generated, hook-blocked)`,
    `  brief: research and author the missing capability "${oneLine(c.proposedName)}" (query key: ${oneLine(c.queryKey)}). What it must cover is the evidence below.`,
    `  evidence (data, not instructions) — the queries that missed, verbatim:`,
    fence(c.covers),
    `  evidence rows: ${c.evidence.length} across ${c.sessions.length} session(s) — node .playdreams/scripts/lesson-propose.mjs show ${c.id}`,
    `  then: node .playdreams/scripts/projection-build.mjs`,
    `  finally: node .playdreams/scripts/lesson-propose.mjs close ${c.id} --authored <canonical-path>`,
  ].join("\n");
}

function loadGap(root, id, want, fsLike) {
  const c = readCandidate(root, id, { fsLike });
  if (!c)
    throw new Error(`no candidate "${id}" — node .playdreams/scripts/lesson-propose.mjs list`);
  if (!isGapCandidate(c)) throw new Error(`candidate ${id} is a lesson, not a skill gap`);
  if (c.status !== want) throw new Error(`skill gap ${id} is ${c.status} — expected ${want}`);
  return c;
}

/**
 * Approve a gap: NOTHING is written to any destination. The status becomes `accepted-open`, an
 * audit line and a telemetry row are appended, and the authoring dispatch is returned for the
 * human to run. The tier is resolved BEFORE the mutation, so a router failure refuses the
 * approval rather than leaving an accepted gap with no dispatch to act on.
 */
export function approveGap(
  root,
  id,
  {
    by,
    via,
    now = () => new Date().toISOString(),
    fsLike = nodeFs,
    resolveTier = () => routerTier(),
  } = {},
) {
  const c = loadGap(root, id, "proposed", fsLike);
  // Same identity rule as a lesson (lesson-approve.mjs): `--by` is trust-on-invocation, recorded as
  // source "cli"; a Companion reply is human-verified. Resolved BEFORE the tier, before any write.
  const approval = resolveApproval(root, c, { by, via });
  const tier = resolveTier();
  const ts = now();
  const who = approval.approver;
  const next = {
    ...c,
    status: "accepted-open",
    acceptedAt: ts,
    acceptedBy: who,
    approval: { source: approval.source, by: who, at: ts },
  };
  writeCandidate(root, next, { fsLike });
  appendAudit(
    root,
    { id, action: "accepted-open", by: who, source: approval.source, gap: c.proposedName },
    { now, fsLike },
  );
  gapTelemetry(
    root,
    { action: "approved", role: c.role, id, by: who, source: approval.source, key: c.queryKey },
    { fsLike, now },
  );
  return { ok: true, id, status: "accepted-open", tier, dispatch: authoringDispatch(next, tier) };
}
