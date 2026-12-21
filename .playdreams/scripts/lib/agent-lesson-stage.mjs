// SILENT STAGING — the `lesson:` / `used:` / `wrong:` / `moved:` lines of one message become local
// candidates and marks. Three capture points call it: log-dispatch.mjs (a foreground Task|Agent
// result), ownership-grant.mjs at SubagentStop (any subagent's final message, background included)
// and stop-dispatch.mjs (the main session's final turn text). It prints nothing and never throws;
// the automatic apply (lesson-offer.mjs applyStaged) takes it from there.
//
// For each lesson line: record a `proposal` ledger edge (the event the candidate cites; never proof),
// attribute it (lesson-attribution.mjs), and skip it when an agent candidate with the same claim key
// exists in any status, when the shipped store already holds it (one `confirms` mark instead), when
// the owner refused it as wrong or unsafe. Intake is unlimited: there is no per-role cap. A claim the
// owner refused as not-general or already-covered is staged local-only. The candidate records its proof label, flags, observedIn and whether it may be
// sent, with reasons. A line that newly PROVES an existing unproven lesson is a proof upgrade, not a
// candidate. Proof is bound to the emitting session (lesson-proof.mjs resolveBoundProof): an `ev=`
// ref to a unit this session never touched counts for nothing, so it can neither label nor upgrade.
import { createHash, randomBytes } from "node:crypto";
import nodeFs from "node:fs";
import { join } from "node:path";
import { recordEvent, writeCandidate } from "../lesson-events.mjs";
import { routeFor } from "../lesson-routes.mjs";
import { STATE_DIR } from "../paths.mjs";
import { appendFeedback } from "./agent-feedback.mjs";
import { claimKey, parseAgentLines } from "./agent-lesson-line.mjs";
import { checkSendable } from "./agent-lesson-outbound.mjs";
import {
  AGENT_KIND,
  agentCandidates,
  append,
  appendMark,
  MARKS,
  readLines,
  WITHHELD,
} from "./agent-lesson-store.mjs";
import { fingerprintOf } from "./field-knowledge-record.mjs";
import { attribute } from "./lesson-attribution.mjs";
import { flagsOf, refusedCategory, storeDuplicate } from "./lesson-flags.mjs";
import { isProven, resolveBoundProof } from "./lesson-proof.mjs";
import { liveAttribution } from "./persona-rev.mjs";
import { matchRoleId, personaIds } from "./roles.mjs";

const REFUSED_LOCAL = ["not-general", "already-covered"];
const NO_UPGRADE = ["rolled-back", "withdrawn"];

// Dropped-line counts (no text). Not under var/lessons/, where every .json is a candidate.
export const STAGE_STATS = `${STATE_DIR}/lesson-stage-stats.json`;

const newId = (now) =>
  `L-${now().slice(0, 10).replace(/-/g, "")}-${randomBytes(3).toString("hex")}`;

// Atomic, RECOVERABLE first-write reservations: lib/lesson-claims.mjs (re-exported for callers).
import { reserve } from "./lesson-claims.mjs";

export { CLAIMS_DIR, reserve } from "./lesson-claims.mjs";

/** Write `fn`'s record under `claim`: complete on success, release on a failure (then rethrow). */
function underClaim(claim, fn) {
  try {
    fn();
  } catch (e) {
    claim.release(); // a handled failure never orphans the record
    throw e;
  }
  claim.complete(); // only once the record it guards is on disk
}

// A persona's `wrong:` mark is also an agent-self feedback row (agent base/role-layer plan 10.1),
// attributed to the persona's live revision. Context only (weight 0). Never throws.
function wrongFeedback(root, subagentType, m, { fsLike, now }) {
  const role = matchRoleId(subagentType, { ids: personaIds() });
  if (!role) return;
  const attribution = liveAttribution(role, { root, fsLike });
  appendFeedback(
    { role, kind: "lesson-wrong", deliverable: "lesson", ref: m.id, attribution },
    { root, fsLike, now },
  );
}

