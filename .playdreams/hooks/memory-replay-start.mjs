// SubagentStart: deliver a dispatched agent's MEMORY block as the subagent's own `additionalContext`,
// so the dispatch's tool input is never rewritten. A PreToolUse `updatedInput` that appended the
// block made Claude Code's auto-mode permission classifier refuse every civi/jen dispatch (the
// rewritten input reads as injected content). memory-replay-gate.mjs still DENIES a forged block in
// a prompt; delivery lives here.
//
// PROBED, not assumed (Claude Code 2.1.332, headless `claude -p --permission-mode auto`, throwaway
// project): a SubagentStart hook's `hookSpecificOutput.additionalContext` reached the subagent — a
// persona and a general-purpose subagent each replied the codeword that only the hook supplied, and
// the Agent calls ran in auto mode. The CLI's own schema (`SubagentStart: { additionalContext }`)
// says the same. Record in memory-replay-start.test.mjs.
//
// WHICH AGENT. The SubagentStart payload carries only `agent_id` + `agent_type` (no prompt, no
// tool_use_id), and the subagent's sidecar meta/transcript do not exist yet when it fires (probed).
// So the PreToolUse(Task|Agent) side records one PENDING entry per dispatch that runs
// (recordPending, last core of dispatch-tool-checks.mjs): { agent, carried } under
// <session>/<agent_type>/. SubagentStart claims the OLDEST live entry for its session + agent_type
// (atomic rename; a parallel claimer moves on). No entry (expired, or a runtime without the
// PreToolUse side): a persona type still gets its own block; any other type gets nothing.
// `carried` = the prompt already holds the authentic block (pasted CLI output, the Codex path):
// nothing is added twice. Residual: two same-type, same-context dispatches started out of order can
// swap MEMORY blocks (data, never instructions). Two whose context DIFFERS are never paired by guess:
// claimOldest refuses (an ambiguity note instead of the context; see there), and a dispatch that
// fails before its subagent starts has its entry dropped at PostToolUseFailure (dropPending).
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
import { WORKER_AGENTS } from "../scripts/lib/implementer-brief.mjs";
import { personaIds } from "../scripts/lib/roles.mjs";
import { CONTRACT_COMMAND, fitDelivery, rulesBlock } from "../scripts/lib/subagent-delivery.mjs";
import { BLOCK_OPEN, gatherSources, REPLAY_CEILING } from "../scripts/memory-replay.mjs";
import { emitReplayEvent } from "../scripts/memory-replay-telemetry.mjs";
import { HARNESS_ROOT, STATE_DIR } from "../scripts/paths.mjs";
import { isDispatchTool } from "./hook-io.mjs";
import { replayAgentFor } from "./memory-replay-gate.mjs";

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

// Entries with the same context (feature contract / brief) are interchangeable for what matters: a
// swap between them can at most move a MEMORY block (data, never instructions) to the sibling.
const sameContext = (a, b) => (a.context ?? null) === (b.context ?? null);
const sameAgent = (a, b) => a.agent === b.agent && !!a.carried === !!b.carried;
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

// Claim the OLDEST live entry. NO GUESSING (review finding): SubagentStart carries no dispatch
// identity, so when the live entries of one session + type carry DIFFERENT context, FIFO
// could hand dispatch B the contract queued for A (and A B's). Then the claimer gets an `ambiguous`
// result and every other live entry of the group becomes an ambiguous TOMBSTONE (same file name, so
// the starts still pair off one-to-one); the group's feature pins are dropped so telemetry never
// records a contract nobody got. Memory survives only when the whole group replays the same agent.
// Residual: a claimer racing this rewrite can still read a pre-tombstone entry.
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
    if (head.e.ambiguous) return head.e;
    const group = live.slice(i + 1).filter((x) => !x.e.ambiguous);
    if (group.every((x) => sameContext(x.e, head.e))) return head.e;
    const oneAgent = group.every((x) => sameAgent(x.e, head.e));
    const tomb = {
      ambiguous: true,
      agent: oneAgent ? head.e.agent : null,
      carried: !!head.e.carried,
    };
    for (const x of group) {
      try {
        if (existsSync(join(dir, x.n)))
          writeFileSync(join(dir, x.n), JSON.stringify({ ...tomb, at: x.e.at }));
      } catch {}
    }
    for (const x of [head, ...group])
      rmSync(join(root, PINS_DIR, `${tidOf(x.n)}.json`), { force: true });
    return { ...tomb, at: head.e.at };
  }
  return null;
}

/**
 * PostToolUseFailure side: a dispatch that failed before its subagent started leaves its pending
 * entry behind; drop it so no later start claims it. Its own entry already gone means a sibling's
 * start claimed it: then one ambiguous tombstone (a start slot no subagent will take) goes instead.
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
        return JSON.parse(readFileSync(join(dir, n), "utf8")).ambiguous === true;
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

// The child knows its own prompt; the hook does not. So the note names the markers to look for there.
export const AMBIGUOUS_NOTE = [
  "[harness] Several agents of this type started together with different instructions queued (a brief or a feature contract). The harness could not tell which were yours, so it delivered none. Fetch your own now, going only by the lines in YOUR prompt:",
  "- `BRIEF: reviewer`: run `node .playdreams/scripts/implementer-brief.mjs --kind reviewer`.",
  "- `ROLE: impl`, with no `BRIEF: reviewer`, `BRIEF: none` or `AUTHORED-BY:` line: run `node .playdreams/scripts/implementer-brief.mjs`.",
  CONTRACT_COMMAND,
  "Follow what they print. If your prompt has none of these lines, continue: no brief or contract is missing.",
].join("\n");

// The pd- workers hold their brief already: they fetch only the contract.
const WORKER_NOTE = AMBIGUOUS_NOTE.replace(/^.*implementer-brief\.mjs.*\n/gm, "");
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
    const r = agent ? gatherSources(agent, { root, ...(today ? { now: today } : {}) }) : null;
    if (!r?.block && !extra) return { agent: null };
    const rules = r?.block ? rulesBlock(root, agent) : "";
    const d = fitDelivery({ instructions: extra ?? "", memory: r?.block ?? "", rules, agent });
    // `agent` + `r` are what the entrypoint logs as replayed: only memory that was really delivered.
    const who = d.memoryDelivered ? { agent, r } : { agent: null };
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
