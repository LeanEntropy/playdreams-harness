// Real-use telemetry for per-agent memory replay: ONE `memory-replay` event per block produced for a
// dispatch. Two producers emit: the memory-replay.mjs CLI (a block it prints) and memory-replay-start.mjs
// (a block delivered at SubagentStart) — memory-replay-gate.mjs itself stays pure and write-free.
// Routed through telemetry.mjs appendEvent, so it honours the HARNESS_TELEMETRY switch and reaches the central collector via
// telemetry-sync. Feeds the "replay-ceiling" measurement (measurement.mjs).
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { TELEMETRY_LOG } from "./paths.mjs";
import { appendEvent } from "./telemetry.mjs";

const DEFAULT_CEILING = 4000; // mirrors memory-replay.mjs REPLAY_CEILING; the CLI passes the real one

// Pure: the event payload from a projectAgentMemory result. `considered` = the live, deduped
// approved records eligible for the block; `dropped` = those the ceiling left out.
export function replayEventData(agent, r, ceiling = DEFAULT_CEILING) {
  const considered = r.count ?? 0;
  const emitted = r.emitted ?? 0;
  const pinnedChars = r.pinnedChars ?? 0;
  return {
    agent,
    ceiling,
    considered,
    emitted,
    dropped: Math.max(0, considered - emitted),
    injectedChars: String(r.block ?? "").length,
    pinnedChars,
    truncated: emitted < considered || pinnedChars < (r.pinnedFull ?? 0),
  };
}

// Append the event. Never throws and never writes stdout — the CLI's stdout IS the block.
export function emitReplayEvent(agent, r, { root, ceiling } = {}) {
  try {
    return appendEvent("memory-replay", replayEventData(agent, r, ceiling), { root });
  } catch {
    return null;
  }
}

// Tier-2 retrieval entry rule (2026-09-23-tier2-implementation-plan.md Phase 4): build it iff
// dropped>0 in at least this share of samples, once minSamples is met.
export const RETRIEVAL_DROP_SHARE = 0.25;

// Pure: the share of produced blocks that dropped at least one live record.
export function replayShare(rows = []) {
  let droppedN = 0;
  let truncatedN = 0;
  for (const r of rows) {
    if (Number(r?.dropped) > 0) droppedN++;
    if (r?.truncated === true || Number(r?.truncated) === 1) truncatedN++;
  }
  const n = rows.length;
  return { n, droppedN, truncatedN, droppedShare: n ? droppedN / n : null };
}

// Pure: "undecided" until n meets minSamples with a known share — absent data never decides.
export function retrievalRule(s, minSamples) {
  if (s?.droppedShare == null || !(Number(s.n) >= minSamples)) return "undecided";
  return s.droppedShare >= RETRIEVAL_DROP_SHARE ? "MET" : "NOT met";
}

// Local `memory-replay` rows since `since` (YYYY-MM-DD). Never throws.
export function readLocalReplayRows(root, since) {
  try {
    const p = join(root, TELEMETRY_LOG);
    if (!existsSync(p)) return [];
    return readFileSync(p, "utf8")
      .split("\n")
      .filter((l) => l.includes('"kind":"memory-replay"'))
      .map((l) => {
        try {
          return JSON.parse(l);
        } catch {
          return null;
        }
      })
      .filter((e) => e && e.kind === "memory-replay" && String(e.ts) >= since);
  } catch {
    return [];
  }
}
