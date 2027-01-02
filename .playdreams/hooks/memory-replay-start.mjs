// SubagentStart: deliver a dispatched agent's MEMORY block as its own `additionalContext`, so the
// dispatch's tool input is never rewritten (a rewritten prompt reads as injected content).
// memory-replay-gate.mjs still DENIES a forged block in a prompt.
//
// WHICH AGENT. The SubagentStart payload carries only `agent_id` + `agent_type` (no prompt, no
// tool_use_id), and the subagent's sidecar meta/transcript do not exist yet when it fires (probed).
// So the PreToolUse(Task|Agent) side records one PENDING entry per dispatch that runs
// (recordPending, last core of dispatch-tool-checks.mjs): { agent, carried } under
// <session>/<agent_type>/. SubagentStart claims the OLDEST live entry for its session + agent_type
// (atomic rename; a parallel claimer moves on). No entry (expired, or a runtime without the
// PreToolUse side): a persona type still gets its own block; any other type gets nothing.
// `carried` = the prompt already holds the authentic block (pasted CLI output, the Codex path):
// nothing is added twice. `task` = the words memory is chosen by (lib/memory-select.mjs taskOf).
// Dispatches that wait together and differ are never paired by guess (claimOldest), and a dispatch
// that fails before its subagent starts has its entry dropped at PostToolUseFailure (dropPending).
// FEATURE CONTRACTS ride the same entry: feature-contract-gate's block (+ its lifecycle notes) is
// stored as `context` and delivered BEFORE the memory block, for any agent type; when both are too
// long for one hook text, scripts/lib/subagent-delivery.mjs decides what is left out. Its pins go to a
// tool_use_id-keyed sidecar (PINS_DIR) that log-dispatch takes for the dispatch row, since the
// prompt no longer carries the block.
// Never throws, never blocks a subagent.
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { isEntrypoint } from "../scripts/entrypoint.mjs";
import { AMBIGUOUS_NOTE, WORKER_NOTE } from "../scripts/lib/ambiguous-note.mjs";
import { WORKER_AGENTS } from "../scripts/lib/implementer-brief.mjs";
import { rulesBlock } from "../scripts/lib/memory-choose.mjs";
import { taskOf } from "../scripts/lib/memory-select.mjs";
import { personaIds } from "../scripts/lib/roles.mjs";
import { fitDelivery } from "../scripts/lib/subagent-delivery.mjs";
import { BLOCK_OPEN, gatherSources, REPLAY_CEILING } from "../scripts/memory-replay.mjs";
import { emitReplayEvent } from "../scripts/memory-replay-telemetry.mjs";
import { HARNESS_ROOT, STATE_DIR } from "../scripts/paths.mjs";
import { isDispatchTool } from "./hook-io.mjs";
import { replayAgentFor } from "./memory-replay-gate.mjs";

