// WHAT THE PROJECT ALREADY DECIDED -> memory entries. Two sources, both written elsewhere already:
//   rememberGates   the owner's words at Gate A, B and C (a rejection, or an approval with notes) in
//                   scope-state.json: an owner's ruling for the role that made the deliverable
//   importPast      those, plus the lessons an older harness kept in var/lessons/ that were proven or
//                   that the owner approved
// Every entry carries its origin, so a rerun (each gate decision, each install or update) adds
// nothing twice and never brings back what was switched off. Nothing here writes a log or throws.
import nodeFs from "node:fs";
import { readScopeState } from "../game-dir.mjs";
import { readCandidates } from "../lesson-events.mjs";
import { AGENT_KINDS } from "./agent-lesson-store.mjs";
import { addEntry, isPractice, MEMORY_ROLES, readMemory, splitRule } from "./agent-memory.mjs";
import { memoryEntryFor } from "./lesson-entry.mjs";
import { isProven, resolveProof } from "./lesson-proof.mjs";
import { domainOwner } from "./roles-derive.mjs";

// Whose deliverable each gate judges, by domain; the role comes from the registry.
const GATE_DOMAIN = { A_artDirection: "art", B_gdd: "design", C_readiness: "engineering" };
const GATE_NAME = { A_artDirection: "Gate A", B_gdd: "Gate B", C_readiness: "Gate C" };
const day = (at) => String(at ?? "").slice(0, 10) || undefined;

function addNew(root, entries, fsLike) {
  if (!entries.length || isPractice(root)) return 0;
  const known = new Set();
  for (const role of new Set(entries.map((e) => e.role)))
    for (const e of readMemory(root, role, fsLike)) if (e.origin) known.add(e.origin);
  let added = 0;
  for (const e of entries.filter((x) => !known.has(x.origin)))
    try {
      if (!addEntry(root, e, { fsLike }).noop) added++;
    } catch {
      /* a busy file or an unusable text: the next run tries again */
    }
  return added;
}

/** Every owner's word in the gate ledger that is not in memory yet. Returns how many were added. */
export function rememberGates(root, state, fsLike = nodeFs) {
  const owner = domainOwner();
  const entries = [];
  const add = (gate, at, how, notes) => {
    if (typeof notes !== "string" || !notes.trim()) return;
    entries.push({
      role: owner[GATE_DOMAIN[gate]],
      kind: "ruling",
      ...splitRule(notes),
      proof: { type: "owner", ref: `${GATE_NAME[gate]}, ${how}` },
      origin: `gate:${gate} ${how}@${at ?? "?"}`,
      date: day(at),
    });
  };
  for (const gate of Object.keys(GATE_DOMAIN)) {
    const no = state?.gateRejections?.[gate];
    for (const r of Array.isArray(no) ? no : []) add(gate, r?.ts, "rejected", r?.notes);
    const g = state?.gates?.[gate];
    if (g?.status === "approved-with-notes")
      add(gate, g.approvedAt, "approved with notes", g.notes);
  }
  return addNew(root, entries, fsLike);
}

// Approved in the Companion or by name (`--by owner|user|director`), and written into the role's log.
// "auto" was the harness itself.
const ownerApproved = (c) =>
  c.status === "applied" &&
  !AGENT_KINDS.includes(c.kind) &&
  c.kind !== "skill-gap" &&
  (c.approval?.source === "companion" ||
    ["owner", "user", "director"].includes(String(c.appliedBy ?? c.approval?.by).toLowerCase()));

function pastLessons(root, fsLike) {
  const entries = [];
  for (const c of readCandidates(root, { fsLike })) {
    if (typeof c.lesson !== "string" || !Object.hasOwn(MEMORY_ROLES, c.role ?? "")) continue;
    if (ownerApproved(c)) {
      const date = day(c.approval?.at ?? c.appliedAt);
      entries.push({ ...memoryEntryFor({ role: c.role }, c), date });
      continue;
    }
    if (c.kind !== "agent-lesson") continue;
    if (!["applied", "proposed"].includes(c.status) || !c.proofRef || !isProven(c.proof)) continue;
    // A check that only passed was proof then; now it must have failed before.
    const type = c.proof.startsWith("verify-")
      ? resolveProof(root, c.proofRef, { fsLike })
      : c.proof;
    if (!isProven(type)) continue;
    const [what, id] = c.proofRef.split(":");
    entries.push({
      role: c.role,
      kind: what === "gate" ? "decision" : "failed",
      ...splitRule(c.lesson),
      where: what === "gate" ? {} : { feature: id },
      proof: { type, ref: c.proofRef },
      origin: `lesson:${c.id}`,
      date: day(c.observedAt ?? c.proposedAt),
    });
  }
  return entries;
}

/** Install and update: `{ added, line }`; line null when there was nothing new. */
export function importPast(root, fsLike = nodeFs) {
  let added = 0;
  try {
    added += rememberGates(root, readScopeState(root, fsLike.readFileSync), fsLike);
    added += addNew(root, pastLessons(root, fsLike), fsLike);
  } catch {
    /* an unreadable ledger imports nothing */
  }
  const line = `[memory] ${added} past gate decision(s) and lesson(s) are now in the agents' project memory`;
  return { added, line: added ? line : null };
}