export function bumpStats(root, dropped, fsLike) {
  const keys = Object.keys(dropped).filter((k) => dropped[k]);
  if (!keys.length) return;
  const p = join(root, STAGE_STATS);
  let s = {};
  try {
    s = JSON.parse(fsLike.readFileSync(p, "utf8"));
  } catch {
    s = {};
  }
  for (const k of keys) s[k] = (Number(s[k]) || 0) + dropped[k];
  fsLike.mkdirSync(join(root, STATE_DIR), { recursive: true });
  fsLike.writeFileSync(p, `${JSON.stringify(s)}\n`);
}

/**
 * Record each refused `lesson:` line once in withheld.jsonl — `{ fingerprint: "line:<sha1-16>",
 * reason: "line refused: <code>", stage: "parse" }`, never the text — and return the codes newly
 * recorded. Same line, same reason (a resumed agent repeating itself) -> recorded once.
 */
export function recordRefusals(root, refused, { source, fsLike, now }) {
  if (!refused.length) return [];
  const seen = new Set(
    readLines(root, WITHHELD, fsLike).map((w) => `${w.fingerprint}\n${w.reason}`),
  );
  const fresh = [];
  for (const r of refused) {
    const fingerprint = `line:${createHash("sha1").update(r.line).digest("hex").slice(0, 16)}`;
    const reason = `line refused: ${r.reason}`;
    if (seen.has(`${fingerprint}\n${reason}`)) continue;
    seen.add(`${fingerprint}\n${reason}`);
    const claim = reserve(root, "refusal", `${fingerprint}\n${reason}`, fsLike);
    if (!claim) continue;
    underClaim(claim, () =>
      append(root, WITHHELD, { fingerprint, reason, stage: "parse", source, at: now() }, fsLike),
    );
    fresh.push(r.reason);
  }
  return fresh;
}

/** Proof upgrade (§14): returns true when `line` upgraded an existing lesson with this claim key. */
async function tryUpgrade(root, existing, proof, { fsLike, now }) {
  if (existing.kind !== AGENT_KIND || NO_UPGRADE.includes(existing.status)) return false;
  if (!isProven(proof) || existing.proof !== "unproven") return false;
  const upgraded = {
    ...existing,
    proof,
    proofHistory: [...(existing.proofHistory ?? []), existing.proof],
  };
  writeCandidate(root, upgraded, { fsLike });
  if (existing.status !== "applied") return true; // still staged: applied with the new label
  appendMark(root, { mark: "confirms", id: existing.id, proof }, { fsLike, now });
  const { appendUpgrade, readOutbox } = await import("./knowledge-outbox.mjs");
  if (readOutbox(root, fsLike).some((e) => e.record?.fingerprint === existing.fingerprint))
    appendUpgrade(root, { fingerprint: existing.fingerprint, proof }, { fsLike, now });
  return true;
}

/**
 * Stage every lesson and mark in `text`. `{ staged: [ids], upgraded: [ids], marks, dropped }`.
 * `ctx` = telemetry readContext ({ engine, genre }), injectable for tests.
 */