export { AMBIGUOUS_NOTE };
export const PENDING_DIR = `${STATE_DIR}/memory-replay-pending`;
export const PINS_DIR = `${STATE_DIR}/feature-pins-pending`;
export const PENDING_TTL_MS = 10 * 60 * 1000;
const PERSONAS = new Set(personaIds());
const ID_RE = /^[A-Za-z0-9_-]{1,128}$/;
// An agent_type may carry ':' (plugin agents) — not a legal Windows file name character.
const typeDir = (t) =>
  encodeURIComponent(t).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16)}`);
const typeOf = (ti) =>
  (typeof ti?.subagent_type === "string" && ti.subagent_type) || "general-purpose";

/**
 * PreToolUse side: record what the next `agent_type` subagent of this session should replay, plus
 * any feature-contract `context` (strings) and `pins` a gate produced for this dispatch.
 */
export function recordPending(
  payload,
  { root = HARNESS_ROOT, now = Date.now(), context = [], pins = [] } = {},
) {
  if (!isDispatchTool(payload?.tool_name)) return { block: false };
  const extra = context.length ? context.join("\n\n") : null;
  try {
    if (!ID_RE.test(String(payload?.session_id ?? ""))) throw new Error("no session_id");
    const ti = payload.tool_input ?? {};
    const prompt = typeof ti.prompt === "string" ? ti.prompt : "";
    // memory-replay-gate ran first and denies an inauthentic block, so a sentinel here is authentic.
    const entry = { agent: replayAgentFor(ti), carried: prompt.includes(BLOCK_OPEN), at: now };
    if (extra) entry.context = extra;
    if (entry.agent && !entry.carried) entry.task = taskOf(ti);
    const dir = join(root, PENDING_DIR, payload.session_id, typeDir(typeOf(ti)));
    mkdirSync(dir, { recursive: true });
    const tid = ID_RE.test(String(payload.tool_use_id ?? "")) ? payload.tool_use_id : "x";
    writeFileSync(join(dir, `${String(now).padStart(15, "0")}-${tid}.json`), JSON.stringify(entry));
    if (pins.length && tid !== "x") {
      mkdirSync(join(root, PINS_DIR), { recursive: true });
      writeFileSync(join(root, PINS_DIR, `${tid}.json`), JSON.stringify({ at: now, pins }));
    }
  } catch (e) {
    // Memory has a persona fallback at SubagentStart; a feature contract has none: say so.
    if (extra) {
      const why = String(e?.message ?? e).split("\n")[0];
      return {
        block: false,
        warn: true,
        reason: `[feature-contract-gate] the feature contract (or brief) was NOT queued for the subagent (${why}); paste it into the prompt.`,
      };
    }
  }
  return { block: false };
}

/** PostToolUse side: the feature pins recorded for this dispatch (read once, then removed). */
export function takePins(toolUseId, { root = HARNESS_ROOT, now = Date.now() } = {}) {
  if (!ID_RE.test(String(toolUseId ?? ""))) return [];
  const dir = join(root, PINS_DIR);
  const file = join(dir, `${toolUseId}.json`);
  let pins = [];
  try {
    pins = JSON.parse(readFileSync(file, "utf8")).pins ?? [];
  } catch {}
  try {
    rmSync(file, { force: true });
    for (const n of readdirSync(dir)) {
      const f = join(dir, n);
      if (now - statSync(f).mtimeMs > PENDING_TTL_MS) rmSync(f, { force: true });
    }
  } catch {}
  return Array.isArray(pins) ? pins : [];
}

const sameContext = (a, b) =>
  (a.context ?? null) === (b.context ?? null) && !!a.ambiguous === !!b.ambiguous;
const sameAgent = (a, b) => a.agent === b.agent && !!a.carried === !!b.carried;
const sameTask = (a, b) => String(a.task ?? "") === String(b.task ?? "");
const tidOf = (name) => name.slice(16, -5);
const jsonNames = (dir) =>
  readdirSync(dir)
    .filter((n) => n.endsWith(".json"))
    .sort();

function liveEntries(dir, now) {
  let names = [];
  try {
    names = jsonNames(dir);
  } catch {
    return [];
  }
  const out = [];
  for (const n of names) {
    let e = null;
    try {
      e = JSON.parse(readFileSync(join(dir, n), "utf8"));
    } catch {}
    if (!e) continue; // unreadable (maybe mid-write): skip, prune() ages it out
    if (now - Number(e.at) <= PENDING_TTL_MS) out.push({ n, e });
    else rmSync(join(dir, n), { force: true }); // expired: never claimable
  }
  return out;
}

// Claim the OLDEST live entry. NO GUESSING: SubagentStart carries no dispatch identity, so when the
// waiting entries of one session + type differ, first-in-first-out could hand dispatch B what was
// queued for A. What differs is then dropped from the claimed entry AND every waiting one (same file
// names, so the starts still pair off one to one): a different context gives `ambiguous` (a note
// instead of the contract or brief, and no feature pins, so telemetry never records a contract nobody
// got), a different agent no memory, a different task only general memory and the lookup command.
// Residual: a claimer racing this rewrite can still read an entry from before it.
function claimOldest(dir, now, root) {
  const live = liveEntries(dir, now);
  for (let i = 0; i < live.length; i++) {
    const head = live[i];
    const file = join(dir, head.n);
    const claimed = `${file}.claimed-${process.pid}`;
    try {
      renameSync(file, claimed);
    } catch {
      continue; // another SubagentStart took it
    }
    rmSync(claimed, { force: true });
    const group = live.slice(i + 1);
    const all = (same) => group.every((x) => same(x.e, head.e));
    const [ctx, agent] = [all(sameContext), all(sameAgent)];
    if (ctx && agent && all(sameTask)) return head.e;
    const shared = {
      mixed: true,
      agent: agent ? head.e.agent : null,
      carried: !!head.e.carried,
      ...(!ctx || head.e.ambiguous ? { ambiguous: true } : {}),
      ...(ctx && head.e.context ? { context: head.e.context } : {}),
    };
    for (const x of group) {
      try {
        if (existsSync(join(dir, x.n)))
          writeFileSync(join(dir, x.n), JSON.stringify({ ...shared, at: x.e.at }));
      } catch {}
    }
    if (!ctx)
      for (const x of [head, ...group])
        rmSync(join(root, PINS_DIR, `${tidOf(x.n)}.json`), { force: true });
    return { ...shared, at: head.e.at };
  }
  return null;
}

/**
 * PostToolUseFailure side: a dispatch that failed before its subagent started leaves its pending
 * entry behind; drop it so no later start claims it. Its own entry already gone means a sibling's
 * start claimed it: then one mixed entry (a start slot no subagent will take) goes instead.
 */
export function dropPending(payload, { root = HARNESS_ROOT } = {}) {
  try {
    if (!isDispatchTool(payload?.tool_name)) return false;
    const sid = String(payload?.session_id ?? "");
    const tid = String(payload?.tool_use_id ?? "");
    if (!ID_RE.test(sid) || !ID_RE.test(tid)) return false;
    const dir = join(root, PENDING_DIR, sid, typeDir(typeOf(payload.tool_input)));
    const names = jsonNames(dir);
    const own = names.find((n) => tidOf(n) === tid);
    const tomb = names.find((n) => {
      try {
        return JSON.parse(readFileSync(join(dir, n), "utf8")).mixed === true;
      } catch {
        return false;
      }
    });
    const victim = own ?? tomb;
    if (!victim) return false;
    rmSync(join(dir, victim), { force: true });
    if (own) rmSync(join(root, PINS_DIR, `${tid}.json`), { force: true });
    return true;
  } catch {
    return false;
  }
}

// Drop every expired entry (a dispatch a later gate denied, or one that never started).
function prune(base, now) {
  let sessions = [];
  try {
    sessions = readdirSync(base);
  } catch {
    return;
  }
  for (const s of sessions) {
    const sdir = join(base, s);
    try {
      for (const t of readdirSync(sdir)) {
        const tdir = join(sdir, t);
        for (const n of readdirSync(tdir)) {
          const f = join(tdir, n);
          if (now - statSync(f).mtimeMs > PENDING_TTL_MS) rmSync(f, { force: true });
        }
        if (!readdirSync(tdir).length) rmSync(tdir, { recursive: true, force: true });
      }
      if (!readdirSync(sdir).length) rmSync(sdir, { recursive: true, force: true });
    } catch {}
  }
}

/** SubagentStart side: → { agent, r?, additionalContext? } (agent null = no memory delivered). Never throws. */
export function onSubagentStart(payload, { root = HARNESS_ROOT, now = Date.now(), today } = {}) {
  try {
    const type = typeof payload?.agent_type === "string" ? payload.agent_type : "";
    const sid = String(payload?.session_id ?? "");
    const base = join(root, PENDING_DIR);
    const entry =
      type && ID_RE.test(sid) ? claimOldest(join(base, sid, typeDir(type)), now, root) : null;
    prune(base, now);
    const agent = entry ? (entry.carried ? null : entry.agent) : PERSONAS.has(type) ? type : null;
    const ctx = typeof entry?.context === "string" && entry.context ? entry.context : null;
    const extra = entry?.ambiguous ? (WORKER_AGENTS.has(type) ? WORKER_NOTE : AMBIGUOUS_NOTE) : ctx;
    if (!agent && !extra) return { agent: null };
    const task = entry?.task ?? [];
    const d = fitDelivery({
      instructions: extra ?? "",
      memoryFor: agent ? (space) => gatherSources(agent, { root, now: today, task, space }) : null,
      rules: agent ? rulesBlock(root, agent) : "",
      agent,
    });
    // `agent` + `r` are what the entrypoint logs as replayed: only memory that was really delivered.
    const who = d.memory ? { agent, r: d.memory } : { agent: null };
    return { ...who, additionalContext: d.text };
  } catch {
    return { agent: null };
  }
}

export function startPayload(additionalContext) {
  return { hookSpecificOutput: { hookEventName: "SubagentStart", additionalContext } };
}

if (isEntrypoint(import.meta.url)) {
  try {
    const { readStdinJson } = await import("./hook-io.mjs");
    const d = onSubagentStart(await readStdinJson());
    if (d.additionalContext) {
      process.stdout.write(JSON.stringify(startPayload(d.additionalContext)));
      if (d.agent) emitReplayEvent(d.agent, d.r, { root: HARNESS_ROOT, ceiling: REPLAY_CEILING });
    }
  } catch (err) {
    process.stderr.write(`[memory-replay-start] no memory delivered: ${err?.message ?? err}\n`);
  }
  process.exit(0);
}
