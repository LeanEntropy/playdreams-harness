// ONE NOTE -> AT MOST ONE `agent-finding` CANDIDATE (research-finding-stage.mjs reads the changed
// notes; this builds the candidate). Loaded only when a note changed, so the Stop with no changed
// note pays none of these imports.
//
// Owner: the note's role directory, except that attribution rule 1 applies (exactly one domain fires
// in the claim -> that domain's owner). An engineering finding takes the project's engine; with no
// known engine it is not staged. Dedupe as for lessons: an agent candidate with the same claim key
// (any status), a shipped-store duplicate or lineage match (one `confirms` mark), a fingerprint the
// owner refused as wrong or unsafe. Intake is unlimited (no per-role cap). The candidate holds the claim, class, review-by date, the CITED sources
// only, proof `sourced`, flags, observedIn, whether it may be sent (and why not), and the note path,
// which never leaves.
import { randomBytes } from "node:crypto";
import nodeFs from "node:fs";
import { writeCandidate } from "../lesson-events.mjs";
import { routeFor } from "../lesson-routes.mjs";
import { claimKey } from "./agent-lesson-line.mjs";
import { checkSendable } from "./agent-lesson-outbound.mjs";
import { bumpStats } from "./agent-lesson-stage.mjs";
import { agentCandidates, appendMark, FINDING_KIND } from "./agent-lesson-store.mjs";
import { classifyDomain } from "./domain-classifier.mjs";
import { fingerprintOf } from "./field-knowledge-record.mjs";
import { DOMAIN_OWNER } from "./lesson-attribution.mjs";
import { flagsOf, refusedCategory, storeDuplicate } from "./lesson-flags.mjs";
import { FINDING_PROOF, reviewByDate, trustFlags } from "./research-finding.mjs";
import { readTrusted } from "./research-finding-stage.mjs";
import { parseNote } from "./research-note.mjs";

const CONCRETE = ["godot", "unity", "web"];
const REFUSED_LOCAL = ["not-general", "already-covered"];

export const countDrops = (root, dropped, fsLike = nodeFs) =>
  bumpStats(
    root,
    Object.fromEntries(Object.entries(dropped).map(([k, v]) => [`finding-${k}`, v])),
    fsLike,
  );

/** The owner of a finding filed under `dirRole`: rule 1 (one domain fires) wins over the folder. */
export function findingOwner(dirRole, claim) {
  const c = classifyDomain(claim);
  return c.domain ? DOMAIN_OWNER[c.domain] : dirRole;
}

/** `{ id }` when staged, `{ drop }` when not, `{}` for a note with no finding line. */
export async function stageNote(root, note, text, { source, session, context, now, fsLike }) {
  const { header, errors } = parseNote(text);
  if (!header.finding) return errors.some((e) => /finding/.test(e)) ? { drop: "malformed" } : {};
  if (errors.length) return { drop: "malformed" };
  const claim = header.finding.claim;
  const role = findingOwner(note.role, claim);
  let engine = "any";
  if (role === "engineering") {
    engine = String(context?.engine ?? "").toLowerCase();
    if (!CONCRETE.includes(engine)) return { drop: "no-engine" };
  }
  const kb = { kind: "finding", scope: "universal", genre: null, engine };
  const fingerprint = fingerprintOf({ agent: role, ...kb, claim });
  const all = agentCandidates(root, { fsLike });
  const key = claimKey(claim);
  if (all.some((c) => claimKey(c.lesson) === key)) return { drop: "duplicate" };
  if (storeDuplicate(root, fingerprint, { fsLike })) {
    appendMark(
      root,
      { mark: "confirms", fingerprint, proof: FINDING_PROOF, source },
      { fsLike, now },
    );
    return { drop: "store" };
  }
  const refused = refusedCategory(root, fingerprint, { fsLike });
  if (refused && !REFUSED_LOCAL.includes(refused)) return { drop: "refused" };
  const sources = header.finding.src.map((n) => header.sources[n - 1]);
  const route = routeFor(role);
  const c = {
    id: `L-${now().slice(0, 10).replace(/-/g, "")}-${randomBytes(3).toString("hex")}`,
    kind: FINDING_KIND,
    role,
    destination: route.destination,
    owner: route.owner,
    source,
    evidence: [],
    lesson: claim,
    scope: "this-project",
    kb,
    class: header.class,
    reviewBy: reviewByDate(header.class, header.accessed),
    sources,
    proof: FINDING_PROOF,
    flags: [
      ...flagsOf(root, claim, { fsLike }),
      ...trustFlags(role, sources, readTrusted(root, fsLike)),
    ],
    observedIn: { genre: context?.genre || null, engine: context?.engine || "any" },
    fingerprint,
    notePath: note.rel,
    proposedAt: now(),
    session,
    status: "proposed",
  };
  const s = refused
    ? { sendable: false, reasons: ["refused by the owner"] }
    : await checkSendable(root, c, { now });
  c.kb = { ...c.kb, sendable: s.sendable, reasons: s.reasons };
  writeCandidate(root, c, { fsLike });
  return { id: c.id };
}