export async function stageLessons({
  root,
  source,
  subagentType = "",
  text,
  edge,
  session = "",
  observedAt = null, // when the writer emitted the line (a backfill); proposedAt is ingest time
  ctx,
  now = () => new Date().toISOString(),
  fsLike = nodeFs,
}) {
  const out = { staged: [], upgraded: [], marks: 0, dropped: {} };
  const drop = (k) => {
    out.dropped[k] = (out.dropped[k] ?? 0) + 1;
  };
  try {
    const { lessons, marks, refused } = parseAgentLines(text);
    const fresh = recordRefusals(root, refused, { source, fsLike, now });
    if (fresh.length) {
      out.refused = fresh;
      const counts = {};
      for (const r of fresh) counts[`refused:${r}`] = (counts[`refused:${r}`] ?? 0) + 1;
      bumpStats(root, counts, fsLike);
    }
    // One dispatch can reach staging more than once (foreground: PostToolUse and SubagentStop; a
    // resumed agent or a multi-turn teammate: every SubagentStop). A mark lands once per edge.
    const markKey = (m) => `${m.edge}|${m.mark}|${m.id}`;
    const seenMarks = new Set(
      marks.length
        ? readLines(root, MARKS, fsLike)
            .filter((m) => m.edge)
            .map(markKey)
        : [],
    );
    for (const m of marks) {
      if (seenMarks.has(markKey({ ...m, edge }))) continue;
      const claim = reserve(root, "mark", markKey({ ...m, edge }), fsLike);
      if (!claim) continue;
      underClaim(claim, () => appendMark(root, { ...m, source, edge }, { fsLike, now }));
      out.marks++;
      if (m.mark === "wrong") wrongFeedback(root, subagentType, m, { fsLike, now });
    }
    // `moved: <L-id>` closes a not-general rejection: map it now, so the entry and its move note
    // leave the next dispatch's replay (knowledge-return.mjs, Wave R4).
    const moved = marks.filter((m) => m.mark === "moved");
    if (moved.length) {
      const { reconcileOne } = await import("./knowledge-return.mjs");
      for (const m of moved) reconcileOne(root, m.id, { fsLike });
    }
    if (!lessons.length) return out;
    const context = ctx ?? (await import("../telemetry.mjs")).readContext(root, fsLike);
    const event = recordEvent(
      root,
      { kind: "proposal", name: edge, from: "none", to: "proposed" },
      { session, now, fsLike },
    ).event;
    const all = agentCandidates(root, { fsLike });
    for (const l of lessons) {
      const who = attribute({
        source,
        subagentType,
        claim: l.claim,
        projectEngine: context.engine,
        lineEngine: l.engine,
      });
      if (who.drop) {
        drop(who.drop);
        continue;
      }
      const genreKnown = Boolean(context.genre);
      const scope = l.scope !== "universal" && !genreKnown ? "universal" : l.scope;
      const kb = {
        kind: l.kind,
        scope,
        genre: scope === "universal" ? null : context.genre,
        engine: who.engine,
        ...(scope !== l.scope ? { scopeWritten: l.scope, genreUnknown: true } : {}),
      };
      const fingerprint = fingerprintOf({ agent: who.role, ...kb, claim: l.claim });
      // Bound to this session's own work: a foreign ref stays unproven (and upgrades nothing).
      const proof = l.ev ? resolveBoundProof(root, l.ev, { session, fsLike }) : "unproven";
      const key = claimKey(l.claim);
      const same = all.find((c) => claimKey(c.lesson) === key);
      if (same) {
        if (await tryUpgrade(root, same, proof, { fsLike, now })) out.upgraded.push(same.id);
        else drop("duplicate");
        continue;
      }
      if (storeDuplicate(root, fingerprint, { fsLike })) {
        appendMark(root, { mark: "confirms", fingerprint, proof, source }, { fsLike, now });
        drop("store");
        continue;
      }
      const refused = refusedCategory(root, fingerprint, { fsLike });
      if (refused && !REFUSED_LOCAL.includes(refused)) {
        drop("refused");
        continue;
      }
      // The atomic claim, BEFORE the first await below: a concurrent staging of the same claim key
      // (this process or another) that got here first owns it.
      const claim = reserve(root, "claim", key, fsLike);
      if (!claim) {
        drop("duplicate");
        continue;
      }
      let c;
      try {
        c = await buildAndWrite();
      } catch (e) {
        claim.release(); // a failed write (a crash, EBUSY) never orphans the lesson
        throw e;
      }
      claim.complete(); // only once the candidate is on disk
      all.push(c);
      out.staged.push(c.id);
      continue;
      async function buildAndWrite() {
        const route = routeFor(who.role);
        const c = {
          id: newId(now),
          kind: AGENT_KIND,
          role: who.role,
          destination: route.destination,
          owner: route.owner,
          source,
          event: event.id,
          evidence: [event.id],
          lesson: l.claim,
          scope: "this-project",
          kb,
          proof,
          ...(l.ev ? { proofRef: l.ev } : {}),
          flags: flagsOf(root, l.claim, { fsLike }),
          observedIn: { genre: context.genre || null, engine: context.engine || "any" },
          fingerprint,
          proposedAt: now(),
          ...(observedAt ? { observedAt } : {}),
          session,
          status: "proposed",
        };
        const s = refused
          ? { sendable: false, reasons: ["refused by the owner"] }
          : await checkSendable(root, c, { now });
        c.kb = { ...c.kb, sendable: s.sendable, reasons: s.reasons };
        writeCandidate(root, c, { fsLike });
        return c;
      }
    }
    bumpStats(root, out.dropped, fsLike);
  } catch {
    /* staging never fails the hook */
  }
  return out;
}
