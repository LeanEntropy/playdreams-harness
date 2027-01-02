// HOOK GLUE for the automatic lesson path — the one call each existing hook makes. Everything stays in
// the project. No new hook process, no new gate, no question: it rides log-dispatch.mjs (a foreground Task|Agent result), ownership-grant.mjs
// at SubagentStop (every subagent's own final message — the only point that sees a BACKGROUND
// dispatch's result) and stop-dispatch.mjs (the main session's final text; it also activates entries
// whose proof has arrived since). A foreground dispatch hits the first two with the same edge
// (`dispatch:<tool_use_id>`): an entry is stored once, marks dedupe on (edge, mark, id). Everything
// here is silent on stdout, never blocks, and every failure resolves to "nothing happened".

import { createHash } from "node:crypto";
import nodeFs from "node:fs";
import { basename, dirname, join } from "node:path";
import { LESSONS_DIR } from "../paths.mjs";

export const MARKER_RE = /^[\s>*+-]*`?(?:lesson|used|wrong|moved):/im;

export const hookRoot = (payload) =>
  process.env.HARNESS_PROJECT_DIR || payload?.cwd || process.cwd();

/** The text of a Task/Agent tool result (string, `{content:[{text}]}`, or `[{text}]`). */
export function responseText(r) {
  if (typeof r === "string") return r;
  const parts = Array.isArray(r) ? r : Array.isArray(r?.content) ? r.content : null;
  if (parts)
    return parts
      .map((p) => (typeof p === "string" ? p : typeof p?.text === "string" ? p.text : ""))
      .join("\n");
  if (typeof r?.content === "string") return r.content;
  if (typeof r?.result === "string") return r.result;
  return "";
}

/** PostToolUse: stage a dispatch's lesson lines and marks. */
export async function onPostTool(payload, { root = hookRoot(payload) } = {}) {
  if (payload?.tool_name !== "Task" && payload?.tool_name !== "Agent") return null;
  // A background launch returns a receipt, not the agent's result: SubagentStop reads that.
  if (payload.tool_response?.status === "async_launched") return null;
  const text = responseText(payload.tool_response);
  if (!MARKER_RE.test(text)) return null;
  const { stageLessons } = await import("./agent-lesson-stage.mjs");
  return stageLessons({
    root,
    source: "dispatch",
    subagentType: payload.tool_input?.subagent_type ?? "",
    text,
    edge: `dispatch:${payload.tool_use_id ?? payload.session_id ?? "unknown"}`,
    session: String(payload.session_id ?? ""),
  });
}

const AGENT_ID_RE = /^[A-Za-z0-9_-]{1,128}$/;
// The runtime's subagents/ dir for a transcript path (main transcript or a subagent's own); mirrors
// hooks/ownership-grant.mjs, which reads the same sidecar for the dispatch id.
const subagentsDir = (tp) =>
  basename(dirname(tp)) === "subagents"
    ? dirname(tp)
    : join(dirname(tp), basename(tp, ".jsonl"), "subagents");

/** The runtime's meta sidecar of a stopping subagent (`{ toolUseId?, agentType, … }`), or null. */
export function subagentMeta(payload, fsLike = nodeFs) {
  const id = String(payload?.agent_id ?? "").replace(/^agent-/, "");
  if (!AGENT_ID_RE.test(id)) return null;
  for (const tp of [payload.agent_transcript_path, payload.transcript_path]) {
    if (typeof tp !== "string" || !tp) continue;
    try {
      const p = join(subagentsDir(tp), `agent-${id}.meta.json`);
      return JSON.parse(fsLike.readFileSync(p, "utf8"));
    } catch {
      /* try the next candidate */
    }
  }
  return null;
}

export const HANDBACK_TOOL = "SubagentHandback";
const HANDBACK_TAIL = 512 * 1024;

/** Every `SubagentHandback` report (`tool_input.message`) in a subagent transcript's tail. */
export function handbackTexts(tp, fsLike = nodeFs) {
  if (typeof tp !== "string" || !tp) return [];
  try {
    const size = fsLike.statSync(tp).size;
    const len = Math.min(size, HANDBACK_TAIL);
    const fd = fsLike.openSync(tp, "r");
    const buf = Buffer.alloc(len);
    try {
      fsLike.readSync(fd, buf, 0, len, size - len);
    } finally {
      fsLike.closeSync(fd);
    }
    const out = [];
    for (const l of buf.toString("utf8").split("\n")) {
      if (!l.includes(HANDBACK_TOOL)) continue;
      try {
        const c = JSON.parse(l)?.message?.content;
        for (const p of Array.isArray(c) ? c : [])
          if (
            p?.type === "tool_use" &&
            p.name === HANDBACK_TOOL &&
            typeof p.input?.message === "string"
          )
            out.push(p.input.message);
      } catch {
        /* a torn line */
      }
    }
    return out;
  } catch {
    return [];
  }
}

/**
 * Stage each text a subagent reported, under ONE identity: the persona is the sidecar's
 * custom/spawned agent type (a named teammate's `agent_type` is its NAME), the edge the parent
 * dispatch (`dispatch:<tool_use_id>`, as PostToolUse records it), else the agent. Claim keys and
 * (edge, mark, id) dedupe a text seen at more than one capture point.
 */
async function stageSubagent(payload, texts, root) {
  const marked = texts.filter((t) => MARKER_RE.test(t));
  if (!marked.length) return null;
  const session = String(payload?.session_id ?? "");
  const meta = subagentMeta(payload) ?? {};
  const id = AGENT_ID_RE.test(String(meta.toolUseId ?? ""))
    ? meta.toolUseId
    : String(payload?.agent_id ?? "unknown").replace(/^agent-/, "");
  const { stageLessons } = await import("./agent-lesson-stage.mjs");
  const out = { staged: [], waiting: [], marks: 0, dropped: {} };
  for (const text of marked) {
    const r = await stageLessons({
      root,
      source: "dispatch",
      subagentType: meta.customAgentType ?? meta.spawnedAgentType ?? payload?.agent_type ?? "",
      text,
      edge: `dispatch:${id}`,
      session,
    });
    out.staged.push(...r.staged);
    out.waiting.push(...r.waiting);
    out.marks += r.marks;
  }
  return out;
}

/**
 * SubagentStop: stage the subagent's final message AND any SubagentHandback report in its
 * transcript (since Codex 2.1.271 the report may arrive there, `last_assistant_message`
 * then holding only the closing text).
 */
export async function onSubagentStop(payload, { root = hookRoot(payload) } = {}) {
  const { finalMessageOf } = await import("../auto-insights.mjs");
  const texts = [finalMessageOf(payload), ...handbackTexts(payload?.agent_transcript_path)];
  return stageSubagent(payload, texts, root);
}

/** PostToolUse(SubagentHandback), inside the subagent: stage the report live. */
export async function onHandback(payload, { root = hookRoot(payload) } = {}) {
  if (payload?.tool_name !== HANDBACK_TOOL) return null;
  const msg = payload.tool_input?.message;
  return stageSubagent(payload, typeof msg === "string" ? [msg] : [], root);
}

/** Activate every waiting memory entry whose proof has arrived. */
async function settleMemory(root) {
  const { memoryRel, MEMORY_ROLES, settleWaiting } = await import("./agent-memory.mjs");
  const waits = (role) => {
    const p = join(root, memoryRel(role));
    return nodeFs.existsSync(p) && nodeFs.readFileSync(p, "utf8").includes('"status":"waiting"');
  };
  try {
    if (!Object.keys(MEMORY_ROLES).some(waits)) return;
    const { laterProof } = await import("./agent-memory-proof.mjs");
    settleWaiting(root, laterProof(root));
  } catch {
    /* a busy file: the next Stop does it */
  }
}

/** A cheap text scan (no imports): is any NON-agent candidate still `proposed`? */
export function pendingNonAgent(root, fsLike = nodeFs) {
  const dir = join(root, LESSONS_DIR);
  try {
    for (const n of fsLike.readdirSync(dir)) {
      if (!n.endsWith(".json")) continue;
      const t = fsLike.readFileSync(join(dir, n), "utf8");
      if (t.includes('"status": "proposed"') && !/"kind": "agent-(lesson|finding)"/.test(t))
        return true;
    }
  } catch {
    /* no candidates */
  }
  return false;
}

/**
 * Stop: store the main session's lesson lines, then activate entries whose proof has arrived.
 * Always returns null — the lesson path never blocks, continues or messages a turn.
 */
export async function onStop(payload, { root = hookRoot(payload) } = {}) {
  let text =
    typeof payload?.last_assistant_message === "string" ? payload.last_assistant_message : null;
  if (text === null) {
    const { readTurn } = await import("./turn-tail.mjs");
    text = readTurn(payload?.transcript_path).text ?? "";
  }
  if (MARKER_RE.test(text)) {
    const { stageLessons } = await import("./agent-lesson-stage.mjs");
    const session = String(payload?.session_id ?? "");
    await stageLessons({
      root,
      source: "main",
      text,
      edge: `turn:${session}:${createHash("sha1").update(text).digest("hex")}`,
      session,
    });
  }
  await settleMemory(root);
  // A candidate an older harness left pending in a game project (and its Companion question) is
  // routed to the harness owner, never shown to the project's user (lib/lesson-route-owner.mjs).
  if (pendingNonAgent(root)) {
    const { inHarnessDevRepo } = await import("./dev-repo.mjs");
    if (!inHarnessDevRepo(root))
      await (await import("./lesson-route-owner.mjs")).routePending(root);
  }
  return null;
}
