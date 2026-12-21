// WHAT AN AGENT LESSON WOULD SEND — the nomination built from a candidate, and the outbound filter
// run at staging (the candidate records whether it may be sent, and why not) and again at apply.
// Only the one-line claim and typed labels leave: the `ev=` ref stays in the local candidate, and
// only its class travels as `meta.proof`. A proven lesson's evidence outcome is `shipped`, an
// unproven one's is `accepted`, so the owner's existing evidence-weight ranking puts proven above
// unproven. Every failure is a typed reason, never a throw: a scanner error means "withheld".
import { createHash } from "node:crypto";
import { isProven } from "./lesson-proof.mjs";

const candidateRef = (c) => `.playdreams/var/lessons/${c.id}.json`;

/** A content hash (16 hex) of what the lesson says and where it is filed — the evidence hash. */
export const lessonHash = (c) =>
  createHash("sha256")
    .update(
      JSON.stringify({
        owner: c.role,
        kind: c.kb?.kind ?? null,
        scope: c.kb?.scope ?? null,
        genre: c.kb?.genre ?? null,
        engine: c.kb?.engine ?? null,
        claim: c.lesson,
        shared: c.kb?.sendable === true,
      }),
    )
    .digest("hex")
    .slice(0, 16);

/** A finding source's evidence hash: sha256(url ‖ title ‖ accessed), 16 hex. */
export const sourceHash = (s) =>
  createHash("sha256").update(`${s.url}${s.title}${s.accessed}`).digest("hex").slice(0, 16);

/** The typed nominate() input for candidate `c` (an agent lesson, or a finding with its sources). */
export function nominationInput(c) {
  if (c.kind === "agent-finding")
    return {
      agent: c.role,
      scope: "universal",
      engine: c.kb.engine,
      kind: "finding",
      claim: c.lesson,
      reviewBy: c.reviewBy ?? null,
      evidence: (c.sources ?? []).map((s) => ({
        type: "source",
        outcome: "sourced",
        ref: s.url,
        hash: sourceHash(s),
      })),
    };
  return {
    agent: c.role,
    scope: c.kb.scope,
    ...(c.kb.scope === "universal" ? {} : { genre: c.kb.genre }),
    engine: c.kb.engine,
    kind: c.kb.kind,
    claim: c.lesson,
    evidence: [
      {
        type: "lesson",
        outcome: isProven(c.proof) ? "shipped" : "accepted",
        ref: candidateRef(c),
        hash: lessonHash(c),
      },
    ],
  };
}

/** The agent-only meta: proof class, flags, where it was seen (+ a finding's class and sources). */
export const agentMetaOf = (c) => ({
  proof: c.proof,
  flags: c.flags ?? [],
  observedIn: { genre: c.observedIn?.genre ?? null, engine: c.observedIn?.engine ?? "any" },
  ...(c.kind === "agent-finding"
    ? {
        class: c.class,
        sources: (c.sources ?? []).map((s) => ({
          url: s.url,
          title: s.title,
          accessed: s.accessed,
        })),
      }
    : {}),
});

const reasonOf = (e) =>
  String(e?.message ?? e)
    .replace(/^nomination (?:refused|unverifiable): /, "")
    .slice(0, 300);

/** `{ sendable, reasons }` — the full outbound check as a dry-run nomination. Never throws. */
export async function checkSendable(root, c, { now } = {}) {
  try {
    const { nominate } = await import("./knowledge-outbox.mjs");
    nominate(root, nominationInput(c), {
      source: "agent",
      agentMeta: agentMetaOf(c),
      dryRun: true,
      ...(now ? { now } : {}),
    });
    return { sendable: true, reasons: [] };
  } catch (e) {
    return { sendable: false, reasons: [reasonOf(e)] };
  }
}

/** At apply: nominate for real. `{ ok, appended?, reason? }`, never a throw. */
export async function nominateCandidate(root, c, { now } = {}) {
  try {
    const { nominate } = await import("./knowledge-outbox.mjs");
    const r = nominate(root, nominationInput(c), {
      source: "agent",
      agentMeta: agentMetaOf(c),
      ...(now ? { now } : {}),
    });
    return { ok: true, appended: r.appended, fingerprint: r.envelope.record.fingerprint };
  } catch (e) {
    return { ok: false, reason: reasonOf(e) };
  }
}
